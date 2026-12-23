// `crew results`: what each pull request took to build, to compare setups on numbers. `merge-when-green` records the
// merge with the jobs of its branch; what the runner cannot see (a subagent's round, a mistake found later) is added.

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { RUNNER_CMD, parseFlags, printTable, stringFlag } from "./cli.ts";
import { isBuilder } from "./design_first.ts";
import { readVerdict } from "./gate.ts";
import { asRecord } from "./gh.ts";
import { ensureCrewExcluded, isReadOnlyRole } from "./git.ts";
import { jobsOnBranch } from "./rounds.ts";
import { crewDir, ensureCrewDirs, listJobs, readJob } from "./store.ts";
import { CrewCliError, type JobRecord } from "./types.ts";

export const RESULTS_USAGE = `results
  results add <pr> --mistake "<what>" --found-by "<who>"
  results add <pr> --round <build|review> --model <model> --start <YYYY-MM-DDTHH:MM> [--cost <usd>] [--failed]`;

interface Merge { kind: "merge"; pr: string; branch: string; head: string; at: string; jobs: string[] }
interface Mistake { kind: "mistake"; pr: string; what: string; foundBy: string }
interface Round { kind: "round"; pr: string; round: "build" | "review"; model: string; start: string; cost: number | null; failed: boolean }
type Entry = Merge | Mistake | Round;

const resultsFile = (root: string): string => join(crewDir(root), "results.jsonl");

function parseEntry(line: string): Entry | null {
  try {
    const e = asRecord(JSON.parse(line));
    const text = (...keys: string[]): boolean => keys.every((k) => typeof e?.[k] === "string");
    const usable = (e?.kind === "merge" && text("pr", "at") && Array.isArray(e.jobs)) || (e?.kind === "mistake" && text("pr", "what", "foundBy")) || (e?.kind === "round" && text("pr", "round", "model", "start"));
    return usable ? (e as unknown as Entry) : null;
  } catch {
    return null;
  }
}

function readEntries(root: string): Entry[] {
  if (!existsSync(resultsFile(root))) return [];
  const lines = readFileSync(resultsFile(root), "utf8").split("\n").filter(Boolean);
  const entries = lines.flatMap((line) => parseEntry(line) ?? []);
  if (entries.length < lines.length) console.error(`${lines.length - entries.length} line(s) of ${resultsFile(root)} cannot be read and are left out.`);
  return entries;
}

function append(root: string, entry: Entry): void {
  ensureCrewExcluded(root);
  ensureCrewDirs(root);
  appendFileSync(resultsFile(root), `${JSON.stringify(entry)}\n`, "utf8");
}

/**
 * Finds a pull request's jobs before the merge, while its branch still exists, and returns what records it afterwards.
 * Neither step may stop a merge: what goes wrong is said with `note`.
 */
export function mergeRecorder(root: string, pr: string, branch: string, head: string, note: (line: string) => void): () => void {
  const attempt = <T>(step: () => T): T | undefined => {
    try {
      return step();
    } catch (err) {
      note(`The results of pull request ${pr} are not recorded: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    }
  };
  const jobs = attempt(() => {
    if (!branch) throw new Error("gh did not name its branch.");
    // A branch name used before keeps its old jobs with the pull request they belonged to.
    const taken = new Set(readEntries(root).flatMap((e) => (e.kind === "merge" ? e.jobs : [])));
    return jobsOnBranch(root, branch, listJobs(root).filter((j) => !taken.has(j.id))).map((j) => j.id);
  });
  return () => {
    if (jobs) attempt(() => append(root, { kind: "merge", pr, branch, head, at: new Date().toISOString(), jobs }));
  };
}

// --- the table ---

interface Result {
  pr: string;
  merged: boolean;
  setup: string;
  builds: number;
  reviews: number;
  failed: number;
  hours: number | null;
  /** What each job and round cost, null where nobody knows. */
  costs: Array<number | null>;
  mistakes: Mistake[];
}

function jobRound(job: JobRecord): { round: Round["round"] | null; setup: string; failed: boolean } {
  const gaveNothing = job.status === "error" || job.status === "canceled"; // it still has a cost
  const kind = isBuilder([job.role, job.agent ?? job.role]) ? "build" : isReadOnlyRole(job.role) && job.role !== "researcher" ? "review" : null;
  return {
    round: gaveNothing ? null : kind,
    setup: `${job.machine === "local" ? "local" : "remote"} job, ${job.model ?? "default model"}`,
    failed: readVerdict(job.resultText ?? "")?.pass === false,
  };
}

function summarize(root: string, pr: string, entries: Entry[]): Result {
  const mine = entries.filter((e) => e.pr === pr);
  const merge = mine.findLast((e) => e.kind === "merge");
  const jobs = (merge?.jobs ?? []).flatMap((id) => readJob(root, id) ?? []);
  const added = mine.filter((e) => e.kind === "round");
  const rounds = [...jobs.map(jobRound), ...added.map((r) => ({ ...r, setup: `subagent, ${r.model}` }))];
  const builds = rounds.filter((r) => r.round === "build");
  const reviews = rounds.filter((r) => r.round === "review");
  const starts = [...jobs, ...added].map((r) => Date.parse(r.start)).filter(Number.isFinite);
  return {
    pr,
    merged: merge !== undefined,
    setup: [...new Set(builds.map((b) => b.setup))].sort().join(" + ") || "not recorded",
    builds: builds.length,
    reviews: reviews.length,
    failed: reviews.filter((r) => r.failed).length,
    hours: merge && starts.length > 0 ? Math.max(0, Date.parse(merge.at) - Math.min(...starts)) / 3_600_000 : null,
    costs: [...jobs.map((j) => j.costUsd ?? null), ...added.map((r) => r.cost)],
    mistakes: mine.filter((e) => e.kind === "mistake"),
  };
}

const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0);
const known = (values: Array<number | null>): number[] => values.filter((v) => v !== null);

function costCell(costs: Array<number | null>): string {
  const priced = known(costs);
  if (priced.length === 0) return "not known";
  const missing = costs.length - priced.length;
  return `$${sum(priced).toFixed(2)}${missing > 0 ? ` + ${missing} not known` : ""}`;
}

/** An average, saying how many pull requests it is of when some have no number. */
function mean(values: Array<number | null>, show: (n: number) => string): string {
  const numbers = known(values);
  if (numbers.length === 0) return "not known";
  return show(sum(numbers) / numbers.length) + (numbers.length < values.length ? ` (of ${numbers.length})` : "");
}

function setupRow(setup: string, rows: Result[]): string[] {
  const average = (pick: (r: Result) => number): string => mean(rows.map(pick), (n) => n.toFixed(1));
  const whole = rows.map((r) => (r.costs.length > 0 && !r.costs.includes(null) ? sum(known(r.costs)) : null));
  return [setup, String(rows.length), average((r) => r.builds), average((r) => r.reviews), average((r) => r.failed), mean(rows.map((r) => r.hours), (n) => n.toFixed(1)), mean(whole, (n) => `$${n.toFixed(2)}`), average((r) => r.mistakes.length)];
}

function show(root: string): number {
  const entries = readEntries(root);
  const results = [...new Set(entries.map((e) => e.pr))].sort((a, b) => Number(a) - Number(b)).map((pr) => summarize(root, pr, entries));
  if (results.length === 0) {
    console.log("No results yet: `merge-when-green` records each merge, `results add` a subagent's round or a mistake.");
    return 0;
  }
  printTable([
    ["pr", "built by", "builds", "reviews", "failed", "hours", "cost", "mistakes"],
    ...results.map((r) => [`#${r.pr}`, r.setup, String(r.builds), String(r.reviews), String(r.failed), r.merged ? (r.hours?.toFixed(1) ?? "not known") : "no merge", costCell(r.costs), String(r.mistakes.length)]),
  ]);
  const merged = results.filter((r) => r.merged);
  if (merged.length > 0) {
    console.log("\nAverage per merged pull request:");
    const setups = [...new Set(merged.map((r) => r.setup))].sort();
    printTable([["built by", "prs", "builds", "reviews", "failed", "hours", "cost", "mistakes"], ...setups.map((s) => setupRow(s, merged.filter((r) => r.setup === s)))]);
  }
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
