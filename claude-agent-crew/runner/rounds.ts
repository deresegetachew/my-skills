// Two failed reviews stop the patching: after the second version of a branch that failed a code review or design check,
// a builder starts there only with a recorded change of approach. Two checks that fail the same head are one round.
// Which branch a review is of is written in its record when it starts (`reviewOf`), never worked out from history.

import { RUNNER_CMD } from "./cli.ts";
import { isBuilder } from "./design_first.ts";
import { GATES, type GateName, assertRecordsReadable, hasRole, look, readVerdict } from "./gate.ts";
import { branchName, branchesAt, missingBranch } from "./git.ts";
import { readMerges } from "./results.ts";
import { listJobs } from "./store.ts";
import { CrewCliError, type JobRecord } from "./types.ts";

const LIMIT = 2;
const GATE_NAMES = Object.keys(GATES) as GateName[];

export function gateOf(role: string): GateName | undefined {
  return GATE_NAMES.find((gate) => hasRole(role, gate));
}

/** How many letters must be added, removed or replaced to turn one name into the other. */
function difference(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next.push(Math.min((row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1, (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

/** The branch `--of` names, refused when there is none of that name: a slip would leave its FAILs uncounted. */
function toldBranch(repoRoot: string, of: string): string {
  const name = branchName(of);
  const missing = missingBranch(repoRoot, name);
  if (!missing) return name;
  const alike = missing.others.filter((b) => (name && (b.includes(name) || name.includes(b))) || difference(name, b) <= Math.max(2, name.length / 4)).slice(0, 5);
  throw new CrewCliError(
    "OF_UNKNOWN",
    `--of "${of}" is no branch here${missing.asked ? " or on origin" : ", and origin did not answer"}. Nothing was started.`,
    alike.length > 0 ? `Did you mean ${alike.join(" or ")}?` : "Give the name of the branch the review is of, as `git branch -a` lists it.",
  );
}

/** The branch a new code review or design check is of, and the line `start` prints about it. */
export function reviewedBranch(o: { repoRoot: string; role: string; given?: string; of?: string; continued?: string }): { branch?: string; line?: string; offline?: boolean } {
  if (!gateOf(o.role)) {
    if (o.of === undefined) return {};
    throw new CrewCliError("OF_NOT_USED", "--of is only for a reviewer or design-check job.", "Leave the flag out.");
  }
  const told = o.of === undefined ? o.continued : toldBranch(o.repoRoot, o.of);
  if (told === undefined && o.given === undefined) return {}; // it names no version, such as the check of a brief
  const found = told === undefined ? branchesAt(o.repoRoot, o.given ?? "") : [told];
  if (found?.length === 1 && found[0]) return { branch: found[0], line: `Review of: ${found[0]}` };
  const why = found === null ? "origin did not answer" : found.length > 1 ? `it is the tip of ${found.join(" and ")}` : `no branch on origin has ${o.given} as its tip`;
  return { offline: found === null, line: `Review of: not known (${why}), so a FAIL will not count for any branch. To count it, start it with --of <branch>.` };
}

/** The verdict of a finished review as recorded here; undefined when its report is on another machine and unseen. */
export function seenVerdict(job: JobRecord): ReturnType<typeof readVerdict> | undefined {
  const report = job.remotePath === null ? (job.resultText ?? "") : job.verdict;
  return report === undefined ? undefined : readVerdict(report);
}

/** The verdict a finished review gave, or null. Another machine is asked only when nobody has seen the report yet. */
function verdictOf(repoRoot: string, job: JobRecord): ReturnType<typeof readVerdict> {
  if (job.status !== "done" && job.status !== "running") return null; // failed, canceled or timed out: it gave none
  if (job.remotePath === null && job.status === "running") return null;
  const seen = seenVerdict(job);
  if (seen !== undefined) return seen;
  const { state, report } = look(repoRoot, job, GATES[gateOf(job.role) ?? "review"]);
  return state === "done" ? readVerdict(report) : null;
}

/** The heads of the branch that failed, oldest first, each with the jobs that said so. */
function failedHeads(repoRoot: string, branch: string, since: string, jobs: JobRecord[]): Map<string, string[]> {
  try {
    for (const gate of GATE_NAMES) assertRecordsReadable(repoRoot, gate);
    const failed = new Map<string, string[]>();
    for (const job of jobs.filter((j) => j.reviewOf === branch && j.start > since).reverse()) {
      const verdict = verdictOf(repoRoot, job);
      if (!verdict || verdict.pass) continue;
      const head = job.head ?? verdict.sha;
      failed.set(head, [...(failed.get(head) ?? []), job.id]);
    }
    return failed;
  } catch (err) {
    if (!(err instanceof CrewCliError)) throw err;
    const why = err.message.replace(/ Nothing was merged\.$/, "");
    throw new CrewCliError("REVIEWS_UNREADABLE", `The failed reviews of ${branch} cannot be counted: ${why} Nothing was started.`, `${err.fix} If it can never be read again, a changed approach needs no count: --new-approach "<what changed>".`);
  }
}

/**
 * Refuses a builder on a branch with two failed versions since its last new approach or merge. Returns the reason given
 * with --new-approach, on one line.
 */
export function assertRoundsLeft(o: { repoRoot: string; roles: string[]; branch?: string; newApproach?: string }): string | undefined {
  const { branch } = o;
  const counts = branch !== undefined && isBuilder(o.roles);
  if (o.newApproach !== undefined) {
    const reason = o.newApproach.trim().replace(/\s+/g, " ");
    if (!reason) throw new CrewCliError("NEW_APPROACH_REASON", "--new-approach needs a reason.", 'Say what changed: --new-approach "<new owner for the whole piece, a different design, or a split>".');
    if (counts) return reason;
    throw new CrewCliError("NEW_APPROACH_NOT_USED", "--new-approach is only for a builder job on a named branch.", "Leave the flag out, or start a builder role with --branch <name>.");
  }
  if (!counts) return undefined;

  const jobs = listJobs(o.repoRoot);
  const last = jobs.find((j) => j.branch === branch && j.newApproach);
  const merged = readMerges(o.repoRoot).findLast((m) => m.branch === branch)?.at ?? "";
  const approach = last && last.start > merged ? last : undefined;
  const failed = [...failedHeads(o.repoRoot, branch, approach?.start ?? merged, jobs)];
  if (failed.length < LIMIT) return undefined;
  const since = approach ? ` since the last new approach ("${approach.newApproach}")` : "";
  throw new CrewCliError(
    "TWO_FAILED_REVIEWS",
    `Branch ${branch} has ${failed.length} failed versions${since}: ${failed.map(([head, ids]) => `${head.slice(0, 12)} (${ids.join(", ")})`).join(", ")}. Another patch on top is refused.`,
    `Read why (${failed.slice(-LIMIT).flatMap(([, ids]) => ids).map((id) => `\`${RUNNER_CMD} result ${id}\``).join(", ")}), then change the approach: one new owner for the whole piece, a different design, or a split into smaller tasks. Start the job again with --new-approach "<what changed>".`,
  );
}
