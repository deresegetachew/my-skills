// A PASS of an earlier head counts for a new one when nothing but merges came since and the pull request's own change is
// provably the same: after a pull request below it was squashed, or main was taken in. Any doubt: a new review.

import { type GateName, GATES, hasRole, look, readVerdict } from "./gate.ts";
import { commitOf, refreshRef, runGit } from "./git.ts";
import { listJobs } from "./store.ts";
import type { JobRecord } from "./types.ts";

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

/**
 * What a head changes since `from`, by file: its lines with their context and modes, without line numbers. In code the
 * context counts too; in a document only the lines themselves. A SKILL.md is read by agents, so it is no document here.
 */
function ownChange(root: string, from: string, head: string): Map<string, string> | null {
  const plain = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];
  const names = gitBytes(root, ["diff", "--name-only", "-z", ...plain, from, head]);
  if (names === null) return null;
  const change = new Map<string, string>();
  for (const bytes of names.split("\0").filter(Boolean)) {
    const file = Buffer.from(bytes, "latin1").toString("utf8");
    const document = /\.mdx?$/i.test(file) && !/(^|\/)SKILL\.md$/i.test(file);
    const diff = gitBytes(root, ["diff", ...plain, "--binary", document ? "-U0" : "-U3", from, head, "--", `:(literal)${file}`]);
    if (!diff) return null; // a name git does not find again, or no answer
    const lines = diff.split("\n").filter((l) => !l.startsWith("index ")).map((l) => l.replace(/^@@ -\S+ \+\S+ @@(.*)$/s, document ? "@@" : "@@$1"));
    change.set(file, lines.join("\n"));
  }
  return change;
}

/** The first file whose change is not the same, or null. */
function differing(a: Map<string, string>, b: Map<string, string>): string | null {
  return [...new Set([...a.keys(), ...b.keys()])].sort().find((file) => a.get(file) !== b.get(file)) ?? null;
}

/** The job whose PASS of an earlier head counts for this one, with why; or why there is none, "" when there is nothing to say. */
export function earlierPass(gate: GateName, root: string, head: string, base: string): { job: JobRecord; note: string } | { why: string } {
  if (!commitOf(root, head)) refreshRef(root, head);
  const below = headsBelowMerges(root, head);
  const { what } = GATES[gate];
  for (const job of listJobs(root).filter((j) => hasRole(j.role, gate) && j.head && below.includes(j.head))) {
    const old = job.head ?? "";
    const seen = look(root, job, GATES[gate]);
    if (seen.state !== "done" && seen.state !== "running") continue; // failed, canceled or timed out: it gave no verdict
    const of = `The ${what} ${job.id} of the earlier head ${old.slice(0, 12)}`;
    if (seen.state === "running") return { why: `${of} is still running.` };
    const verdict = readVerdict(seen.report);
    if (!verdict?.pass) return { why: `${of} ${verdict ? "says FAIL" : "gave no verdict"}.` };
    if (seen.head !== old || verdict.sha !== old) return { why: `${of} does not count: it did not judge that commit as it is.` };
    const from = job.size?.from;
    if (!from || runGit(root, ["merge-base", "--is-ancestor", from, old]).exitCode !== 0) return { why: `${of} says PASS, but its record does not say from where its change was counted.` };

    refreshRef(root, base);
    const start = base && runGit(root, ["merge-base", `refs/remotes/origin/${base}`, head]).stdout;
    const [before, now] = [ownChange(root, from, old), start ? ownChange(root, start, head) : null];
    if (!before || !now || now.size === 0) return { why: `${of} says PASS, but git could not compare its change with this one.` };
    const file = differing(before, now);
    if (file !== null) return { why: `${of} says PASS, but the pull request's own change is not the same in ${file}.` };
    return { job, note: `${head} has only merges since, and the pull request's own change is the same in each of its ${now.size} files.` };
  }
  return { why: "" };
}
