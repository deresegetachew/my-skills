// `crew results`: what each pull request took to build, to compare setups on numbers. `merge-when-green` records each
// merge in `.crew/results.jsonl`; the pull request's jobs are those of its branch since that branch's merge before. What
// the runner cannot see (a subagent's round, a mistake found later) is added by hand.

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { RUNNER_CMD, parseFlags, printTable, stringFlag } from "./cli.ts";
import { isBuilder } from "./design_first.ts";
import { asRecord } from "./gh.ts";
import { branchName, ensureCrewExcluded, getRepoRoot } from "./git.ts";
import { describeSize } from "./limits.ts";
import { gateOf, seenVerdict } from "./rounds.ts";
import { crewDir, ensureCrewDirs, listJobs } from "./store.ts";
import { CrewCliError, type JobRecord } from "./types.ts";

export const RESULTS_USAGE = `results
  results add <pr> --mistake "<what>" --found-by "<who>"
  results add <pr> --round <build|review> --model <model> --start <YYYY-MM-DDTHH:MM> [--cost <usd>] [--failed]`;

/** `carried`: the reviews whose PASS was of an earlier head with the same change. */
export interface Merge { kind: "merge"; pr: string; branch: string; head: string; at: string; carried?: string[] }
interface Mistake { kind: "mistake"; pr: string; what: string; foundBy: string }
interface Round { kind: "round"; pr: string; round: "build" | "review"; model: string; start: string; cost: number | null; failed: boolean }
type Entry = Merge | Mistake | Round;

const resultsFile = (root: string): string => join(crewDir(root), "results.jsonl");

function parseEntry(line: string): Entry | null {
  try {
    const e = asRecord(JSON.parse(line));
    const text = (...keys: string[]): boolean => keys.every((k) => typeof e?.[k] === "string");
    const usable = (e?.kind === "merge" && text("pr", "branch", "at")) || (e?.kind === "mistake" && text("pr", "what", "foundBy")) || (e?.kind === "round" && text("pr", "round", "model", "start"));
    return usable ? (e as unknown as Entry) : null;
  } catch {
    return null;
  }
}

/** The entries, oldest first, each once. `note` is told about lines that cannot be read. */
function readEntries(root: string, note: (line: string) => void = () => {}): Entry[] {
  if (!existsSync(resultsFile(root))) return [];
  const lines = [...new Set(readFileSync(resultsFile(root), "utf8").split("\n").filter(Boolean))];
  const entries = lines.flatMap((line) => parseEntry(line) ?? []);
  if (entries.length < lines.length) note(`${lines.length - entries.length} line(s) of ${resultsFile(root)} cannot be read and are left out.`);
  return entries;
}

export function readMerges(root: string): Merge[] {
  return readEntries(root).filter((e) => e.kind === "merge");
}

function append(root: string, entry: Entry): void {
  ensureCrewExcluded(root);
  ensureCrewDirs(root);
  // A half-written last line must not swallow this one.
  const torn = existsSync(resultsFile(root)) && !/(^|\n)$/.test(readFileSync(resultsFile(root), "utf8"));
  appendFileSync(resultsFile(root), `${torn ? "\n" : ""}${JSON.stringify(entry)}\n`, "utf8");
}

/** Called once the pull request is merged; a record that fails is only said. */
export function recordMerge(pr: string, branch: string, head: string, note: (line: string) => void, carried: string[] = []): void {
  try {
    if (!branch) throw new Error("gh did not name its branch");
    append(getRepoRoot(process.cwd()), { kind: "merge", pr, branch, head, at: new Date().toISOString(), ...(carried.length > 0 ? { carried } : {}) });
  } catch (err) {
    note(`The merge of pull request ${pr} is not recorded: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// --- the table ---

interface Result {
  pr: string;
  merged: boolean;
  setup: string;
  builds: number;
  reviews: number;
  /** The heads that failed a review, one entry each, and null for each review whose report nobody has seen. */
  failed: Array<string | null>;
  hours: number | null;
  /** What each job and round cost, null where nobody knows. */
  costs: Array<number | null>;
  mistakes: Mistake[];
  /** Reviews over the size limit that the owner allowed, each once. */
  oversize: string[];
  /** Jobs that ran in its time and name no branch: they may be its own, so they are said and not counted. */
  unplaced: string[];
}

/** The branch a job is of; null when it was given a version but no branch is known, undefined when it was given none. */
function branchOf(job: JobRecord): string | null | undefined {
  if (job.branch === null) return undefined;
  if (gateOf(job.role)) return job.reviewOf ?? null;
  return /^([0-9a-f]{7,40}|HEAD.*)$/.test(job.branch) ? null : branchName(job.branch);
}

/** The jobs after the merge before this one with that branch name, up to this merge. */
function jobsUpTo(merge: Merge, entries: Entry[], jobs: JobRecord[]): JobRecord[] {
  const before = entries.findLast((e) => e.kind === "merge" && e.branch === merge.branch && e.at < merge.at) as Merge | undefined;
  return jobs.filter((j) => j.start > (before?.at ?? "") && j.start <= merge.at);
}

function summarize(pr: string, entries: Entry[], allJobs: JobRecord[]): Result {
  const mine = entries.filter((e) => e.pr === pr);
  const merge = mine.findLast((e) => e.kind === "merge");
  const near = merge ? jobsUpTo(merge, entries, allJobs) : [];
  const jobs = near.filter((j) => branchOf(j) === merge?.branch);
  const added = mine.filter((e) => e.kind === "round");
  // Only a job that gave an answer is a round: not a failed, canceled or timed-out one, nor one still running.
  const answered = jobs.filter((j) => j.status === "done");
  const builds = answered.filter((j) => isBuilder([j.role, j.agent ?? j.role]));
  const reviews = answered.filter((j) => gateOf(j.role));
  const addedBuilds = added.filter((r) => r.round === "build");
  const addedReviews = added.filter((r) => r.round === "review");
  const failed = reviews.flatMap((j) => {
    const verdict = seenVerdict(j);
    return verdict === undefined ? [null] : verdict && !verdict.pass ? [j.head ?? verdict.sha] : [];
  });
  const setups = [
    ...builds.map((j) => `${j.machine === "local" ? "local" : "remote"} job, ${j.model ?? "default model"}`),
    ...addedBuilds.map((r) => `subagent, ${r.model}`),
  ];
  const starts = [...jobs, ...added].map((r) => Date.parse(r.start)).filter(Number.isFinite);
  const first = starts.length > 0 ? Math.min(...starts) : 0;
  return {
    pr,
    merged: merge !== undefined,
    setup: [...new Set(setups)].sort().join(" + ") || "not recorded",
    builds: setups.length,
    reviews: reviews.length + addedReviews.length,
    failed: [...new Set(failed.filter((h) => h !== null)), ...failed.filter((h) => h === null), ...addedReviews.filter((r) => r.failed).map((r) => r.start)],
    hours: merge && starts.length > 0 ? Math.max(0, Date.parse(merge.at) - first) / 3_600_000 : null,
    costs: [...jobs.map((j) => j.costUsd ?? null), ...added.map((r) => r.cost)],
    mistakes: mine.filter((e) => e.kind === "mistake"),
    oversize: [...new Set(jobs.flatMap((j) => (j.size?.ownerOk === undefined ? [] : describeSize(j.size))))],
    unplaced: near.filter((j) => branchOf(j) === null && Date.parse(j.start) >= first).map((j) => j.id),
  };
}

const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0);
const known = <T>(values: Array<T | null>): T[] => values.filter((v) => v !== null);

/** What is known of a list, and how much is not. */
function cell<T>(values: Array<T | null>, show: (seen: T[]) => string): string {
  const missing = values.length - known(values).length;
  if (missing === 0) return show(known(values));
  return missing === values.length ? "not known" : `${show(known(values))} + ${missing} not known`;
}

const costCell = (costs: Array<number | null>): string => (costs.length === 0 ? "not known" : cell(costs, (seen) => `$${sum(seen).toFixed(2)}`));
const failedCell = (failed: Array<string | null>): string => cell(failed, (seen) => String(seen.length));

/** An average, saying how many pull requests it is of when some have no number. */
function mean(values: Array<number | null>, show: (n: number) => string): string {
  const numbers = known(values);
  if (numbers.length === 0) return "not known";
  return show(sum(numbers) / numbers.length) + (numbers.length < values.length ? ` (of ${numbers.length})` : "");
}

function setupRow(setup: string, rows: Result[]): string[] {
  const average = (pick: (r: Result) => number): string => mean(rows.map(pick), (n) => n.toFixed(1));
  const whole = rows.map((r) => (r.costs.length > 0 && !r.costs.includes(null) ? sum(known(r.costs)) : null));
  return [setup, String(rows.length), average((r) => r.builds), average((r) => r.reviews), mean(rows.map((r) => (r.failed.includes(null) ? null : r.failed.length)), (n) => n.toFixed(1)), mean(rows.map((r) => r.hours), (n) => n.toFixed(1)), mean(whole, (n) => `$${n.toFixed(2)}`), average((r) => r.mistakes.length)];
}

function show(root: string): number {
  const entries = readEntries(root, (line) => console.error(line));
  const jobs = listJobs(root);
  const results = [...new Set(entries.map((e) => e.pr))].sort((a, b) => Number(a) - Number(b)).map((pr) => summarize(pr, entries, jobs));
  if (results.length === 0) {
    console.log("No results yet: `merge-when-green` records each merge, `results add` a subagent's round or a mistake.");
    return 0;
  }
  printTable([
    ["pr", "built by", "builds", "reviews", "failed", "hours", "cost", "mistakes"],
    ...results.map((r) => [`#${r.pr}`, r.setup, String(r.builds), String(r.reviews), failedCell(r.failed), r.merged ? (r.hours?.toFixed(1) ?? "not known") : "no merge", costCell(r.costs), String(r.mistakes.length)]),
  ]);
  const merged = results.filter((r) => r.merged);
  if (merged.length > 0) {
    console.log("\nAverage per merged pull request:");
    const setups = [...new Set(merged.map((r) => r.setup))].sort();
    printTable([["built by", "prs", "builds", "reviews", "failed", "hours", "cost", "mistakes"], ...setups.map((s) => setupRow(s, merged.filter((r) => r.setup === s)))]);
  }
  const unsure = results.filter((r) => r.unplaced.length > 0);
  const count = new Set(unsure.flatMap((r) => r.unplaced)).size;
  if (count > 0) {
    console.log(`\n${count} job${count === 1 ? " is" : "s are"} not counted: no branch is recorded for ${count === 1 ? "it" : "them"} (a review from before this version, or a job started by a commit). The numbers for ${unsure.map((r) => `#${r.pr}`).join(", ")} may be too low.`);
  }
  if (results.some((r) => r.oversize.length > 0)) console.log("\nReviewed over the size limit:");
  for (const r of results) for (const size of r.oversize) console.log(`#${r.pr}: ${size}`);
  const carried = entries.flatMap((e) => (e.kind === "merge" && Array.isArray(e.carried) ? [`#${e.pr}: ${e.carried.join(", ")}`] : []));
  if (carried.length > 0) console.log(["\nMerged on a PASS of an earlier head with the same change:", ...carried].join("\n"));
  const mistakes = results.flatMap((r) => r.mistakes);
  if (mistakes.length > 0) console.log("\nMistakes found after merging:");
  for (const m of mistakes) console.log(`#${m.pr}: ${m.what} (found by ${m.foundBy})`);
  return 0;
}

// --- results add ---

function readAdded(args: string[]): Entry {
  const usage = `Run: ${RUNNER_CMD} ${RESULTS_USAGE}`;
  const { positionals, flags } = parseFlags(args, { booleanFlags: ["failed"], valueFlags: ["mistake", "found-by", "round", "model", "start", "cost"], maxPositionals: 1, usage });
  const invalid = (message: string, fix = usage): CrewCliError => new CrewCliError("INVALID_RESULT", message, fix);
  const text = (name: string): string => (stringFlag(flags, name) ?? "").trim().replace(/\s+/g, " ");
  const pr = (positionals[0] ?? "").replace(/^#/, "");
  if (!/^\d+$/.test(pr)) throw new CrewCliError("INVALID_PR", `"${pr}" is not a pull request number.`, usage);
  if (flags.has("mistake") === flags.has("round")) throw invalid("Give either --mistake or --round.");

  if (flags.has("mistake")) {
    const extra = ["model", "start", "cost", "failed"].find((f) => flags.has(f));
    if (extra) throw invalid(`--${extra} belongs to --round, not to --mistake.`);
    const entry: Mistake = { kind: "mistake", pr, what: text("mistake"), foundBy: text("found-by") };
    if (!entry.what || !entry.foundBy) throw invalid("A mistake needs what it was and --found-by, who found it.");
    return entry;
  }
  const round = text("round");
  if (round !== "build" && round !== "review") throw invalid(`--round "${round}" is not build or review.`);
  if (!text("model")) throw invalid("A round needs --model, the model the subagent ran on.");
  if (flags.has("failed") && round !== "review") throw invalid("--failed is for a review that said FAIL.");
  const start = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text("start")) ? Date.parse(text("start")) : NaN;
  if (!(start <= Date.now())) throw invalid(`--start "${text("start")}" is not a past time.`, "Give when the round began, such as 2026-12-23T09:30 (local time) or 2026-12-23T09:30Z.");
  const cost = flags.has("cost") ? Number(text("cost").replace(/^\$/, "") || NaN) : null;
  if (cost !== null && !(cost >= 0 && Number.isFinite(cost))) throw invalid(`--cost "${text("cost")}" is not an amount in US dollars.`);
  return { kind: "round", pr, round, model: text("model"), start: new Date(start).toISOString(), cost, failed: flags.has("failed") };
}

export function cmdResults(root: string, args: string[]): number {
  if (args[0] !== "add") {
    parseFlags(args, { maxPositionals: 0, usage: `Run: ${RUNNER_CMD} ${RESULTS_USAGE}` });
    return show(root);
  }
  const entry = readAdded(args.slice(1));
  const seen = readEntries(root);
  const known = seen.some((e) => JSON.stringify(e) === JSON.stringify(entry));
  if (!known) append(root, entry);
  const what = entry.kind === "round" ? `a subagent's ${entry.round} round` : "a mistake found after merging";
  console.log(`${known ? "Already recorded" : "Recorded"} for pull request ${entry.pr}: ${what}.`);
  if (!seen.some((e) => e.kind === "merge" && e.pr === entry.pr)) console.log(`No merge of pull request ${entry.pr} is recorded here (merge-when-green does that).`);
  return 0;
}
