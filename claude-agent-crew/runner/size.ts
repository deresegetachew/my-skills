// A review takes a small pull request: a code review or design check of a branch whose own change is over the limit is
// refused, and a builder's result over it warns. Counted on the machine the jobs are started from.

import { isBuilder } from "./design_first.ts";
import { branchName, commitOf, isBranchHere, isReview, refreshRef, runGit } from "./git.ts";
import { describeSize } from "./limits.ts";
import { globMatches } from "./skills.ts";
import { CrewCliError, type CrewLimits, type JobRecord, type JobSize } from "./types.ts";

interface Asked {
  repoRoot: string;
  /** The branch or commit, as it was given. */
  given: string;
  /** The job is on another machine, so origin has its version, not this copy. */
  remote: boolean;
  /** From --base. */
  base?: string;
  /** Origin has just failed to answer: do not wait for it again. */
  offline?: boolean;
  limits: CrewLimits;
}

interface Change {
  lines: number;
  base: string;
  /** The commit it is counted from. */
  from: string;
  files: Array<{ path: string; lines: number }>;
}

/** A folder pattern ("docs/") without another "/" is that folder at any depth. */
function matches(pattern: string, path: string): boolean {
  if (!pattern.endsWith("/")) return globMatches(pattern, path);
  return globMatches(`${pattern.slice(0, -1).includes("/") ? "" : "**/"}${pattern}**`, path);
}

/** As in .gitignore: the last pattern that matches decides, and a "!" in front of it means that the file counts. */
function isLeftOut(patterns: string[], path: string): boolean {
  const last = patterns.findLast((p) => matches(p.replace(/^!/, ""), path));
  return last !== undefined && !last.startsWith("!");
}

const refsOf = (branch: string): string[] => [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`];

/** The commit to measure; "" when it is not known here. */
function headOfGiven(o: Asked): string {
  const here = o.remote ? "" : commitOf(o.repoRoot, o.given);
  if (here) return here;
  const name = branchName(o.given);
  if (!o.offline) refreshRef(o.repoRoot, name);
  return commitOf(o.repoRoot, `refs/remotes/origin/${name}`) || commitOf(o.repoRoot, o.given);
}

/** The branch the change is counted from: the one `--base` names, else the default branch. Origin's copy goes first. */
function baseRef(o: Asked): string | undefined {
  const main = branchName(runGit(o.repoRoot, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]).stdout);
  const names = o.base === undefined ? [main, "main", "master"].filter(Boolean) : [branchName(o.base)];
  const name = names.find((n) => isBranchHere(o.repoRoot, n)) ?? names[0] ?? "";
  if (!o.offline) refreshRef(o.repoRoot, name);
  const ref = refsOf(name).find((r) => commitOf(o.repoRoot, r) !== "");
  if (ref || o.base === undefined) return ref;
  throw new CrewCliError("BASE_UNKNOWN", `--base "${o.base}" is no branch here or on origin.`, "Give the name of the open branch this one stands on, as `git branch -a` lists it.");
}

/** Added and removed lines since the merge base, without the files `sizeIgnore` names; a string says why it is not known. */
function ownChange(o: Asked): Change | string {
  const head = headOfGiven(o);
  if (!head) return `${o.given} is not here${o.remote ? " or on origin" : ""}`;
  const ref = baseRef(o);
  if (!ref) return "there is no main branch to count from";
  if (o.base !== undefined && runGit(o.repoRoot, ["merge-base", "--is-ancestor", head, ref]).exitCode === 0) {
    throw new CrewCliError("BASE_HOLDS_BRANCH", `--base "${o.base}" already holds all of ${o.given}, so nothing is left to count.`, "Name the branch it stands on, or leave --base out.");
  }
  const from = runGit(o.repoRoot, ["merge-base", ref, head]).stdout;
  if (!from) return `it has no commit in common with ${ref}`;
  const diff = runGit(o.repoRoot, ["diff", "--numstat", "-z", "-M", from, head]);
  if (diff.exitCode !== 0) return `git could not compare it with ${ref}: ${diff.stderr}`;
  const files: Change["files"] = [];
  const parts = diff.stdout.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const m = /^(\d+|-)\t(\d+|-)\t([^]*)$/.exec(parts[i] ?? "");
    if (!m) continue;
    const path = m[3] || (parts[(i += 2)] ?? ""); // a moved file: its old and its new name follow
    const lines = (Number(m[1]) || 0) + (Number(m[2]) || 0); // "-" is a binary file
    if (!isLeftOut(o.limits.sizeIgnore, path)) files.push({ path, lines });
  }
  files.sort((a, b) => b.lines - a.lines);
  return { lines: files.reduce((sum, f) => sum + f.lines, 0), base: ref.replace(/^refs\/(heads|remotes)\//, ""), from, files };
}

function tooBig(o: Asked, change: Change): CrewCliError {
  const largest = change.files.slice(0, 5).map((f) => `${f.path} ${f.lines}`).join(", ");
  return new CrewCliError(
    "PR_TOO_BIG",
    `${o.given} changes ${change.lines} lines since ${change.base}, and the limit is ${o.limits.maxChangedLines} (what "sizeIgnore" names is not counted). The largest files: ${largest}.`,
    `Split it, or pass --owner-ok "<the owner's words>". If it stands on another open branch, count from there with --base <branch>.`,
  );
}

type ReviewAsked = Omit<Asked, "given"> & { roles: string[]; given?: string; ownerOk?: string };

/** The size of what a new review or design check is of, refused when it is over the limit without the owner's words. */
export function reviewSize(o: ReviewAsked): { size?: JobSize; line?: string } {
  // The check of a brief judges no branch, also when a reviewer agent does it.
  if (!isReview(o.roles) || /^brief-check(-|$)/.test(o.roles[0] ?? "")) {
    if (o.ownerOk !== undefined) throw new CrewCliError("OWNER_OK_NOT_USED", "--owner-ok is only for a review or design-check job.", "Leave the flag out.");
    if (o.base !== undefined && !isBuilder(o.roles)) throw new CrewCliError("BASE_NOT_USED", "--base is only for a builder, review or design-check job.", "Leave the flag out.");
    return {};
  }
  const ownerOk = o.ownerOk?.trim().replace(/\s+/g, " ");
  if (ownerOk === "") throw new CrewCliError("OWNER_OK_WORDS", "--owner-ok needs the owner's words.", 'Quote what the owner said: --owner-ok "<their words>".');
  // Without a branch the job starts from the checkout of the machine it runs on, and the other machine's is not known here.
  if (o.given === undefined && o.remote) return { line: "Size: not measured, this review names no branch. To have it measured, start it with --branch <branch or commit>." };
  const given = o.given ?? "HEAD";
  const asked = { ...o, given };
  const change = ownChange(asked);
  const limit = o.limits.maxChangedLines;
  if (typeof change === "string") {
    if (!o.remote && !commitOf(o.repoRoot, given)) return {}; // the start itself refuses a branch that is not there
    if (ownerOk === undefined) throw new CrewCliError("SIZE_UNKNOWN", `The size of ${given} cannot be counted: ${change}. Nothing was started.`, 'Push the branch or fetch it here, or pass --owner-ok "<the owner\'s words>".');
    return withLine({ lines: null, limit, base: null, ownerOk });
  }
  const over = change.lines > limit;
  if (over && ownerOk === undefined) {
    const err = tooBig(asked, change);
    throw new CrewCliError(err.code, `${err.message} Nothing was started.`, err.fix);
  }
  const { size, line } = withLine({ lines: change.lines, limit, base: change.base, from: change.from, ...(over ? { ownerOk } : {}) });
  if (ownerOk !== undefined && !over) return { size, line: `${line}; --owner-ok was not needed` };
  return o.given === undefined ? { size } : { size, line }; // no branch named, such as the check of a brief: nothing to say
}

const withLine = (size: JobSize): { size: JobSize; line: string } => ({ size, line: `Size: ${describeSize(size)}` });

/** Said with a builder's result, so that a change that is too big is seen before its review; undefined when it is fine. */
export function sizeWarning(repoRoot: string, job: JobRecord, readLimits: () => CrewLimits): string | undefined {
  if (!isBuilder([job.role, job.agent ?? job.role]) || job.branch === null) return undefined;
  try {
    const asked = { repoRoot, given: job.branch, remote: job.remotePath !== null, base: job.base, limits: readLimits() };
    const change = ownChange(asked);
    if (typeof change === "string") return `Warning: the size of ${job.branch} is not known: ${change}.`;
    if (change.lines <= asked.limits.maxChangedLines) return undefined;
    const { code, message, fix } = tooBig(asked, change);
    return `Warning: ${code}: ${message} ${fix}`;
  } catch (err) {
    if (!(err instanceof CrewCliError)) throw err;
    return err.code === "BASE_HOLDS_BRANCH" ? undefined : `Warning: the size of ${job.branch} is not known: ${err.message}`;
  }
}
