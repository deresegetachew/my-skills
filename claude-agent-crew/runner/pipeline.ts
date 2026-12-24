// `crew pipeline`: where every piece of work is and where its time went, from the crew's job records and GitHub. What is finished
// is kept in .crew/pipeline-cache.json, so only what is new is asked again. What is left out is said and counted.

import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CREW_TS, RUNNER_CMD, parseFlags, stringFlag } from "./cli.ts";
import { asRecord, asString, ghLater } from "./gh.ts";
import { branchName, ensureCrewExcluded, isReadOnly, rolesOf } from "./git.ts";
import { crewDir, ensureCrewDirs, jobsDir, listJobs, readCrewConfig, readJob } from "./store.ts";
import { type CrewConfig, CrewCliError, type JobRecord } from "./types.ts";

export const PIPELINE_USAGE = "pipeline [--json] [--out <file>]";
const AT_ONCE = 6;
const DAY = 86_400_000;

export interface Step {
  /** ci: a run with the project's tests; check: one without them, such as the quick run of a draft. */
  k: "build" | "review" | "design" | "ci" | "check" | "deploy";
  s: string;
  /** Null while it runs. */
  e: string | null;
  m: string;
  /** pass, fail, cut off, thrown away, or "" when it gave no answer. */
  v: string;
  /** Crew jobs: US dollars, null when not known. */
  c?: number | null;
  /** Test runs, over all `at` attempts: jobs per machine, minutes of all jobs together, of the longest one, and its name. */
  ms?: Record<string, number>; busy?: number; active?: number; ln?: string; jobs?: number; at?: number;
}

interface Now { k: "build" | "review" | "tests"; s: string; w: string }
/** A pull request: number, title, address, state, created, merged, its steps and where it is now. A branch without one has no number. */
export interface Piece { n: number | null; t: string; u: string | null; st: string; c: string; g: string | null; s: Step[]; now: Now | null }

interface Pull { n: number; t: string; u: string; st: string; c: string; g: string | null; closed: string | null; branch: string; base: string; sha: string; repo: string; fork: boolean; draft: boolean; head: string; commits: string[] }
interface Deploy { base: string; sha: string; s: string; e: string }
/** A test run, the commit it is of and its pull request. */
interface TestRun { n: number; sha: string; step: Step }
/** `tested`: the project has a test workflow. */
interface Github { at: string; pulls: Pull[]; runs: TestRun[]; deploys: Deploy[]; tested: boolean }
type Raw = Record<string, unknown>;

const iso = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19)}Z`;
const list = (value: unknown): Raw[] => (Array.isArray(value) ? value.map(asRecord).filter((v) => v !== null) : []);

class BadTime extends Error {}
function time(value: unknown): number {
  const ms = Date.parse(asString(value));
  if (Number.isNaN(ms)) throw new BadTime();
  return ms;
}
const when = (value: unknown): string => iso(time(value));

/** What is not in the data, by the reason. Nothing is dropped without a word. */
class LeftOut {
  readonly found = new Map<string, { n: number; names: string[] }>();

  add(why: string, name: string, n = 1): void {
    const { n: before, names } = this.found.get(why) ?? { n: 0, names: [] };
    this.found.set(why, { n: before + n, names: [...names, name] });
  }

  /** What `make` gives, in a list; an empty one when a time in the record cannot be read. */
  async dated<T>(name: string, make: () => T | Promise<T>): Promise<T[]> {
    try {
      return [await make()];
    } catch (err) {
      if (!(err instanceof BadTime)) throw err;
      this.add("records with a time that cannot be read", name);
      return [];
    }
  }
}

/** Runs `work` for every item, a few at a time. */
async function each<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  const left = items.entries(); // shared: each worker takes the next one
  const worker = async (): Promise<void> => {
    for (const [i, item] of left) out[i] = await work(item);
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return out;
}

/** What earlier runs read. A run that read everything keeps only what it used. */
class Cache {
  private known: Raw = {};
  private readonly used: Raw = {};
  github: Github | null = null;

  constructor(private readonly file: string) {
    try {
      const saved = asRecord(JSON.parse(readFileSync(file, "utf8")));
      if (saved?.v !== 4) return;
      this.known = asRecord(saved.known) ?? {};
      const g = asRecord(saved.github);
      if (g && typeof g.at === "string" && typeof g.tested === "boolean" && [g.pulls, g.runs, g.deploys].every(Array.isArray)) this.github = saved.github as Github;
    } catch {
      // none yet, or it cannot be read: everything is asked again
    }
  }

  /** The value under this key, else what `make` gives, kept when it says it is `done`. */
  async get<T>(key: string, make: () => Promise<{ value: T; done: boolean }>): Promise<T> {
    if (key in this.known) return (this.used[key] = this.known[key]) as T;
    const { value, done } = await make();
    if (done) this.known[key] = this.used[key] = value;
    return value;
  }

  save(complete = false): void {
    writeWhole(this.file, JSON.stringify({ v: 4, github: this.github, known: complete ? this.used : this.known }));
  }
}

function writeWhole(file: string, text: string): void {
  writeFileSync(`${file}.${process.pid}.tmp`, text, "utf8");
  renameSync(`${file}.${process.pid}.tmp`, file);
}

/** What each part of the reading needs. */
interface Reading { root: string; config: CrewConfig; now: number; since: string; cache: Cache; left: LeftOut; note: (line: string) => void }

// --- the crew's jobs ---

/** The step a job is, by its role and the agent it runs; null for one that moves no piece of work along. */
function stepOf(job: JobRecord): "build" | "review" | "design" | null {
  const roles = rolesOf(job);
  const is = (name: RegExp): boolean => roles.some((r) => name.test(r));
  if (is(/^design-check(-|$)/)) return "design"; // it may run an agent with a browser
  if (is(/^researcher(-|$)/)) return null;
  return isReadOnly(roles) || is(/^journey-tester(-|$)/) ? "review" : "build";
}

async function crew(args: string[]): Promise<{ code: number; out: string }> {
  const p = Bun.spawn([process.execPath, CREW_TS, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", env: { ...process.env, CREW_SSH_TIMEOUT_MS: "30000" } });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out: `${out}\n${err}` };
}

interface CrewStep { job: JobRecord; step: Step }
/** What the runner's own command printed about a job, or null when its machine did not answer. */
type Ask = (job: JobRecord, command: "status" | "result") => Promise<string | null>;

async function crewSteps({ root, config, since, cache, left, note }: Reading): Promise<CrewStep[]> {
  const silent = new Set<string>(); // not asked again in this run
  const ask: Ask = async (job, command) => {
    if (silent.has(job.machine) || job.machineTarget !== config.machines?.[job.machine]) return null; // its address has changed since
    const { code, out } = await crew([command, job.id]);
    if (code !== 255 && !out.includes('"code":"SSH_')) return out; // 255 is ssh's own
    if (!silent.has(job.machine)) note(`${job.machine} did not answer for ${job.id}: its jobs are shown as last seen.`);
    silent.add(job.machine);
    return null;
  };
  const records = listJobs(root);
  const files = readdirSync(jobsDir(root)).filter((f) => f.endsWith(".json") && !f.includes(".tmp.")).map((f) => f.slice(0, -5)).sort();
  for (const id of files.filter((f) => !records.some((j) => j.id === f))) left.add("crew job records that cannot be read", id);
  const steps = await each(records.filter((j) => files.includes(j.id) && stepOf(j) !== null), (seen) => left.dated(seen.id, async (): Promise<CrewStep[]> => {
    if (when(seen.start) < since) return [];
    if (seen.status === "running") await ask(seen, "status"); // it may have ended: the command writes that in its record
    const job = readJob(root, seen.id) ?? seen;
    const k = stepOf(job);
    const endless = job.status !== "running" && !job.end;
    if (endless) left.add("crew jobs with no end in their record", job.id);
    if (!k || endless) return [];
    const [v, c] = await outcome(job, k, cache, ask);
    return [{ job, step: { k, s: when(job.start), e: job.status === "running" ? null : when(job.end), m: job.machine, v, c } }];
  }));
  return steps.flat(2);
}

/** The verdict as a word and the cost. A report on another machine is asked for once. */
async function outcome(job: JobRecord, k: Step["k"], cache: Cache, ask: Ask): Promise<[string, number | null]> {
  const cost = job.costUsd ?? null;
  if (!["done", "running"].includes(job.status)) return ["cut off", cost];
  if (job.status === "running" || k === "build") return ["", cost];
  // Any line: a review may put its status first.
  const word = (report: string): string => /^\W*Verdict:\W*(PASS|FAIL)\b/im.exec(report)?.[1]?.toLowerCase() ?? "";
  const known = word(job.resultText ?? job.verdict ?? "");
  if (known || job.remotePath === null) return [known, cost];
  return cache.get(`job ${job.id}`, async () => {
    const out = await ask(job, "result");
    const said = /^Cost: \$(\d+\.\d+)$/m.exec(out ?? "")?.[1];
    return { value: [word(out ?? ""), said === undefined ? cost : Number(said)], done: out !== null };
  });
}

// --- GitHub ---

/** One question to GitHub. Any failure ends the reading, so that a rate limit is not run into again and again. */
async function gh(args: string[]): Promise<unknown> {
  const { exitCode, stdout, stderr } = await ghLater(args);
  try {
    if (exitCode === 0) return JSON.parse(stdout) as unknown;
  } catch {
    // said below
  }
  throw new CrewCliError("GH_FAILED", stderr.trim().split("\n").pop() || `gh gave no usable answer (exit ${exitCode})`, "Check `gh auth status` and the network, then run the command again.", 3);
}

/** The runs of one workflow since then, asked for day by day; null when the project has no such workflow. */
async function workflowRuns(workflow: string | null, filter: string, { config, since, now, left, note }: Reading): Promise<Raw[] | null> {
  if (workflow === null) return null;
  const days = Array.from({ length: config.pipeline.days }, (_, i) => time(since) + i * DAY);
  try {
    const found = await each(days, async (from) => {
      const created = `created=${iso(from)}..${iso(Math.min(from + DAY, now))}`;
      const pages = list(await gh(["api", `repos/{owner}/{repo}/actions/workflows/${encodeURIComponent(workflow)}/runs?${filter}&per_page=100`, "-X", "GET", "-f", created, "--paginate", "--slurp"]));
      const runs = pages.flatMap((page) => list(page.workflow_runs));
      const over = Number(pages[0]?.total_count) - runs.length;
      if (runs.length >= 1000 && over > 0) left.add("runs over the 1000 that GitHub gives for one day", `${workflow}, ${iso(from).slice(0, 10)}`, over);
      return runs;
    });
    return [...new Map(found.flat().map((r) => [r.id, r])).values()];
  } catch (err) {
    if (!(err instanceof CrewCliError) || !err.message.includes("HTTP 404")) throw err;
    note(`GitHub has no workflow "${workflow}", so that step is left out. "pipeline" in .claude/crew.json names it.`);
    return null;
  }
}

/** The machine in crew.json whose name is in the runner's name, the longest one first. */
function machineOf(runner: string, machines: string[]): string {
  const known = [...machines].sort((a, b) => b.length - a.length).find((m) => runner.toLowerCase().includes(m.toLowerCase()));
  return known ?? (runner === "" || runner.startsWith("GitHub Actions") ? "GitHub" : "other");
}

const CI_VERDICT: Record<string, string> = { success: "pass", failure: "fail", timed_out: "fail", cancelled: "thrown away" };
const tenth = (ms: number): number => Math.round(ms / 6000) / 10;

const hasWord = (words: string[], name: string): boolean => words.some((word) => name.toLowerCase().includes(word.toLowerCase()));

/** A test run of its jobs; `overdue` says whether GitHub stopped that job at its time limit, which it calls cancelled too. */
async function testStep(run: Raw, all: Raw[], words: string[], machines: string[], now: number, overdue: (job: unknown) => Promise<boolean>): Promise<Step> {
  const done = run.status === "completed";
  // An attempt lists again, with its first times, each job that it did not run again.
  const once = new Map(all.map((j) => [[j.name, j.runner_name, j.started_at].join(), j]));
  const jobs = [...once.values()].filter((j) => j.conclusion !== "skipped" && (j.status !== "completed" || asString(j.runner_name) !== ""));
  const ran = jobs.filter((j) => asString(j.runner_name) !== "" && j.started_at).map((j) => {
    const end = j.completed_at ? time(j.completed_at) : now;
    return { job: j, name: asString(j.name), end, took: end - time(j.started_at) };
  }).sort((a, b) => b.took - a.took);
  const on = Map.groupBy(ran, (r) => machineOf(asString(r.job.runner_name), machines));
  const ms = Object.fromEntries([...on].map(([m, its]) => [m, its.length]).sort((a, b) => Number(b[1]) - Number(a[1])));
  const stopped = ran.find((r) => r.job.conclusion === "cancelled" && r.took >= 60_000);
  const late = run.conclusion === "cancelled" && stopped !== undefined && (await overdue(stopped.job.id));
  const v = late ? "fail" : (CI_VERDICT[asString(run.conclusion)] ?? "");
  const e = done ? iso(Math.max(0, ...ran.map((r) => r.end)) || time(run.updated_at)) : null;
  const unknown = run.conclusion === "cancelled" && ran.length === 0; // stopped before it did anything
  const k = unknown || all.some((j) => j.conclusion !== "skipped" && hasWord(words, asString(j.name))) ? "ci" : "check";
  return { k, s: when(run.created_at), e, m: Object.keys(ms)[0] ?? "GitHub", ms, v, busy: tenth(ran.reduce((sum, r) => sum + r.took, 0)), active: tenth(ran[0]?.took ?? 0), ln: ran[0]?.name ?? "", jobs: jobs.length, at: Number(run.run_attempt) };
}

/** The open pull requests, however old, and those closed since then; the newest first. */
async function readPulls({ since, left }: Reading): Promise<Pull[]> {
  const ask = (...which: string[]): Promise<unknown> => gh(["pr", "list", ...which, "--limit", "1000", "--json", "number,title,url,state,createdAt,mergedAt,closedAt,headRefName,baseRefName,mergeCommit,isDraft,headRefOid,isCrossRepository,headRepository,headRepositoryOwner"]);
  const found = await Promise.all([ask("--state", "open"), ask("--state", "closed", "--search", `closed:>=${since}`)]);
  const pulls = await each([...new Map(found.flatMap(list).map((p) => [p.number, p])).values()], (p) => left.dated(`pull request ${String(p.number)}`, (): Pull => ({
    n: Number(p.number), t: asString(p.title), u: asString(p.url), st: asString(p.state).toLowerCase(),
    c: when(p.createdAt), g: p.mergedAt ? when(p.mergedAt) : null, closed: p.closedAt ? when(p.closedAt) : null,
    branch: asString(p.headRefName), base: asString(p.baseRefName), sha: asString(asRecord(p.mergeCommit)?.oid),
    repo: `${asString(asRecord(p.headRepositoryOwner)?.login)}/${asString(asRecord(p.headRepository)?.name)}`.toLowerCase(), fork: p.isCrossRepository === true, draft: p.isDraft === true, head: asString(p.headRefOid), commits: [],
  })));
  return pulls.flat().sort((a, b) => b.n - a.n);
}

async function readGithub(reading: Reading, steps: CrewStep[]): Promise<Github> {
  const { config, now, cache, left, note } = reading;
  const { tests, deploy, testJobs } = config.pipeline;
  const words = testJobs ?? ["test"];
  const pulls = await readPulls(reading);
  const [found, out] = await Promise.all([workflowRuns(tests, "event=pull_request", reading), workflowRuns(deploy, "status=success", reading)]);
  const runs = found ?? [];
  // A review names a commit, and so does a run from before its branch was renamed. The commits are read only for those.
  if (steps.some((s) => s.step.k !== "build" && !pullOf(pulls, s.job)) || runs.some((r) => !pullOfRun(pulls, r))) {
    await each(pulls, async (p) => {
      p.commits = await cache.get(`commits ${p.n}`, async () => ({ value: list(await gh(["api", `repos/{owner}/{repo}/pulls/${p.n}/commits?per_page=100`])).map((c) => asString(c.sha)), done: p.closed !== null }));
    });
  }
  const overdue = async (job: unknown): Promise<boolean> => list(await gh(["api", `repos/{owner}/{repo}/check-runs/${String(job)}/annotations`])).some((a) => asString(a.message).includes("exceeded the maximum execution time"));
  const placed = await each(runs, (run) => left.dated(`run ${String(run.id)}`, async () => {
    const pull = pullOfRun(pulls, run);
    if (!pull) return left.add("test runs of no known pull request", `run ${String(run.id)} of ${asString(run.head_branch)}`);
    const { step, names } = await cache.get(`run ${String(run.id)}.${String(run.run_attempt)} ${words.join(", ")}`, async () => {
      const pages = list(await gh(["api", `repos/{owner}/{repo}/actions/runs/${String(run.id)}/jobs?filter=all&per_page=100`, "--paginate", "--slurp"]));
      const jobs = pages.flatMap((page) => list(page.jobs));
      const names = [...new Set(jobs.filter((j) => j.conclusion !== "skipped").map((j) => asString(j.name).replace(/ \(.*\)$/, "")))]; // without the shard
      return { value: { step: await testStep(run, jobs, words, Object.keys(config.machines ?? {}), now, overdue), names }, done: run.status === "completed" };
    });
    return { n: pull.n, sha: asString(run.head_sha), step, names };
  }));
  const deploys = await each(out ?? [], (r) => left.dated(`deploy run ${String(r.id)}`, (): Deploy => ({ base: asString(r.head_branch), sha: asString(r.head_sha), s: when(r.created_at), e: when(r.updated_at) })));
  const known = placed.flat().filter((r) => r !== undefined);
  const [counted, others] = [true, false].map((is) => [...new Set(known.flatMap((r) => r.names))].filter((name) => hasWord(words, name) === is).sort().join("; "));
  if (counted && others && testJobs === null) note(`Jobs with "test" in their name count as the tests: ${counted}. These do not: ${others}. If that is wrong, set "pipeline.testJobs" in .claude/crew.json.`);
  if (known.length > 0 && !known.some((r) => r.step.k === "ci")) {
    note(`No job of the test runs has "${words.join(", ")}" in its name, so every run counts as a test run. "pipeline.testJobs" in .claude/crew.json says which jobs are the tests.`);
    for (const r of known) r.step = { ...r.step, k: "ci" };
  }
  return { at: iso(now), pulls, tested: found !== null, runs: known.map(({ n, sha, step }) => ({ n, sha, step })), deploys: deploys.flat().sort((a, b) => a.s.localeCompare(b.s)) };
}

// --- together ---

/** The pull request that had this branch at that time: a name can be used again after a merge. */
function pullAt(pulls: Pull[], branch: string, at: string): Pull | undefined {
  return pulls.filter((p) => p.branch === branch && (p.closed === null || p.closed >= at)).at(-1);
}

/** A commit of two pull requests, one standing on the other, belongs to the older one. */
const pullWith = (pulls: Pull[], shas: string[]): Pull | undefined => pulls.findLast((p) => shas.some((sha) => sha && p.commits.includes(sha)));

function pullOf(pulls: Pull[], job: JobRecord): Pull | undefined {
  const own = pulls.filter((p) => !p.fork); // the crew's branches are on origin
  const byName = [job.branch, job.reviewOf].map((b) => (b ? pullAt(own, branchName(b), job.start) : undefined)).find(Boolean);
  return byName ?? pullWith(pulls, [job.branch ?? "", stepOf(job) === "build" ? "" : (job.head ?? "")]);
}

/** By the number GitHub gives, else the branch in the repository it is in, else its commit. */
function pullOfRun(pulls: Pull[], run: Raw): Pull | undefined {
  const numbers = list(run.pull_requests).map((p) => p.number);
  const repo = asString(asRecord(run.head_repository)?.full_name).toLowerCase();
  return pulls.find((p) => numbers.includes(p.n)) ?? pullAt(pulls.filter((p) => p.repo === repo), asString(run.head_branch), asString(run.created_at)) ?? pullWith(pulls, [asString(run.head_sha)]);
}

const inOrder = (steps: Step[]): Step[] => steps.sort((a, b) => a.s.localeCompare(b.s));
const ended = (x: Step | undefined): string => x?.e ?? "";
const isCrew = (x: Step): boolean => x.k === "build" || x.k === "review" || x.k === "design";

/** What is being built or checked right now, if anything is. */
function running(steps: Step[]): Now | null {
  const on = steps.findLast((x) => !x.e && isCrew(x));
  if (!on) return null;
  return on.k === "build" ? { k: "build", s: on.s, w: `being built on ${on.m}` } : { k: "review", s: on.s, w: `being checked on ${on.m}` };
}

/** The kind of check a job is, whatever its worker or machine: security-reviewer-claude-2 is a security-reviewer. */
function kindOf({ job, step }: CrewStep): string {
  const agent = job.agent ?? job.role;
  return step.k === "design" ? "design-check" : (/^.*?(?:reviewer|tester|auditor)(?=-|$)/.exec(agent)?.[0] ?? agent);
}

/** What an open pull request waits for. */
function waiting(p: Pull, crewed: CrewStep[], runs: TestRun[], tested: boolean): Now {
  const done = crewed.filter((x) => x.step.e).sort((a, b) => ended(a.step).localeCompare(ended(b.step)));
  const last = done.at(-1)?.step;
  const built = ended(done.findLast((x) => x.step.k === "build")?.step);
  const verdicts = new Map(done.filter((x) => x.step.v === "pass" || x.step.v === "fail").map((x) => [kindOf(x), x])); // the last of each kind
  /** It judged the newest commit; an old record names none, and then it must be later than the last build. */
  const isNew = (x: CrewStep | undefined): boolean => x !== undefined && (x.job.head ? x.job.head === p.head : ended(x.step) >= built);
  const design = verdicts.get("design-check");
  const reviewed = [...verdicts.values()].every((x) => x.step.v === "pass") && isNew(verdicts.get("reviewer")) && (!design || isNew(design));

  if (last && [...verdicts.values()].some((x) => x.step.v === "fail" && isNew(x))) return { k: "build", s: ended(last), w: "sent back to be fixed" };
  if (last?.k === "build") return last.v === "cut off" ? { k: "build", s: ended(last), w: "its build was cut off" } : { k: "review", s: ended(last), w: "waiting for its review" };
  if (p.draft) return last ? { k: "review", s: ended(last), w: reviewed ? "checked, still a draft" : "waiting for its review" } : { k: "build", s: p.c, w: "still a draft" };

  const newest = runs.filter((r) => r.sha === p.head && r.step.v !== "thrown away").map((r) => r.step).sort((a, b) => a.s.localeCompare(b.s));
  const test = newest.findLast((x) => !x.e) ?? newest.findLast((x) => x.k === "ci") ?? newest.at(-1);
  if (test && !test.e) return { k: "tests", s: test.s, w: test.busy ? "tests running" : "waiting for a test machine" };
  if (test?.v === "fail") return { k: "tests", s: ended(test), w: "a test failed" };
  const s = [p.c, ended(test), ended(last)].sort().at(-1) ?? p.c;
  if (!reviewed) return { k: "review", s, w: "waiting for its review" };
  if (!tested) return { k: "review", s, w: "about to merge" };
  if (!test) return { k: "tests", s, w: "waiting for its tests" };
  if (test.v !== "pass") return { k: "tests", s, w: "its last run gave no result" };
  return { k: "tests", s, w: test.k === "check" ? "quick checks passed, no tests ran" : "about to merge" };
}

/** Branches without a pull request: those with a whole build of the last day, or all of them when GitHub was never read. */
function branchPieces(crewed: CrewStep[], dayAgo: string | null, left: LeftOut): Piece[] {
  const byBranch = Map.groupBy(crewed, ({ job }) => branchName(job.reviewOf ?? job.branch ?? "").replace(/^[0-9a-f]{40}$/, ""));
  return [...byBranch].flatMap(([t, found]) => {
    const steps = inOrder(found.map((x) => x.step));
    const built = steps.findLast((x) => x.k === "build" && x.v !== "cut off");
    if (t && (dayAgo === null || (built && (!built.e || built.e >= dayAgo)))) {
      const now = running(steps) ?? (dayAgo === null ? null : { k: "build" as const, s: ended(built), w: "no pull request yet" });
      return [{ n: null, t, u: null, st: "open", c: steps[0]?.s ?? "", g: null, s: steps, now }];
    }
    for (const { job } of found) left.add("crew jobs of no known pull request", job.id);
    return [];
  });
}

function pieces(github: Github, crewed: CrewStep[], dayAgo: string, left: LeftOut): Piece[] {
  const jobs = Map.groupBy(crewed, ({ job }) => pullOf(github.pulls, job)?.n);
  const found = github.pulls.flatMap((p) => {
    const [mine, runs] = [jobs.get(p.n) ?? [], github.runs.filter((r) => r.n === p.n)];
    const steps = inOrder([...mine, ...runs].map((x) => x.step));
    if (steps.length === 0 && p.st !== "open") return [];
    const { g } = p;
    const out = g ? github.deploys.find((d) => d.base === p.base && (d.s >= g || d.sha === p.sha)) : undefined;
    const now = p.st === "open" ? (running(steps) ?? waiting(p, mine, runs, github.tested)) : null;
    if (g && out) steps.push({ k: "deploy", s: g, e: out.e, m: "GitHub", v: "pass" });
    return [{ n: p.n, t: p.t, u: p.u, st: p.st, c: p.c, g, s: steps, now }];
  });
  return [...found, ...branchPieces(jobs.get(undefined) ?? [], dayAgo, left)];
}

const usual = (values: number[]): number => Math.round(values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0);

/** The line for people. */
function summary(prs: Piece[], since: string): string {
  const of = (st: string): number => prs.filter((p) => p.st === st).length;
  const at = (k: Now["k"]): number => prs.filter((p) => p.now?.k === k).length;
  const tests = prs.flatMap((p) => p.s).filter((x) => x.k === "ci" && x.e && x.v !== "thrown away");
  const took = usual(tests.map((x) => tenth(Date.parse(x.e ?? "") - Date.parse(x.s))));
  const line = tests.length > 0 ? ` Tests: ${took} min usually, longest job ${usual(tests.map((x) => x.active ?? 0))}, the rest waiting.` : "";
  return `Since ${since.slice(0, 10)}: ${of("open")} open (${at("build")} in build, ${at("review")} in review, ${at("tests")} in tests), ${of("merged")} merged.${line}`;
}

export async function cmdPipeline(root: string, args: string[]): Promise<number> {
  const { flags } = parseFlags(args, { booleanFlags: ["json"], valueFlags: ["out"], maxPositionals: 0, usage: `Run: ${RUNNER_CMD} ${PIPELINE_USAGE}` });
  const out = stringFlag(flags, "out") && resolve(stringFlag(flags, "out") ?? "");
  if (out && !existsSync(dirname(out))) throw new CrewCliError("OUT_UNWRITABLE", `There is no folder ${dirname(out)}.`, "Make it first, or give another --out <file>.");
  const config = readCrewConfig(root);
  const now = Date.now();
  const since = iso(now - config.pipeline.days * DAY);
  ensureCrewExcluded(root);
  ensureCrewDirs(root);
  const [cache, left, note] = [new Cache(join(crewDir(root), "pipeline-cache.json")), new LeftOut(), (line: string): void => console.error(line)];
  const reading: Reading = { root, config, now, since, cache, left, note };
  const steps = await crewSteps(reading);
  cache.save(); // the slow part of a first run: kept also when GitHub stops it
  let old: { at: string | null; why: string } | undefined;
  try {
    cache.github = await readGithub(reading, steps);
    cache.save(true);
  } catch (err) {
    if (!(err instanceof CrewCliError)) throw err;
    cache.save();
    old = { at: cache.github?.at ?? null, why: err.message };
    note(`GitHub could not be read: ${err.message}. ${old.at ? `Its part is from ${old.at}.` : "Only the crew's own jobs are shown, by branch."}`);
  }
  const prs = cache.github ? pieces(cache.github, steps, iso(now - DAY), left) : branchPieces(steps, null, left);
  for (const [why, { n, names }] of left.found) note(`Left out: ${n} ${why} (${names.slice(0, 5).join(", ")}${names.length > 5 ? ` and ${names.length - 5} more` : ""}).`);
  const text = JSON.stringify({ at: iso(now), prs, ...(left.found.size > 0 ? { left: [...left.found].map(([why, { n }]) => ({ why, n })) } : {}), ...(old ? { old } : {}) });
  const size = Math.round(Buffer.byteLength(text) / 1024);
  if (size > 230) note(`The data is ${size} KiB, and a document of an artifact's database holds 256. Set fewer "days" under "pipeline" in .claude/crew.json for the live page.`);
  if (out) writeWhole(out, `${text}\n`);
  console.log(flags.get("json") === true ? text : summary(prs, since));
  return 0;
}
