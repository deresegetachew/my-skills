// A PASS of an earlier head counts for a new one when only merges came since, the pull request's own change is provably the
// same, and what the merges brought in does not meet it: after a pull request below it was squashed, or main was taken in.
// Any doubt: a new review.

import { dirname } from "node:path";
import { type GateName, GATES, hasRole, look, readVerdict } from "./gate.ts";
import { commitOf, refreshRef, runGit } from "./git.ts";
import { listJobs } from "./store.ts";
import { CrewCliError, type JobRecord } from "./types.ts";
import { shellQuote } from "./worker.ts";

const MOST_MERGES = 50;

/** The heads the branch had before the merges on top of it, the newest first. The last one is no merge. */
function headsBelowMerges(root: string, head: string): string[] {
  const below: string[] = [];
  for (let at = head; below.length < MOST_MERGES; ) {
    const [, first, ...others] = runGit(root, ["rev-list", "--parents", "-n", "1", at]).stdout.split(" ");
    if (!first || others.length === 0) break;
    below.push(first);
    at = first;
  }
  return below;
}

function gitBytes(root: string, args: string[]): string | null {
  const p = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "ignore" });
  return p.exitCode === 0 ? p.stdout.toString("latin1") : null; // one character for each byte, so that no two bytes look alike
}

const PLAIN = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--ignore-submodules=none"];

function changedFiles(root: string, from: string, head: string): string[] | null {
  const names = gitBytes(root, ["diff", "--name-only", "-z", ...PLAIN, from, head]);
  return names === null ? null : names.split("\0").filter(Boolean).map((bytes) => Buffer.from(bytes, "latin1").toString("utf8"));
}

/** What a head changes since `from`, by file: its lines with their context and its modes, without line numbers. */
function ownChange(root: string, from: string, head: string): Map<string, string> | null {
  const files = changedFiles(root, from, head);
  if (files === null) return null;
  const change = new Map<string, string>();
  for (const file of files) {
    const diff = gitBytes(root, ["diff", ...PLAIN, "--binary", "-U3", from, head, "--", `:(literal)${file}`]);
    if (!diff) return null; // a name git does not find again, or no answer
    const lines = diff.split("\n").filter((l) => !l.startsWith("index ")).map((l) => l.replace(/^@@ -\S+ \+\S+ @@/, "@@"));
    change.set(file, lines.join("\n"));
  }
  return change;
}

/** The first file whose change is not the same, or null. */
function differing(a: Map<string, string>, b: Map<string, string>): string | null {
  return [...new Set([...a.keys(), ...b.keys()])].sort().find((file) => a.get(file) !== b.get(file)) ?? null;
}

/** Whether a file that the merges brought in meets the pull request's own files. */
export type Meets = (brought: string, own: string[]) => boolean;

/** For a code review: the same file, or one in the same folder. */
export const besideOwn: Meets = (brought, own) => own.some((file) => dirname(file) === dirname(brought));

/** The newest PASS of a head below the merges, with why it does not count: a FAIL of that head or of one nearer wins, whenever it was given. */
function reviewedHead(gate: GateName, root: string, below: string[]): { job: JobRecord; of: string } | { why: string } {
  let found: { job: JobRecord; of: string } | undefined;
  const judged = new Set<string>();
  const place = (job: JobRecord): number => below.indexOf(job.head ?? ""); // 0 is the nearest
  for (const job of listJobs(root).filter((j) => hasRole(j.role, gate) && place(j) >= 0)) {
    const old = job.head ?? "";
    if (judged.has(old) || (found && place(job) > place(found.job))) continue;
    let seen: ReturnType<typeof look>;
    try {
      seen = look(root, job, GATES[gate]);
    } catch (err) {
      if (!(err instanceof CrewCliError)) throw err;
      return { why: err.message.replace(/ Nothing was merged\.$/, "") }; // its machine is down: there may still be a waiver
    }
    if (seen.state !== "done" && seen.state !== "running") continue; // failed, canceled or timed out: it gave no verdict
    const of = `The ${GATES[gate].what} ${job.id} of the earlier head ${old.slice(0, 12)}`;
    if (seen.state === "running") return { why: `${of} is still running.` };
    const verdict = readVerdict(seen.report);
    if (!verdict?.pass) return { why: `${of} ${verdict ? "says FAIL" : "gave no verdict"}.` };
    if (seen.head !== old || verdict.sha !== old) return { why: `${of} does not count: it did not judge that commit as it is.` };
    judged.add(old);
    found = { job, of };
  }
  return found ?? { why: "" };
}

/**
 * The job whose PASS of an earlier head counts for this one, with why; or why there is none, "" when there is nothing to
 * say. `base`: the commit of the base branch that GitHub names for the pull request.
 */
export function earlierPass(gate: GateName, root: string, head: string, base: string, meets: Meets): { job: JobRecord; note: string } | { why: string } {
  for (const commit of [head, base]) if (commit && !commitOf(root, commit)) refreshRef(root, commit);
  const reviewed = reviewedHead(gate, root, headsBelowMerges(root, head));
  if ("why" in reviewed) return reviewed;
  const { job, of } = reviewed;
  const old = job.head ?? "";
  const from = job.size?.from;
  if (!from || runGit(root, ["merge-base", "--is-ancestor", from, old]).exitCode !== 0) return { why: `${of} says PASS, but its record does not say from where its change was counted.` };

  const start = base && runGit(root, ["merge-base", base, head]).stdout;
  const [before, now] = [ownChange(root, from, old), start ? ownChange(root, start, head) : null];
  if (!before || !now || now.size === 0) return { why: `${of} says PASS, but git could not compare its change with this one.` };
  const file = differing(before, now);
  if (file !== null) return { why: `${of} says PASS, but the pull request's own change is not the same in ${file}.` };
  const brought = changedFiles(root, old, head)?.filter((f) => meets(f, [...now.keys()])).sort();
  if (!brought) return { why: `${of} says PASS, but git could not list what the merges brought in.` };
  if (brought.length > 0) {
    const paths = brought.map((f) => (/^[\w./@+-]+$/.test(f) ? f : shellQuote(f))).join(" ");
    return { why: `${of} says PASS and the pull request's own change is still the same, but ${brought.length} file${brought.length === 1 ? "" : "s"} it meets changed since: ${brought.join(", ")}. A recheck of where they meet is enough. For its brief: reviewed ${old}, now ${head}, \`git diff ${old} ${head} -- ${paths}\`.` };
  }
  return { job, note: `${head} has only merges since, the pull request's own change is the same in each of its ${now.size} files, and nothing that came in meets it.` };
}
