// Two failed reviews stop the patching: after the second version of a branch that failed a code review or design check,
// a builder starts there only with a recorded change of approach. Two checks that fail the same head are one round.
// The verdicts are read as the merge gates read them (gate.ts).

import { RUNNER_CMD } from "./cli.ts";
import { isBuilder } from "./design_first.ts";
import { GATES, type GateName, assertRecordsReadable, hasRole, look, readVerdict } from "./gate.ts";
import { branchCommits, isReadOnlyRole, namedBranch, refreshRemote } from "./git.ts";
import { listJobs } from "./store.ts";
import { CrewCliError, type JobRecord } from "./types.ts";

const LIMIT = 2;
const GATE_NAMES = Object.keys(GATES) as GateName[];

export interface RoundsRequest {
  repoRoot: string;
  /** The role's name and the agent it runs. */
  roles: string[];
  branch: string | undefined;
  /** From --new-approach: what changed. */
  newApproach: string | undefined;
}

function gateOf(job: JobRecord): GateName | undefined {
  return GATE_NAMES.find((gate) => hasRole(job.role, gate));
}

/** The verdict a finished review gave, or null. A report from another machine is asked for once: `result` keeps it. */
function verdictOf(repoRoot: string, job: JobRecord, gate: GateName): ReturnType<typeof readVerdict> {
  if (job.status !== "done" && job.status !== "running") return null; // failed or canceled: it gave none
  if (job.status === "done" && job.resultText) return readVerdict(job.resultText);
  const { state, report } = look(repoRoot, job, GATES[gate]);
  return state === "done" ? readVerdict(report) : null;
}

/** The jobs that are of this branch: started with its name or, for one that only reads, with a commit that is on it. */
export function jobsOnBranch(repoRoot: string, branch: string, jobs: JobRecord[]): JobRecord[] {
  let commits: Set<string> | undefined;
  return jobs.filter((job) => {
    if (job.branch === branch) return true;
    if (!isReadOnlyRole(job.role)) return false;
    const named = job.branch === null ? null : namedBranch(repoRoot, job.branch);
    if (named !== null) return named === branch;
    if (!job.head) return false;
    if (!commits) {
      refreshRemote(repoRoot); // the commit may have been pushed by another machine
      commits = branchCommits(repoRoot, branch);
    }
    return commits.has(job.head);
  });
}

/** The heads of the branch that failed, oldest first, each with the jobs that said so. */
function failedHeads(repoRoot: string, branch: string, since: string): Map<string, string[]> {
  try {
    for (const gate of GATE_NAMES) assertRecordsReadable(repoRoot, gate);
    const reviews = listJobs(repoRoot).filter((j) => gateOf(j) && j.start > since).reverse();
    const failed = new Map<string, string[]>();
    for (const job of jobsOnBranch(repoRoot, branch, reviews)) {
      const verdict = verdictOf(repoRoot, job, gateOf(job) ?? "review");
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

/** The flag's reason on one line, or undefined without the flag. */
function givenApproach(o: RoundsRequest): string | undefined {
  if (o.newApproach === undefined) return undefined;
  const reason = o.newApproach.trim().replace(/\s+/g, " ");
  if (!reason) {
    throw new CrewCliError("NEW_APPROACH_REASON", "--new-approach needs a reason.", 'Say what changed: --new-approach "<new owner for the whole piece, a different design, or a split>".');
  }
  if (!isBuilder(o.roles) || o.branch === undefined) {
    throw new CrewCliError("NEW_APPROACH_NOT_USED", "--new-approach is only for a builder job on a named branch.", "Leave the flag out, or start a builder role with --branch <name>.");
  }
  return reason;
}

/**
 * Refuses a builder on a branch with two failed versions since its last new approach. Returns the approach given now, and
 * the one that `holds`: a builder on another machine is told it too, because that machine knows only its own jobs.
 */
export function assertRoundsLeft(o: RoundsRequest): { given?: string; holds?: string } {
  const given = givenApproach(o);
  const { branch } = o;
  if (given !== undefined) return { given, holds: given };
  if (branch === undefined || !isBuilder(o.roles)) return {};

  const last = listJobs(o.repoRoot).find((j) => j.branch === branch && j.newApproach);
  const failed = [...failedHeads(o.repoRoot, branch, last?.start ?? "")];
  if (failed.length < LIMIT) return { holds: last?.newApproach };
  const since = last ? ` since the last new approach ("${last.newApproach}")` : "";
  throw new CrewCliError(
    "TWO_FAILED_REVIEWS",
    `Branch ${branch} has ${failed.length} failed versions${since}: ${failed.map(([head, jobs]) => `${head.slice(0, 12)} (${jobs.join(", ")})`).join(", ")}. Another patch on top is refused.`,
    `Read why (${failed.slice(-LIMIT).flatMap(([, jobs]) => jobs).map((id) => `\`${RUNNER_CMD} result ${id}\``).join(", ")}), then change the approach: one new owner for the whole piece, a different design, or a split into smaller tasks. Start the job again with --new-approach "<what changed>".`,
  );
}
