// `crew merge-when-green`: wait for a pull request's checks, rerun failures at most once, merge only when
// every required check is present and passed on the head that was checked.

import { type Flags, RUNNER_CMD, envMs, listFlag, parseFlags, stringFlag } from "./cli.ts";
import { designGate } from "./design.ts";
import { type GateOutcome, assertNotAWorker, reviewGate } from "./gate.ts";
import {
  type GhFn,
  type Sleep,
  asRecord,
  asString,
  assertRepo,
  ghJson,
  realGh,
  repoArgs,
  sameCommit,
} from "./gh.ts";
import { recordMerge } from "./results.ts";
import { parseDurationMs } from "./store.ts";
import { CrewCliError } from "./types.ts";

export const MERGE_USAGE =
  'merge-when-green <pr> --require "<check name>" [--require ...] [--timeout 60m] [--rerun-once] [--match-head <sha>] [--squash|--merge|--rebase] [--repo owner/name] [--dry-run]';

type CheckState = "pass" | "fail" | "pending" | "skipped";

export interface Check {
  name: string;
  workflow: string;
  state: CheckState;
  /** GitHub's own word for it (SUCCESS, FAILURE, IN_PROGRESS, ...). */
  detail: string;
  startedAt: string;
  /** Changes when the check ran again: lets a rerun be told apart from the failure before it. */
  stamp: string;
}

export interface PrView {
  number: string;
  state: string;
  isDraft: boolean;
  head: string;
  /** The pull request's branch name; "" when gh did not say. */
  branch: string;
  checks: Check[];
}

const PASS = new Set(["SUCCESS"]);
const SKIPPED = new Set(["NEUTRAL", "SKIPPED"]);
const STATUS_PENDING = new Set(["PENDING", "EXPECTED"]);

function checkRunState(status: string, conclusion: string): CheckState {
  if (status !== "COMPLETED") return "pending";
  if (PASS.has(conclusion)) return "pass";
  if (SKIPPED.has(conclusion)) return "skipped";
  return "fail"; // FAILURE, CANCELLED, TIMED_OUT, ACTION_REQUIRED, STARTUP_FAILURE, STALE, or anything unknown
}

function statusContextState(state: string): CheckState {
  if (PASS.has(state)) return "pass";
  if (STATUS_PENDING.has(state)) return "pending";
  return "fail"; // FAILURE, ERROR, or anything unknown
}

function parseCheck(raw: unknown): Check | null {
  const item = asRecord(raw);
  if (!item) return null;
  if (asString(item.__typename) === "StatusContext" || (item.context !== undefined && item.name === undefined)) {
    const name = asString(item.context);
    const state = asString(item.state).toUpperCase();
    if (!name) return null;
    return { name, workflow: "", state: statusContextState(state), detail: state, startedAt: asString(item.startedAt), stamp: `${state} ${asString(item.startedAt)} ${asString(item.targetUrl)}` };
  }
  const name = asString(item.name);
  if (!name) return null;
  const status = asString(item.status).toUpperCase();
  const conclusion = asString(item.conclusion).toUpperCase();
  return {
    name,
    workflow: asString(item.workflowName),
    state: checkRunState(status, conclusion),
    detail: status === "COMPLETED" ? conclusion || "no conclusion" : status || "no status",
    startedAt: asString(item.startedAt),
    stamp: `${conclusion} ${asString(item.startedAt)} ${asString(item.completedAt)} ${asString(item.detailsUrl)}`,
  };
}

const WORST_FIRST: Record<CheckState, number> = { pending: 3, fail: 2, skipped: 1, pass: 0 };

/** When a run started, or null when gh gave no usable time (missing, empty, or the zero time of a queued run). */
function startedMs(check: Check): number | null {
  const ms = Date.parse(check.startedAt);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

const worse = (a: Check, b: Check): Check => (WORST_FIRST[b.state] > WORST_FIRST[a.state] ? b : a);

/** The entry with the latest start time; of several at that time, the worst. Every entry must have a time. */
function latestOf(entries: Check[]): Check {
  const last = Math.max(...entries.map((c) => startedMs(c) ?? 0));
  return entries.filter((c) => startedMs(c) === last).reduce(worse);
}

/**
 * The entry that counts, of all the entries for one check, whatever order they are listed in. A pending entry
 * always counts. When any entry has no usable time, nothing can be shown to follow anything, so the worst result
 * counts. Otherwise the latest entry counts, except that a skipped or neutral entry never hides a failure.
 */
function countingEntry(entries: Check[]): Check {
  const pending = entries.find((c) => c.state === "pending");
  if (pending) return pending;
  if (entries.some((c) => startedMs(c) === null)) return entries.reduce(worse);
  const latest = latestOf(entries);
  const failures = entries.filter((c) => c.state === "fail");
  return latest.state === "skipped" && failures.length > 0 ? latestOf(failures) : latest;
}

/** GitHub can list a check once per run of its workflow: one entry per check counts (see `countingEntry`). */
function latestPerCheck(checks: Check[]): Check[] {
  const groups = new Map<string, Check[]>();
  for (const check of checks) {
    const key = `${check.workflow}\u0000${check.name}`;
    groups.set(key, [...(groups.get(key) ?? []), check]);
  }
  return [...groups.values()].map(countingEntry);
}

/** Null when the answer is not a pull request with a head and a check list: the caller then asks again. */
export function parsePrView(raw: unknown): PrView | null {
  const pr = asRecord(raw);
  if (!pr) return null;
  const head = asString(pr.headRefOid);
  const state = asString(pr.state).toUpperCase();
  if (!/^[0-9a-f]{40}$/i.test(head) || !state || !Array.isArray(pr.statusCheckRollup)) return null;
  const checks: Check[] = [];
  for (const item of pr.statusCheckRollup) {
    const check = parseCheck(item);
    if (!check) return null;
    checks.push(check);
  }
  const number = typeof pr.number === "number" ? String(pr.number) : "";
  return { number, state, isDraft: pr.isDraft === true, head, branch: asString(pr.headRefName), checks: latestPerCheck(checks) };
}

export function checkLabel(check: Check): string {
  return check.workflow ? `${check.workflow} / ${check.name}` : check.name;
}

/** `required` is a check's "workflow / name", or its bare name. */
function isRequired(check: Check, required: string): boolean {
  return check.name === required || checkLabel(check) === required;
}

/** The checks a --require name matches, as "workflow / name": more than one means the name is ambiguous. */
function candidates(checks: Check[], required: string): string[] {
  return [...new Set(checks.filter((c) => isRequired(c, required)).map(checkLabel))];
}

export interface Verdict {
  pending: Check[];
  failed: Check[];
  /** Required names with no check in the list. */
  missing: string[];
  /** Required checks that finished without passing or failing (skipped, neutral). */
  notPassed: Check[];
}

export function judge(checks: Check[], required: string[]): Verdict {
  return {
    pending: checks.filter((c) => c.state === "pending"),
    failed: checks.filter((c) => c.state === "fail"),
    missing: required.filter((name) => !checks.some((c) => isRequired(c, name))),
    notPassed: checks.filter((c) => c.state === "skipped" && required.some((name) => isRequired(c, name))),
  };
}

type Method = "squash" | "merge" | "rebase";

export interface MergeOptions {
  pr: string;
  required: string[];
  timeoutMs: number;
  timeoutLabel: string;
  rerunOnce: boolean;
  matchHead?: string;
  method: Method;
  repo?: string;
  dryRun: boolean;
}

export interface MergeDeps {
  gh: GhFn;
  sleep: Sleep;
  now: () => number;
  print: (line: string) => void;
  /** Lines about the merge that are not its result (stderr). */
  note: (line: string) => void;
  pollMs: number;
  /** How long after the start a required check may still be absent or skipped, as right after a draft was made ready. */
  missingGraceMs: number;
}

function names(checks: Check[]): string {
  return checks.map((c) => `${checkLabel(c)} (${c.detail})`).join(", ");
}

function blocked(code: string, message: string, fix: string, exitCode = 3): CrewCliError {
  return new CrewCliError(code, message, fix, exitCode);
}

function seeCi(o: MergeOptions): string {
  return `Run \`${RUNNER_CMD} ci ${o.pr}${o.repo ? ` --repo ${o.repo}` : ""}\` to see why. Nothing was merged.`;
}

async function fetchPr(o: MergeOptions, d: MergeDeps): Promise<PrView> {
  const args = ["pr", "view", o.pr, "--json", "number,state,isDraft,headRefOid,headRefName,statusCheckRollup", ...repoArgs(o.repo)];
  return ghJson(d.gh, args, parsePrView, `reading pull request ${o.pr} and its checks`, d.sleep);
}

/** A bare name that fits checks of more than one workflow could be satisfied by the wrong one: refuse it. */
function assertRequireUnambiguous(o: MergeOptions, pr: PrView): void {
  for (const name of o.required) {
    const found = candidates(pr.checks, name);
    if (found.length > 1) {
      throw blocked(
        "AMBIGUOUS_REQUIRE",
        `--require "${name}" matches checks in more than one workflow: ${found.map((l) => `"${l}"`).join(", ")}. Nothing was merged.`,
        `Name the one that must pass as "workflow / name", for example --require "${found[found.length - 1]}", then run the command again.`,
      );
    }
  }
}

function assertMergeable(o: MergeOptions, pr: PrView, expectedHead: string): void {
  if (pr.state !== "OPEN") {
    throw blocked("PR_NOT_OPEN", `Pull request ${o.pr} is ${pr.state.toLowerCase()}, not open. Nothing was merged.`, "Check the pull request number.");
  }
  if (pr.isDraft) {
    throw blocked("PR_IS_DRAFT", `Pull request ${o.pr} is a draft. Nothing was merged.`, "Mark it ready for review first, if it is meant to merge.");
  }
  if (!sameCommit(pr.head, expectedHead)) {
    throw blocked(
      "HEAD_MOVED",
      `The head moved: pull request ${o.pr} is now at ${pr.head}, not ${expectedHead}. Nothing was merged.`,
      `Review the new commits, then run the command again${o.matchHead ? ` with --match-head ${pr.head}` : ""}.`,
    );
  }
}

const FAILED_RUN = new Set(["failure", "cancelled", "timed_out", "startup_failure"]);

/** Runs somebody or a timer started: they are not this pull request's checks, so they are not rerun or counted. */
const NOT_THE_PRS_RUN = new Set(["workflow_dispatch", "schedule"]);

interface Run {
  id: number;
  workflow: string;
  /** One of the pull request's own checks: not started by hand or by a schedule. */
  own: boolean;
  done: boolean;
  failed: boolean;
  /** 1 for a run that was never rerun; GitHub counts up with each rerun. */
  attempt: number;
}

function parseRuns(raw: unknown): Run[] | null {
  if (!Array.isArray(raw)) return null;
  const runs: Run[] = [];
  for (const item of raw) {
    const run = asRecord(item);
    if (!run || typeof run.databaseId !== "number") return null;
    const own = !NOT_THE_PRS_RUN.has(asString(run.event).toLowerCase());
    const done = asString(run.status).toLowerCase() === "completed";
    const failed = done && FAILED_RUN.has(asString(run.conclusion).toLowerCase());
    runs.push({ id: run.databaseId, workflow: asString(run.workflowName), own, done, failed, attempt: typeof run.attempt === "number" ? run.attempt : 1 });
  }
  return runs;
}

/** The workflow runs of the pull request's branch at this head (not runs of the same commit elsewhere). */
async function listRuns(o: MergeOptions, d: MergeDeps, pr: PrView): Promise<Run[]> {
  const branch = pr.branch ? ["--branch", pr.branch] : [];
  const args = ["run", "list", "--commit", pr.head, ...branch, "--json", "databaseId,status,conclusion,workflowName,attempt,event", "--limit", "100", ...repoArgs(o.repo)];
  return ghJson(d.gh, args, parseRuns, `listing the workflow runs of ${pr.head}`, d.sleep);
}

/** A commit gets one rerun: "" when every run, failed or not, is at its first attempt, else which run used it. */
function rerunAlreadyUsed(runs: Run[]): string {
  const again = runs.filter((r) => r.attempt > 1);
  return again.length === 0 ? "" : again.map((r) => `run ${r.id} is at attempt ${r.attempt}`).join(", ");
}

const about = (runs: Run[]): string => runs.map((r) => `run ${r.id} of ${r.workflow}`).join(", ");

/**
 * The failed runs to rerun, or the runs that still go: a rerun beside one could cancel it. A run that a newer one of its
 * workflow replaced is not rerun: it would start again from the old event, and its result would hide the newer one.
 * Throws CHECKS_FAILED instead when the commit already had its rerun, or when a failed
 * check belongs to none of those runs (a status from another service, a run started by hand): a rerun cannot
 * change that check, so waiting for it would only run into the time limit.
 */
async function rerunPlan(o: MergeOptions, d: MergeDeps, pr: PrView, failed: Check[]): Promise<{ rerun: Run[]; going: Run[] }> {
  const all = await listRuns(o, d, pr);
  const going = all.filter((r) => !r.done); // also one started by hand: a rerun could cancel it
  if (going.length > 0) return { rerun: [], going };
  const runs = all.filter((r) => r.own);
  const usedBy = rerunAlreadyUsed(runs);
  // One rerun per commit, not per invocation: a run already at attempt 2 had it.
  if (usedBy) throw failedError(o, failed, true, usedBy);
  const newest = (r: Run): Run => runs.reduce((a, b) => (b.workflow === r.workflow && b.id > a.id ? b : a), r);
  const toRerun = runs.filter((r) => r.failed && newest(r) === r);
  const workflows = new Set(toRerun.map((r) => r.workflow));
  const outside = failed.filter((c) => !c.workflow || !workflows.has(c.workflow));
  if (outside.length > 0) {
    const replaced = runs.filter((r) => r.failed && newest(r) !== r && outside.some((c) => c.workflow === r.workflow));
    const why = ["no failed workflow run of this head runs them", ...replaced.map((r) => `run ${r.id} was replaced by run ${newest(r).id}`)].join("; ");
    throw blocked("CHECKS_FAILED", `${outside.length} check(s) failed that a rerun cannot change (${why}): ${names(outside)}. Nothing was merged.`, seeCi(o));
  }
  return { rerun: toRerun, going };
}

function rerunFailedJobs(o: MergeOptions, d: MergeDeps, runIds: number[]): void {
  for (const id of runIds) {
    const args = ["run", "rerun", String(id), "--failed", ...repoArgs(o.repo)];
    const res = d.gh(args);
    if (res.exitCode !== 0) {
      throw blocked("RERUN_FAILED", `\`gh ${args.join(" ")}\` failed (exit ${res.exitCode}): ${res.stderr.trim()}`, seeCi(o));
    }
    d.print(`Reran the failed jobs of run ${id} (the one rerun this commit gets).`);
  }
}

function merge(o: MergeOptions, d: MergeDeps, pr: PrView, carried: string[]): number {
  // --match-head-commit makes GitHub refuse the merge if the head changed after the last look. Never --admin.
  const args = ["pr", "merge", o.pr, `--${o.method}`, "--match-head-commit", pr.head, ...repoArgs(o.repo)];
  const res = d.gh(args);
  if (res.exitCode !== 0) {
    throw blocked(
      "MERGE_FAILED",
      `\`gh ${args.join(" ")}\` failed (exit ${res.exitCode}): ${res.stderr.trim() || res.stdout.trim() || "no message"}`,
      "Read the message: a moved head, a conflict or the rule on main refused it. This command never bypasses that rule.",
    );
  }
  d.print(`Merged #${pr.number || o.pr} (${o.method}) at ${pr.head}`);
  recordMerge(o.pr, pr.branch, pr.head, d.note, carried);
  return 0;
}

/**
 * Asks the merge gates and says what they decided, once: a waiver on stdout with the result, the rest on stderr.
 * Throws when one refuses, naming every gate that does. `said` is what an earlier look already printed. Returns the jobs
 * whose PASS is of an earlier head.
 */
async function passGates(o: MergeOptions, d: MergeDeps, pr: PrView, said: Set<string>): Promise<string[]> {
  const refusals: CrewCliError[] = [];
  const carried: string[] = [];
  for (const gate of [reviewGate, designGate]) {
    let outcome: GateOutcome;
    try {
      outcome = await gate({ pr: o.pr, head: pr.head, repo: o.repo }, d);
    } catch (err) {
      if (!(err instanceof CrewCliError)) throw err;
      refusals.push(err);
      continue;
    }
    const { note, waived } = outcome;
    if (outcome.carried) carried.push(outcome.carried);
    if (!said.has(note)) (waived ? d.print : d.note)(note);
    said.add(note);
  }
  const [first, ...more] = refusals;
  if (!first) return carried;
  if (more.length === 0) throw first;
  throw blocked(first.code, refusals.map((r) => `${r.code}: ${r.message}`).join(" "), refusals.map((r) => r.fix).join(" Also: "));
}

/** `usedBy` says which run already had this commit's one rerun, when an earlier invocation used it. */
function failedError(o: MergeOptions, failed: Check[], rerunUsed: boolean, usedBy = ""): CrewCliError {
  const after = rerunUsed ? ` after one rerun${usedBy ? ` (${usedBy}; a commit gets one rerun)` : ""}` : "";
  return blocked("CHECKS_FAILED", `${failed.length} check(s) failed${after}: ${names(failed)}. Nothing was merged.`, seeCi(o));
}

/** Why a finished check list cannot merge, or null when it can. */
function refusal(o: MergeOptions, v: Verdict, rerunUsed: boolean): CrewCliError | null {
  if (v.failed.length > 0) return failedError(o, v.failed, rerunUsed);
  if (v.missing.length > 0) {
    return blocked(
      "REQUIRED_CHECK_MISSING",
      `Required check(s) missing from the pull request's check list: ${v.missing.map((n) => `"${n}"`).join(", ")}. A newer run may have replaced the list. Nothing was merged.`,
      `Start the workflow that runs ${v.missing.length === 1 ? "it" : "them"} for this head (or fix the --require name), then run the command again.`,
    );
  }
  if (v.notPassed.length > 0) {
    return blocked(
      "REQUIRED_CHECK_NOT_PASSED",
      `Required check(s) did not pass: ${names(v.notPassed)}. Nothing was merged.`,
      "A skipped check is not a passed check: run it for this head, then run the command again.",
    );
  }
  return null;
}

/** Each failed check and the stamp of that failure, taken when the rerun is asked for. */
function stamps(checks: Check[]): Map<string, string> {
  return new Map(checks.map((c) => [checkLabel(c), c.stamp]));
}

/**
 * The checks the rerun still owes a result for. After a rerun GitHub can go on showing a failure from before it,
 * or drop the check from the list for a moment, also while other rerun jobs have already finished. Each check that
 * had failed must be back with a new result, and one that is not skipped, before anything is merged.
 */
function awaitingRerun(checks: Check[], beforeRerun: Map<string, string>): string[] {
  const owed = [...beforeRerun].filter(([label, stamp]) => {
    const now = checks.find((c) => checkLabel(c) === label);
    return !now || now.stamp === stamp || now.state === "skipped";
  });
  return owed.map(([label]) => label);
}

async function dryRun(o: MergeOptions, d: MergeDeps, pr: PrView, v: Verdict): Promise<number> {
  const say = (text: string): void => d.print(`Dry run: ${text}`);
  try {
    await passGates(o, d, pr, new Set());
  } catch (err) {
    if (!(err instanceof CrewCliError)) throw err;
    say(`would not merge. ${err.code}: ${err.message} ${err.fix}`);
    return 3;
  }
  if (v.pending.length > 0) {
    say(`would wait up to ${o.timeoutLabel}; still pending: ${names(v.pending)}.`);
    return 2;
  }
  if (v.failed.length > 0 && o.rerunOnce) {
    try {
      const { rerun, going } = await rerunPlan(o, d, pr, v.failed);
      if (going.length > 0) say(`would wait for ${about(going)} before a rerun; failed: ${names(v.failed)}.`);
      else say(`would rerun the failed jobs of run ${rerun.map((r) => r.id).join(", ")} once, then wait again; failed: ${names(v.failed)}.`);
      return 2;
    } catch (err) {
      if (!(err instanceof CrewCliError) || err.code !== "CHECKS_FAILED") throw err;
      say(`would not merge. ${err.message}`);
      return 3;
    }
  }
  const why = refusal(o, v, false);
  if (why) {
    say(`would not merge. ${why.message}`);
    return 3;
  }
  say(`would merge #${pr.number || o.pr} (${o.method}) at ${pr.head}: every required check passed (${o.required.join(", ")}), none failed, none pending.`);
  return 0;
}

function timedOut(o: MergeOptions, d: MergeDeps, v: Verdict, owed: string[], going: Run[]): CrewCliError {
  const waiting = [...v.pending.map(checkLabel), ...v.missing.map((n) => `${n} (not in the list yet)`)];
  if (owed.length > 0) waiting.push(`the rerun to show a new result for ${owed.join(", ")}`);
  if (waiting.length === 0) waiting.push(going.length > 0 ? about(going) : "the rerun to start");
  d.print(`Timed out after ${o.timeoutLabel}. Still pending: ${waiting.join(", ")}`);
  return blocked(
    "CHECKS_TIMEOUT",
    `Pull request ${o.pr} was not ready after ${o.timeoutLabel}; still pending: ${waiting.join(", ")}. Nothing was merged.`,
    "Run the same command again to keep waiting.",
    5,
  );
}

export async function mergeWhenGreen(o: MergeOptions, d: MergeDeps): Promise<number> {
  const startedAt = d.now();
  let deadline = startedAt + o.timeoutMs;
  let expectedHead = o.matchHead ?? "";
  const said = new Set<string>();
  let rerunUsed = false;
  let beforeRerun = new Map<string, string>();
  let going: Run[] = [];

  while (true) {
    const pr = await fetchPr(o, d);
    if (!expectedHead) expectedHead = pr.head;
    assertMergeable(o, pr, expectedHead);
    assertRequireUnambiguous(o, pr);
    const v = judge(pr.checks, o.required);
    if (o.dryRun) return dryRun(o, d, pr, v);
    if (said.size === 0) {
      const before = d.now();
      await passGates(o, d, pr, said); // before the wait: a missing review or design check is said at once
      deadline += d.now() - before; // the time limit is for the checks
    }

    // After a rerun GitHub can show the old failures for a moment, or not list the check: that is not a second
    // failure and not a pass. A failure that is new (another check, or a new result of the same one) is.
    const owed = rerunUsed ? awaitingRerun(pr.checks, beforeRerun) : [];
    const stale = owed.length > 0 && v.failed.every((c) => beforeRerun.get(checkLabel(c)) === c.stamp);
    const awaited = v.failed.length === 0 && v.missing.length + v.notPassed.length > 0 && d.now() - startedAt < d.missingGraceMs;
    if (v.pending.length === 0 && !stale && !awaited) {
      if (v.failed.length > 0 && o.rerunOnce && !rerunUsed) {
        const plan = await rerunPlan(o, d, pr, v.failed);
        going = plan.going;
        if (going.length === 0) {
          rerunFailedJobs(o, d, plan.rerun.map((r) => r.id));
          rerunUsed = true;
          beforeRerun = stamps(v.failed);
        }
      } else {
        const why = refusal(o, v, rerunUsed);
        if (why) throw why;
        return merge(o, d, pr, await passGates(o, d, pr, said)); // again: a check may have failed while CI ran
      }
    }

    if (d.now() >= deadline) throw timedOut(o, d, v, owed, going);
    await d.sleep(Math.max(1, Math.min(d.pollMs, deadline - d.now())));
  }
}

function pickMethod(flags: Flags): Method {
  const chosen = (["squash", "merge", "rebase"] as const).filter((m) => flags.get(m) === true);
  if (chosen.length > 1) {
    throw new CrewCliError("INVALID_METHOD", `Pick one of --squash, --merge, --rebase (got ${chosen.map((m) => `--${m}`).join(" and ")}).`, `Run: ${RUNNER_CMD} ${MERGE_USAGE}`);
  }
  return chosen[0] ?? "squash";
}

function readOptions(args: string[]): MergeOptions | null {
  const usage = `Run: ${RUNNER_CMD} ${MERGE_USAGE}`;
  const { positionals, flags, help } = parseFlags(args, {
    booleanFlags: ["rerun-once", "squash", "merge", "rebase", "dry-run"],
    valueFlags: ["timeout", "match-head", "repo"],
    listFlags: ["require"],
    maxPositionals: 1,
    usage,
  });
  if (help) return null;
  const pr = (positionals[0] ?? "").replace(/^#/, "");
  if (!pr) throw new CrewCliError("MISSING_PR", "Missing the pull request number.", usage);
  if (!/^\d+$/.test(pr)) throw new CrewCliError("INVALID_PR", `"${pr}" is not a pull request number.`, usage);
  const required = listFlag(flags, "require").map((n) => n.trim()).filter(Boolean);
  if (required.length === 0) {
    throw new CrewCliError(
      "MISSING_REQUIRE",
      "Missing --require: name at least one check that must have passed. Without it an empty check list would look green.",
      usage,
    );
  }
  const timeoutLabel = stringFlag(flags, "timeout") ?? "60m";
  const timeoutMs = parseDurationMs(timeoutLabel);
  if (timeoutMs === null || timeoutMs <= 0) {
    throw new CrewCliError("INVALID_TIMEOUT", `Invalid timeout duration "${timeoutLabel}".`, "Use a positive duration like 30s, 10m, 1h, or 500ms.");
  }
  const matchHead = stringFlag(flags, "match-head");
  if (matchHead !== undefined && !/^[0-9a-f]{7,40}$/i.test(matchHead)) {
    throw new CrewCliError("INVALID_SHA", `--match-head "${matchHead}" is not a commit sha (7 to 40 hex characters).`, usage);
  }
  const repo = stringFlag(flags, "repo");
  assertRepo(repo, usage);
  return {
    pr,
    required,
    timeoutMs,
    timeoutLabel,
    rerunOnce: flags.get("rerun-once") === true,
    matchHead,
    method: pickMethod(flags),
    repo,
    dryRun: flags.get("dry-run") === true,
  };
}

export async function cmdMergeWhenGreen(args: string[], gh: GhFn = realGh): Promise<number | "help"> {
  const options = readOptions(args);
  if (!options) return "help";
  assertNotAWorker("MERGE_NOT_ALLOWED", "merge a pull request", "Finish your report; only the orchestrator merges.");
  return mergeWhenGreen(options, {
    gh,
    sleep: (ms) => Bun.sleep(ms),
    now: () => Date.now(),
    print: (line) => console.log(line),
    note: (line) => console.error(line),
    pollMs: envMs("CREW_POLL_MS", 30_000),
    missingGraceMs: envMs("CREW_MISSING_GRACE_MS", 120_000),
  });
}
