// `crew ci`: one screen that says why CI is red for a pull request, a commit or a branch.

import { RUNNER_CMD, parseFlags, stringFlag } from "./cli.ts";
import { type GhFn, asRecord, asString, assertRepo, ghJson, realGh, repoArgs } from "./gh.ts";
import { CrewCliError } from "./types.ts";

export const CI_USAGE = "ci <pr-number | commit sha | branch> [--repo owner/name] [--json]";

// ---- Reading a job log ----

const TIMESTAMP = /^\uFEFF?\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z ?/;
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

const NOISE: RegExp[] = [
  /^##\[(group|endgroup|debug|warning|command|notice|section)\]/,
  /^\[command\]/,
  /^(npm|pnpm|yarn) (warn|notice)\b/i,
  /^(hint|shell|env):/i,
  /\b0 (errors?|failed|failures?)\b/i,
];

/** Log lines without the timestamp, colour codes and the lines that only look like errors. */
export function cleanLogLines(log: string): string[] {
  const lines: string[] = [];
  for (const raw of log.split(/\r?\n/)) {
    const line = raw.replace(TIMESTAMP, "").replace(ANSI, "").trim();
    if (line !== "" && !NOISE.some((re) => re.test(line))) lines.push(line);
  }
  return lines;
}

const FAILING_TEST: RegExp[] = [
  /^\(fail\) \S/, // bun test
  /^(FAIL|×|✗|✘)\s+\S/, // vitest, jest, playwright's list reporter
  /^\d+\) \[[^\]]+\] › /, // playwright
];
const TYPE_ERROR = /\berror TS\d+/;
const LINT = [/^\d+:\d+\s+error\s/, /^✖ \d+ problems? \(/, /\blint\/\w+\/\w+/];
const FORMAT = [/Code style issues found/i, /\bwould reformat\b/i, /Formatter would have printed/i];
const GIT_FETCH = [
  /RPC failed/,
  /early EOF/,
  /could not fetch/i,
  /\bHTTP 408\b/,
  /returned error: 408/,
  /unexpected disconnect while reading sideband/,
  /the remote end hung up unexpectedly/i,
];
const NETWORK = [
  /\b(ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|ConnectionRefused|ECONNREFUSED)\b/,
  /\b(502 Bad Gateway|503 Service Unavailable|504 Gateway Time-?out|429 Too Many Requests|toomanyrequests)\b/i,
  /Could not resolve host|TLS handshake timeout|socket hang up|Connection reset by peer/i,
  /lost communication with the server|runner has received a shutdown signal|No space left on device/i,
];
const LIGHTHOUSE = [/\bminScore\b/, /\bmaxNumericValue\b/];
const CANCELED = [/The operation was canceled/i];
const TIMEOUT = [/has timed out after/i, /exceeded the maximum execution time/i, /\btimed out\b/i];

/** In order: the first group with a matching line gives the error line. */
const ERROR_LINE_ORDER: RegExp[][] = [
  FAILING_TEST,
  [TYPE_ERROR],
  [...LINT, ...FORMAT],
  [...GIT_FETCH, ...NETWORK],
  [/^##\[error\]/],
  TIMEOUT,
  [/Process completed with exit code \d+/],
];

function findLine(lines: string[], patterns: RegExp[]): string | undefined {
  return lines.find((line) => patterns.some((re) => re.test(line)));
}

/** The first real error line of a job log, or "" when nothing in it looks like one. */
export function firstErrorLine(log: string): string {
  const lines = cleanLogLines(log);
  for (const patterns of ERROR_LINE_ORDER) {
    const line = findLine(lines, patterns);
    if (line !== undefined) return line.length > 240 ? `${line.slice(0, 237)}...` : line;
  }
  return "";
}

export interface Guess {
  guess: "runner" | "code";
  reason: string;
}

/** Checked in order. A git fetch failure or a Lighthouse budget is `runner` whatever else the log holds. */
const GUESS_ORDER: [RegExp[], Guess["guess"], string][] = [
  [GIT_FETCH, "runner", "git could not fetch the repository"],
  [LIGHTHOUSE, "runner", "a Lighthouse budget assertion, which depends on the machine's speed"],
  [FAILING_TEST, "code", "a named test failed"],
  [[TYPE_ERROR], "code", "a type error"],
  [LINT, "code", "a lint error"],
  [FORMAT, "code", "a formatting check failed"],
  [NETWORK, "runner", "a registry or network failure"],
  [CANCELED, "runner", "the job was canceled"],
  [TIMEOUT, "runner", "a step or the job timed out"],
];

/** A guess from log patterns, never a diagnosis. */
export function guessCause(log: string): Guess {
  const lines = cleanLogLines(log);
  for (const [patterns, guess, reason] of GUESS_ORDER) {
    if (findLine(lines, patterns) !== undefined) return { guess, reason };
  }
  return { guess: "code", reason: "no runner-side failure found in the log" };
}

// ---- What gh is asked ----

interface Run {
  id: number;
  workflow: string;
  status: string;
  conclusion: string;
  attempt: number;
  url: string;
}

interface Job {
  id: number;
  name: string;
  conclusion: string;
  attempt: number;
  runner: string;
  failedStep: string;
  url: string;
}

export interface JobReport {
  workflow: string;
  job: string;
  attempt: number;
  runner: string;
  conclusion: string;
  step: string;
  error: string;
  guess: Guess["guess"];
  reason: string;
  url: string;
}

const BAD_RUN = new Set(["failure", "cancelled", "timed_out", "startup_failure"]);
const FAILED_JOB = new Set(["failure", "timed_out", "startup_failure"]);

function parseRuns(raw: unknown): Run[] | null {
  if (!Array.isArray(raw)) return null;
  const runs: Run[] = [];
  for (const item of raw) {
    const run = asRecord(item);
    if (!run || typeof run.databaseId !== "number") return null;
    runs.push({
      id: run.databaseId,
      workflow: asString(run.workflowName) || `run ${run.databaseId}`,
      status: asString(run.status).toLowerCase(),
      conclusion: asString(run.conclusion).toLowerCase(),
      attempt: typeof run.attempt === "number" ? run.attempt : 1,
      url: asString(run.url),
    });
  }
  return runs;
}

function failedStepName(steps: unknown): string {
  if (!Array.isArray(steps)) return "";
  for (const item of steps) {
    const step = asRecord(item);
    if (step && (FAILED_JOB.has(asString(step.conclusion)) || asString(step.conclusion) === "cancelled")) {
      return asString(step.name);
    }
  }
  return "";
}

function parseJobs(raw: unknown): Job[] | null {
  const body = asRecord(raw);
  if (!body || !Array.isArray(body.jobs)) return null;
  const jobs: Job[] = [];
  for (const item of body.jobs) {
    const job = asRecord(item);
    if (!job || typeof job.id !== "number") return null;
    jobs.push({
      id: job.id,
      name: asString(job.name),
      conclusion: asString(job.conclusion).toLowerCase(),
      attempt: typeof job.run_attempt === "number" ? job.run_attempt : 1,
      runner: asString(job.runner_name),
      failedStep: failedStepName(job.steps),
      url: asString(job.html_url),
    });
  }
  return jobs;
}

interface Target {
  label: string;
  sha: string;
}

const SHA = /^[0-9a-f]{40}$/i;

async function resolveTarget(gh: GhFn, target: string, repo: string | undefined, api: string): Promise<Target> {
  const pr = /^#?(\d{1,6})$/.exec(target)?.[1];
  if (pr !== undefined) {
    const sha = await ghJson(
      gh,
      ["pr", "view", pr, "--json", "number,headRefOid", ...repoArgs(repo)],
      (raw) => {
        const head = asString(asRecord(raw)?.headRefOid);
        return SHA.test(head) ? head : null;
      },
      `reading the head of pull request ${pr}`,
    );
    return { label: `pull request #${pr}`, sha };
  }
  const sha = await ghJson(
    gh,
    ["api", `${api}/commits/${target}`],
    (raw) => {
      const found = asString(asRecord(raw)?.sha);
      return SHA.test(found) ? found : null;
    },
    `finding the head commit of "${target}"`,
  );
  return { label: sha.startsWith(target.toLowerCase()) ? "commit" : target, sha };
}

function readLog(gh: GhFn, api: string, job: Job): { log: string; problem: string } {
  const res = gh(["api", `${api}/actions/jobs/${job.id}/logs`]);
  if (res.exitCode !== 0) {
    const why = res.stderr.trim().split(/\r?\n/).pop() ?? "";
    return { log: "", problem: why || `gh exit ${res.exitCode}` };
  }
  return { log: res.stdout, problem: res.stdout.trim() === "" ? "the log is empty" : "" };
}

function guessWithoutLog(job: Job): Guess {
  if (job.conclusion === "cancelled") return { guess: "runner", reason: "the job was cancelled; no log to read" };
  if (job.conclusion === "timed_out") return { guess: "runner", reason: "the job timed out; no log to read" };
  if (!job.failedStep) return { guess: "runner", reason: "no step failed and there is no log: the job may never have started" };
  return { guess: "code", reason: `no log to read; the step "${job.failedStep}" failed` };
}

function reportJob(gh: GhFn, api: string, run: Run, job: Job): JobReport {
  const { log, problem } = readLog(gh, api, job);
  const cause = problem ? guessWithoutLog(job) : guessCause(log);
  const error = problem ? `(the log could not be read: ${problem})` : firstErrorLine(log) || "(no error line recognised in the log)";
  return {
    workflow: run.workflow,
    job: job.name,
    attempt: job.attempt,
    runner: job.runner || "none",
    conclusion: job.conclusion,
    step: job.failedStep,
    error,
    guess: cause.guess,
    reason: cause.reason,
    url: job.url,
  };
}

async function badJobs(gh: GhFn, api: string, runs: Run[]): Promise<JobReport[]> {
  const reports: JobReport[] = [];
  // A run still going can already hold a failed job; a run that passed cannot.
  for (const run of runs.filter((r) => BAD_RUN.has(r.conclusion) || r.status !== "completed")) {
    // The jobs endpoint answers with the latest attempt of each job (filter=latest is its default).
    const jobs = await ghJson(gh, ["api", `${api}/actions/runs/${run.id}/jobs?per_page=100`], parseJobs, `listing the jobs of run ${run.id}`);
    for (const job of jobs) {
      if (FAILED_JOB.has(job.conclusion) || job.conclusion === "cancelled") reports.push(reportJob(gh, api, run, job));
    }
  }
  return reports;
}

// ---- The screen ----

export interface CiSummary {
  failed: number;
  cancelled: number;
  runner: number;
  code: number;
  running: number;
  rerunUsed: boolean;
  rerunOf: string[];
}

function summarize(runs: Run[], jobs: JobReport[]): CiSummary {
  const rerun = new Map<string, number>();
  for (const run of runs) if (run.attempt > 1) rerun.set(run.workflow, run.attempt);
  for (const job of jobs) if (job.attempt > 1) rerun.set(job.workflow, Math.max(job.attempt, rerun.get(job.workflow) ?? 0));
  return {
    failed: jobs.filter((j) => j.conclusion !== "cancelled").length,
    cancelled: jobs.filter((j) => j.conclusion === "cancelled").length,
    runner: jobs.filter((j) => j.guess === "runner").length,
    code: jobs.filter((j) => j.guess === "code").length,
    running: runs.filter((r) => r.status !== "completed").length,
    rerunUsed: rerun.size > 0,
    rerunOf: [...rerun].map(([workflow, attempt]) => `${workflow}, attempt ${attempt}`),
  };
}

function summaryLine(s: CiSummary): string {
  const rerun = s.rerunUsed ? `a rerun has already been used (${s.rerunOf.join("; ")})` : "no rerun has been used";
  return `Summary: ${s.failed} failed, ${s.cancelled} cancelled; ${s.runner} look like runner, ${s.code} like code; ${rerun}.`;
}

function headerLine(target: Target, runs: Run[], s: CiSummary): string {
  const count = (set: (r: Run) => boolean): number => runs.filter(set).length;
  const parts = [
    `${count((r) => r.status === "completed" && BAD_RUN.has(r.conclusion) && r.conclusion !== "cancelled")} failed`,
    `${count((r) => r.status === "completed" && r.conclusion === "cancelled")} cancelled`,
    `${count((r) => r.status === "completed" && !BAD_RUN.has(r.conclusion))} passed or skipped`,
    `${s.running} still running`,
  ];
  const short = target.sha.slice(0, 7);
  const what = target.label === "commit" ? `commit ${short}` : `${target.label} at ${short}`;
  return `CI for ${what}: ${runs.length} workflow run(s): ${parts.join(", ")}`;
}

function screen(target: Target, runs: Run[], jobs: JobReport[], s: CiSummary): string[] {
  const lines = [headerLine(target, runs, s), ""];
  if (runs.length === 0) lines.push(`No workflow runs found for ${target.sha}.`, "");
  else if (jobs.length === 0 && s.running > 0) lines.push(`Nothing failed or was cancelled so far; ${s.running} run(s) still going.`, "");
  else if (jobs.length === 0) lines.push("Nothing failed or was cancelled.", "");
  for (const job of jobs) {
    lines.push(`${job.workflow} / ${job.job}: ${job.conclusion} (attempt ${job.attempt}, runner ${job.runner})`);
    if (job.step) lines.push(`  step:  ${job.step}`);
    lines.push(`  error: ${job.error}`, `  guess: ${job.guess} (${job.reason})`, "");
  }
  if (jobs.length > 0) lines.push("Each guess (runner or code) comes from patterns in the log: a guess, not a diagnosis.");
  lines.push(summaryLine(s));
  return lines;
}

export async function cmdCi(args: string[], gh: GhFn = realGh): Promise<number | "help"> {
  const usage = `Run: ${RUNNER_CMD} ${CI_USAGE}`;
  const { positionals, flags, help } = parseFlags(args, { booleanFlags: ["json"], valueFlags: ["repo"], maxPositionals: 1, usage });
  if (help) return "help";
  const targetArg = positionals[0];
  if (!targetArg) throw new CrewCliError("MISSING_TARGET", "Missing the pull request number, commit sha or branch.", usage);
  // ".." is in no branch name, and in a `gh api` path it would leave the repository.
  if (!/^#?[A-Za-z0-9._\/-]+$/.test(targetArg) || targetArg.includes("..")) {
    throw new CrewCliError("INVALID_TARGET", `"${targetArg}" is not a pull request number, commit sha or branch name.`, usage);
  }
  const repo = stringFlag(flags, "repo");
  assertRepo(repo, usage);
  // `gh api` fills {owner}/{repo} from the repository of the current folder.
  const api = `repos/${repo ?? "{owner}/{repo}"}`;

  const target = await resolveTarget(gh, targetArg, repo, api);
  const runs = await ghJson(
    gh,
    ["run", "list", "--commit", target.sha, "--json", "databaseId,workflowName,status,conclusion,attempt,url", "--limit", "100", ...repoArgs(repo)],
    parseRuns,
    `listing the workflow runs of ${target.sha}`,
  );
  const jobs = await badJobs(gh, api, runs);
  const summary = summarize(runs, jobs);

  if (flags.get("json") === true) {
    console.log(JSON.stringify({ target: target.label, sha: target.sha, runs, jobs, summary }));
  } else {
    console.log(screen(target, runs, jobs, summary).join("\n"));
  }
  return 0;
}
