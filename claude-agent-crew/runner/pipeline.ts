// `crew pipeline`: where every piece of work is and where its time went, from the crew's job records and GitHub. What
// is finished is kept in .crew/pipeline-cache.json, so only what is new is asked again.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CREW_TS, RUNNER_CMD, parseFlags, stringFlag } from "./cli.ts";
import { asRecord, asString, ghLater } from "./gh.ts";
import { branchName, ensureCrewExcluded, isReadOnly, rolesOf } from "./git.ts";
import { crewDir, ensureCrewDirs, listJobs, readCrewConfig, readJob } from "./store.ts";
import { type CrewConfig, CrewCliError, type JobRecord } from "./types.ts";

export const PIPELINE_USAGE = "pipeline [--json] [--out <file>]";
const AT_ONCE = 6;

export interface Step {
  k: "build" | "review" | "design" | "ci" | "deploy";
  s: string;
  /** Null while it runs. */
  e: string | null;
  m: string;
  /** pass, fail, cut off, thrown away, or "" when it gave no answer. */
  v: string;
  /** Crew jobs: US dollars, null when not known. */
  c?: number | null;
  /** Test runs, over all `at` attempts: jobs per machine, minutes of all jobs together, of the longest one, and its name. */
  ms?: Record<string, number>;
  busy?: number;
  active?: number;
  ln?: string;
  jobs?: number;
  at?: number;
}

export interface Piece {
  /** The pull request; null for a branch when GitHub was never read. */
  n: number | null;
  t: string;
  /** Its page on GitHub. */
  u: string | null;
  st: string;
  c: string;
  g: string | null;
  s: Step[];
  now: { k: "build" | "review" | "tests"; s: string; w: string } | null;
}

interface Pull { n: number; t: string; u: string; st: string; c: string; g: string | null; closed: string | null; branch: string; base: string; sha: string; commits: string[] }
interface Github { at: string; pulls: Pull[]; runs: Array<{ branch: string; step: Step }>; deploys: Array<{ base: string; sha: string; s: string; e: string }> }

const iso = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19)}Z`;
const list = (value: unknown): Array<Record<string, unknown>> => (Array.isArray(value) ? value.map(asRecord).filter((v) => v !== null) : []);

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
  private known: Record<string, unknown> = {};
  private readonly used: Record<string, unknown> = {};
  github: Github | null = null;

  constructor(private readonly file: string) {
    try {
      const saved = asRecord(JSON.parse(readFileSync(file, "utf8")));
      if (saved?.v !== 1) return;
      this.known = asRecord(saved.known) ?? {};
      this.github = saved.github as Github | null;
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
    writeWhole(this.file, JSON.stringify({ v: 1, github: this.github, known: complete ? this.used : this.known }));
  }
}

function writeWhole(file: string, text: string): void {
  writeFileSync(`${file}.${process.pid}.tmp`, text, "utf8");
  renameSync(`${file}.${process.pid}.tmp`, file);
}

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

async function crewSteps(root: string, config: CrewConfig, since: string, cache: Cache, note: (line: string) => void): Promise<CrewStep[]> {
  const silent = new Set<string>(); // not asked again in this run
  const ask: Ask = async (job, command) => {
    if (silent.has(job.machine) || job.machineTarget !== config.machines?.[job.machine]) return null; // its address has changed since
    const { code, out } = await crew([command, job.id]);
    if (code !== 255 && !out.includes('"code":"SSH_')) return out; // 255 is ssh's own
    if (!silent.has(job.machine)) note(`${job.machine} did not answer for ${job.id}: its jobs are shown as last seen.`);
    silent.add(job.machine);
    return null;
  };
  const found = listJobs(root).filter((j) => j.start >= since && stepOf(j) !== null);
  const steps = await each(found, async (seen): Promise<CrewStep[]> => {
    if (seen.status === "running") await ask(seen, "status"); // it may have ended: the command writes that down
    const job = readJob(root, seen.id) ?? seen;
    const k = stepOf(job);
    if (!k || (job.status !== "running" && !job.end)) return [];
    const [v, c] = await outcome(job, k, cache, ask);
    return [{ job, step: { k, s: iso(Date.parse(job.start)), e: job.end && job.status !== "running" ? iso(Date.parse(job.end)) : null, m: job.machine, v, c } }];
  });
  return steps.flat();
}

/** The verdict as a word and the cost. A report on another machine is asked for once. */
async function outcome(job: JobRecord, k: Step["k"], cache: Cache, ask: Ask): Promise<[string, number | null]> {
  const cost = job.costUsd ?? null;
  if (job.status === "running") return ["", cost];
  if (job.status !== "done") return ["cut off", cost];
  if (k === "build") return ["", cost];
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

/** The runs of one workflow since then; none when the project has no such workflow. */
async function workflowRuns(workflow: string | null, filter: string, since: string, note: (line: string) => void): Promise<Array<Record<string, unknown>>> {
  if (workflow === null) return [];
  try {
    const pages = await gh(["api", `repos/{owner}/{repo}/actions/workflows/${encodeURIComponent(workflow)}/runs?${filter}&per_page=100`, "-X", "GET", "-f", `created=>=${since}`, "--paginate", "--slurp"]);
    return list(pages).flatMap((page) => list(page.workflow_runs));
  } catch (err) {
    if (!(err instanceof CrewCliError) || !err.message.includes("HTTP 404")) throw err;
    note(`GitHub has no workflow "${workflow}", so that step is left out. "pipeline" in .claude/crew.json names it.`);
    return [];
  }
}

/** The machine in crew.json whose name is in the runner's name, the longest one first. */
function machineOf(runner: string, machines: string[]): string {
  const known = [...machines].sort((a, b) => b.length - a.length).find((m) => runner.toLowerCase().includes(m.toLowerCase()));
  return known ?? (runner === "" || runner.startsWith("GitHub Actions") ? "GitHub" : "other");
}

const CI_VERDICT: Record<string, string> = { success: "pass", failure: "fail", timed_out: "fail", cancelled: "thrown away" };
const tenth = (ms: number): number => Math.round(ms / 6000) / 10;

function testStep(run: Record<string, unknown>, all: Array<Record<string, unknown>>, machines: string[], now: number): Step {
  const done = run.status === "completed";
  // An attempt lists again, with its first times, each job that it did not run again.
  const once = new Map(all.map((j) => [[j.name, j.runner_name, j.started_at].join(), j]));
  const jobs = [...once.values()].filter((j) => j.conclusion !== "skipped" && (j.status !== "completed" || asString(j.runner_name) !== ""));
  const ran = jobs.filter((j) => asString(j.runner_name) !== "" && asString(j.started_at) !== "");
  const ends = (j: Record<string, unknown>): number => Date.parse(asString(j.completed_at)) || now;
  const times = ran.map((j) => ({ name: asString(j.name), took: ends(j) - Date.parse(asString(j.started_at)) }));
  const longest = times.reduce((a, b) => (b.took > a.took ? b : a), { name: "", took: 0 });
  const on = Map.groupBy(ran, (j) => machineOf(asString(j.runner_name), machines));
  const ms = Object.fromEntries([...on].map(([m, its]) => [m, its.length]));
  const most = Object.entries(ms).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "GitHub";
  const end = Math.max(0, ...ran.map(ends)) || Date.parse(asString(run.updated_at));
  return { k: "ci", s: asString(run.created_at), e: done ? iso(end) : null, m: most, ms, v: CI_VERDICT[asString(run.conclusion)] ?? "", busy: tenth(times.reduce((sum, t) => sum + t.took, 0)), active: tenth(longest.took), ln: longest.name, jobs: jobs.length, at: Number(run.run_attempt) };
}

async function readGithub(config: CrewConfig, since: string, now: number, steps: CrewStep[], cache: Cache, note: (line: string) => void): Promise<Github> {
  const fields = "number,title,url,state,createdAt,mergedAt,closedAt,headRefName,baseRefName,mergeCommit";
  const pulls: Pull[] = list(await gh(["pr", "list", "--state", "all", "--limit", "500", "--json", fields]))
    .map((p) => ({ n: Number(p.number), t: asString(p.title), u: asString(p.url), st: asString(p.state).toLowerCase(), c: asString(p.createdAt), g: asString(p.mergedAt) || null, closed: asString(p.closedAt) || null, branch: asString(p.headRefName), base: asString(p.baseRefName), sha: asString(asRecord(p.mergeCommit)?.oid), commits: [] }))
    .filter((p) => p.closed === null || p.closed >= since)
    .sort((a, b) => b.n - a.n);
  // A review runs on a commit. Those that name their branch need no list of commits.
  if (steps.some((s) => s.step.k !== "build" && !pullOf(pulls, s.job))) {
    await each(pulls, async (p) => {
      p.commits = await cache.get(`commits ${p.n}`, async () => ({ value: list(await gh(["api", `repos/{owner}/{repo}/pulls/${p.n}/commits?per_page=100`])).map((c) => asString(c.sha)), done: p.closed !== null }));
    });
  }
  const { tests, deploy } = config.pipeline;
  const branches = new Set(pulls.map((p) => p.branch));
  const wanted = (await workflowRuns(tests, "event=pull_request", since, note)).filter((r) => branches.has(asString(r.head_branch)));
  const runs = await each(wanted, async (run) => {
    const step = await cache.get(`run ${String(run.id)}.${String(run.run_attempt)}`, async () => {
      const pages = list(await gh(["api", `repos/{owner}/{repo}/actions/runs/${String(run.id)}/jobs?filter=all&per_page=100`, "--paginate", "--slurp"]));
      return { value: testStep(run, pages.flatMap((page) => list(page.jobs)), Object.keys(config.machines ?? {}), now), done: run.status === "completed" };
    });
    return { branch: asString(run.head_branch), step };
  });
  const deploys = (await workflowRuns(deploy, "status=success", since, note)).map((r) => ({ base: asString(r.head_branch), sha: asString(r.head_sha), s: asString(r.created_at), e: asString(r.updated_at) }));
  return { at: iso(now), pulls, runs, deploys: deploys.sort((a, b) => a.s.localeCompare(b.s)) };
}

// --- together ---

/** The pull request that had this branch at that time: a name can be used again after a merge. */
function pullAt(pulls: Pull[], branch: string, at: string): Pull | undefined {
  return pulls.filter((p) => p.branch === branch && (p.closed === null || p.closed >= at)).at(-1);
}

function pullOf(pulls: Pull[], job: JobRecord): Pull | undefined {
  const names = [job.branch, job.reviewOf].flatMap((b) => (b ? [branchName(b)] : []));
  const byName = names.map((b) => pullAt(pulls, b, job.start)).find(Boolean);
  const shas = [job.branch, stepOf(job) === "build" ? null : job.head];
  // A commit of two pull requests, one standing on the other, belongs to the older one.
  return byName ?? pulls.findLast((p) => shas.some((sha) => sha && p.commits.includes(sha)));
}

const inOrder = (steps: Step[]): Step[] => steps.sort((a, b) => a.s.localeCompare(b.s));

/** What is being built or checked right now, if anything is. */
function running(steps: Step[]): Piece["now"] {
  const on = steps.findLast((x) => !x.e && x.k !== "ci");
  if (!on) return null;
  return on.k === "build" ? { k: "build", s: on.s, w: `being built on ${on.m}` } : { k: "review", s: on.s, w: `being checked on ${on.m}` };
}

/** What an open pull request waits for. */
function waiting(p: Pull, steps: Step[]): Piece["now"] {
  const ended = (x: Step | undefined): string => x?.e ?? "";
  const done = steps.filter((x) => x.e && x.k !== "ci").sort((a, b) => ended(a).localeCompare(ended(b)));
  const last = done.at(-1);
  const test = steps.findLast((x) => x.k === "ci" && x.v !== "thrown away");
  if (last && done.some((x) => x.v === "fail" && (x === last || x.s >= last.s))) return { k: "build", s: ended(last), w: "sent back to be fixed" };
  if (last?.k === "build") return { k: "review", s: ended(last), w: "waiting for its review" };
  if (test && !test.e) return { k: "tests", s: test.s, w: test.busy ? "tests running" : "waiting for a test machine" };
  if (test?.v === "fail") return { k: "tests", s: ended(test), w: "a test failed" };
  const latest = [test, last].map(ended).sort().at(-1);
  if (latest) return { k: "tests", s: latest, w: test ? "about to merge" : "waiting for its tests" };
  return { k: "review", s: p.c, w: "waiting for its review" };
}

function pieces(github: Github, crewed: CrewStep[]): Piece[] {
  return github.pulls.flatMap((p) => {
    const steps = inOrder([
      ...crewed.filter(({ job }) => pullOf(github.pulls, job) === p).map((x) => x.step),
      ...github.runs.filter((r) => pullAt(github.pulls, r.branch, r.step.s) === p).map((r) => r.step),
    ]);
    if (steps.length === 0 && p.st !== "open") return [];
    const { g } = p;
    const now = p.st === "open" ? (running(steps) ?? waiting(p, steps)) : null;
    const out = g ? github.deploys.find((d) => d.base === p.base && (d.s >= g || d.sha === p.sha)) : undefined;
    if (g && out) steps.push({ k: "deploy", s: g, e: out.e, m: "GitHub", v: "pass" });
    return [{ n: p.n, t: p.t, u: p.u, st: p.st, c: p.c, g, s: steps, now }];
  });
}

/** The crew's part alone, one piece for each branch. */
function branchPieces(crewed: CrewStep[]): Piece[] {
  const byBranch = Map.groupBy(crewed.filter((x) => x.job.reviewOf ?? x.job.branch), (x) => branchName(x.job.reviewOf ?? x.job.branch ?? ""));
  return [...byBranch].map(([t, found]) => {
    const steps = inOrder(found.map((x) => x.step));
    return { n: null, t, u: null, st: "open", c: steps[0]?.s ?? "", g: null, s: steps, now: running(steps) };
  });
}

const usual = (values: number[]): number => Math.round(values.sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0);

/** The line for people. */
function summary(prs: Piece[], since: string): string {
  const of = (st: string): number => prs.filter((p) => p.st === st).length;
  const at = (k: string): number => prs.filter((p) => p.now?.k === k).length;
  const tests = prs.flatMap((p) => p.s).filter((x) => x.k === "ci" && x.e && x.v !== "thrown away");
  const took = usual(tests.map((x) => tenth(Date.parse(x.e ?? "") - Date.parse(x.s))));
  const line = tests.length > 0 ? ` Tests: ${took} min usually, longest job ${usual(tests.map((x) => x.active ?? 0))}, the rest waiting.` : "";
  return `Since ${since.slice(0, 10)}: ${of("open")} open (${at("build")} in build, ${at("review")} in review, ${at("tests")} in tests), ${of("merged")} merged.${line}`;
}

export async function cmdPipeline(root: string, args: string[]): Promise<number> {
  const { flags } = parseFlags(args, { booleanFlags: ["json"], valueFlags: ["out"], maxPositionals: 0, usage: `Run: ${RUNNER_CMD} ${PIPELINE_USAGE}` });
  const out = stringFlag(flags, "out");
  if (out !== undefined && !existsSync(dirname(resolve(out)))) throw new CrewCliError("OUT_UNWRITABLE", `There is no folder ${dirname(resolve(out))}.`, "Make it first, or give another --out <file>.");
  const config = readCrewConfig(root);
  const now = Date.now();
  const since = iso(now - config.pipeline.days * 86_400_000);
  ensureCrewExcluded(root);
  ensureCrewDirs(root);
  const cache = new Cache(join(crewDir(root), "pipeline-cache.json"));
  const note = (line: string): void => console.error(line);

  const steps = await crewSteps(root, config, since, cache, note);
  cache.save(); // the slow part of a first run: kept also when GitHub stops it
  let old: { at: string | null; why: string } | undefined;
  try {
    cache.github = await readGithub(config, since, now, steps, cache, note);
    cache.save(true);
  } catch (err) {
    if (!(err instanceof CrewCliError)) throw err;
    cache.save();
    old = { at: cache.github?.at ?? null, why: err.message };
    note(`GitHub could not be read: ${err.message}. ${old.at ? `Its part is from ${old.at}.` : "Only the crew's own jobs are shown."}`);
  }
  const prs = cache.github ? pieces(cache.github, steps) : branchPieces(steps);
  const text = JSON.stringify({ at: iso(now), prs, ...(old ? { old } : {}) });
  if (out !== undefined) writeWhole(resolve(out), `${text}\n`);
  console.log(flags.get("json") === true ? text : summary(prs, since));
  return 0;
}
