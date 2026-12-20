// `crew merge-when-green`: wait for a pull request's checks, rerun failures at most once, merge only when
// every required check is present and passed on the head that was checked.

import { type Flags, RUNNER_CMD, envMs, listFlag, parseFlags, stringFlag } from "./cli.ts";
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

/**
 * Whether `a` is the entry that counts, of two entries for the same check. A pending entry always counts over a
 * finished one, whatever the times say. Of two finished entries the later one counts; when the times are equal or
 * one of them is unknown, the worse result counts, so a pass never hides a failure it cannot be shown to follow.
 */
function countsOver(a: Check, b: Check): boolean {
  if ((a.state === "pending") !== (b.state === "pending")) return a.state === "pending";
  const at = startedMs(a);
  const bt = startedMs(b);
  if (at !== null && bt !== null && at !== bt) return at > bt;
  return WORST_FIRST[a.state] > WORST_FIRST[b.state];
}

/** GitHub can list a check once per run of its workflow: one entry per check counts (see `countsOver`). */
function latestPerCheck(checks: Check[]): Check[] {
  const latest = new Map<string, Check>();
  for (const check of checks) {
    const key = `${check.workflow}\u0000${check.name}`;
    const seen = latest.get(key);
    if (!seen || countsOver(check, seen)) latest.set(key, check);
  }
  return [...latest.values()];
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
  pollMs: number;
  /** How long after the start a required check may still be absent from the list before that counts as missing. */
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

interface FailedRun {
  id: number;
  /** 1 for a run that was never rerun; GitHub counts up with each rerun. */
  attempt: number;
}

function parseFailedRuns(raw: unknown): FailedRun[] | null {
  if (!Array.isArray(raw)) return null;
  const runs: FailedRun[] = [];
  for (const item of raw) {
    const run = asRecord(item);
    if (!run || typeof run.databaseId !== "number") return null;
    const conclusion = asString(run.conclusion).toLowerCase();
    if (asString(run.status).toLowerCase() === "completed" && FAILED_RUN.has(conclusion)) {
      runs.push({ id: run.databaseId, attempt: typeof run.attempt === "number" ? run.attempt : 1 });
    }
  }
  return runs;
}

/** The failed workflow runs of the pull request's branch at this head (not runs of the same commit elsewhere). */
async function failedRuns(o: MergeOptions, d: MergeDeps, pr: PrView): Promise<FailedRun[]> {
  const branch = pr.branch ? ["--branch", pr.branch] : [];
  const args = ["run", "list", "--commit", pr.head, ...branch, "--json", "databaseId,status,conclusion,workflowName,attempt", "--limit", "100", ...repoArgs(o.repo)];
  return ghJson(d.gh, args, parseFailedRuns, `listing the workflow runs of ${pr.head}`, d.sleep);
}

/** A commit gets one rerun: "" when every failed run is at its first attempt, else which run already used it. */
function rerunAlreadyUsed(runs: FailedRun[]): string {
  const again = runs.filter((r) => r.attempt > 1);
  return again.length === 0 ? "" : again.map((r) => `run ${r.id} is at attempt ${r.attempt}`).join(", ");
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

function merge(o: MergeOptions, d: MergeDeps, pr: PrView): number {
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
  return 0;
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
 * After a rerun GitHub can go on showing a failure from before it, also while other rerun jobs have already
 * finished. True when every failure in the list is one of those: the rerun is still running, nothing failed twice.
 */
function onlyEarlierFailures(failed: Check[], beforeRerun: Map<string, string>): boolean {
  return failed.length > 0 && failed.every((c) => beforeRerun.get(checkLabel(c)) === c.stamp);
}

async function dryRun(o: MergeOptions, d: MergeDeps, pr: PrView, v: Verdict): Promise<number> {
  const say = (text: string): void => d.print(`Dry run: ${text}`);
  if (v.pending.length > 0) {
    say(`would wait up to ${o.timeoutLabel}; still pending: ${names(v.pending)}.`);
    return 2;
  }
  if (v.failed.length > 0 && o.rerunOnce) {
    const runs = await failedRuns(o, d, pr);
    const usedBy = rerunAlreadyUsed(runs);
    if (usedBy) {
      say(`would not merge. ${failedError(o, v.failed, true, usedBy).message}`);
      return 3;
    }
    if (runs.length > 0) {
      say(`would rerun the failed jobs of run ${runs.map((r) => r.id).join(", ")} once, then wait again; failed: ${names(v.failed)}.`);
      return 2;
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

function timedOut(o: MergeOptions, d: MergeDeps, v: Verdict, stale: boolean): CrewCliError {
  const waiting = stale
    ? [`the rerun to show up (checks still show the earlier failures: ${names(v.failed)})`]
    : [...v.pending.map(checkLabel), ...v.missing.map((n) => `${n} (not in the list yet)`)];
  if (waiting.length === 0) waiting.push("the rerun to start");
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
  const deadline = startedAt + o.timeoutMs;
  let expectedHead = o.matchHead ?? "";
  let rerunUsed = false;
  let beforeRerun = new Map<string, string>();

  while (true) {
    const pr = await fetchPr(o, d);
    if (!expectedHead) expectedHead = pr.head;
    assertMergeable(o, pr, expectedHead);
    assertRequireUnambiguous(o, pr);
    const v = judge(pr.checks, o.required);
    if (o.dryRun) return dryRun(o, d, pr, v);

    // After a rerun GitHub can show the old failures for a moment: they are not a second failure.
    const stale = rerunUsed && v.pending.length === 0 && onlyEarlierFailures(v.failed, beforeRerun);
    const awaited = v.failed.length === 0 && v.missing.length > 0 && d.now() - startedAt < d.missingGraceMs;
    if (v.pending.length === 0 && !stale && !awaited) {
      if (v.failed.length > 0 && o.rerunOnce && !rerunUsed) {
        const runs = await failedRuns(o, d, pr);
        const usedBy = rerunAlreadyUsed(runs);
        // One rerun per commit, not per invocation: a run already at attempt 2 had it.
        if (usedBy) throw failedError(o, v.failed, true, usedBy);
        if (runs.length === 0) throw failedError(o, v.failed, false);
        rerunFailedJobs(o, d, runs.map((r) => r.id));
        rerunUsed = true;
        beforeRerun = stamps(v.failed);
      } else {
        const why = refusal(o, v, rerunUsed);
        if (why) throw why;
        return merge(o, d, pr);
      }
    }

    if (d.now() >= deadline) throw timedOut(o, d, v, stale);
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
  return mergeWhenGreen(options, {
    gh,
    sleep: (ms) => Bun.sleep(ms),
    now: () => Date.now(),
    print: (line) => console.log(line),
    pollMs: envMs("CREW_POLL_MS", 30_000),
    missingGraceMs: envMs("CREW_MISSING_GRACE_MS", 120_000),
  });
}
