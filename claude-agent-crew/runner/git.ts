import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { JobRecord } from "./types.ts";
import { CrewCliError } from "./types.ts";
import { hasSubmodule, submoduleBlocker } from "./skills.ts";
import { worktreesDir } from "./store.ts";

export interface GitResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export function runGit(cwd: string, args: string[]): GitResult {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: proc.exitCode ?? 1,
    stdout: proc.stdout.toString().trimEnd(),
    stderr: proc.stderr.toString().trimEnd(),
  };
}

export function getRepoRoot(cwd: string): string {
  const res = runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (res.exitCode !== 0 || !res.stdout.trim()) {
    throw new CrewCliError(
      "NOT_A_GIT_REPO",
      `Not inside a git repository (cwd: ${cwd}).`,
      "Run this command from inside your project's git repository.",
    );
  }
  return resolve(res.stdout.trim());
}

export function ensureCrewExcluded(repoRoot: string): void {
  const res = runGit(repoRoot, ["rev-parse", "--git-path", "info/exclude"]);
  if (res.exitCode !== 0 || !res.stdout.trim()) {
    throw new CrewCliError(
      "GIT_EXCLUDE_FAILED",
      `Could not locate .git/info/exclude: ${res.stderr}`,
      "Ensure this directory is a valid git repository.",
    );
  }
  const rawPath = res.stdout.trim();
  const excludePath = isAbsolute(rawPath) ? rawPath : resolve(repoRoot, rawPath);
  mkdirSync(dirname(excludePath), { recursive: true });
  const existing = existsSync(excludePath) ? readFileSync(excludePath, "utf8") : "";
  const lines = existing.split(/\r?\n/).map((l) => l.trim());
  if (lines.includes(".crew/") || lines.includes(".crew")) return;
  const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
  writeFileSync(excludePath, `${existing}${prefix}.crew/\n`, "utf8");
}

/** What a role is, for the rules below: its own name and the agent it runs. Either may have a suffix, such as `-claude-2`. */
export function rolesOf(job: Pick<JobRecord, "role" | "agent">): string[] {
  return [job.role, job.agent ?? job.role];
}

export function isDesignCheck(roles: string[]): boolean {
  return roles.some((r) => /^design-check(-|$)/.test(r));
}

/** A review of code or of a screen. */
export function isReview(roles: string[]): boolean {
  return isDesignCheck(roles) || roles.some((r) => /(^|-)reviewer(-|$)/.test(r));
}

/** A role that judges or reads: it may not edit, and works on a detached copy of the commit it is given. */
export function isReadOnly(roles: string[]): boolean {
  return isReview(roles) || roles.some((r) => /(^|-)auditor(-|$)|^researcher(-|$)|-check(-|$)/.test(r));
}

export interface WorktreeInfo {
  path: string;
  branch: string | null;
  detached: boolean;
}

export function listWorktrees(repoRoot: string): WorktreeInfo[] {
  const res = runGit(repoRoot, ["worktree", "list", "--porcelain"]);
  if (res.exitCode !== 0) return [];
  const entries: WorktreeInfo[] = [];
  let current: WorktreeInfo | null = null;

  for (const rawLine of res.stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      if (current) {
        entries.push(current);
        current = null;
      }
      continue;
    }
    if (line.startsWith("worktree ")) {
      if (current) entries.push(current);
      current = { path: resolve(line.slice("worktree ".length)), branch: null, detached: false };
    } else if (current && line.startsWith("branch ")) {
      const ref = line.slice("branch ".length);
      current.branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
    } else if (current && line === "detached") {
      current.detached = true;
    }
  }
  if (current) entries.push(current);
  return entries;
}

export function isWorktreeDirty(worktreePath: string): boolean {
  if (!existsSync(worktreePath)) return false;
  const res = runGit(worktreePath, ["status", "--porcelain"]);
  if (res.exitCode !== 0) return true;
  return res.stdout.trim().length > 0;
}

/** What an install, a build or a test run makes again, by name: nothing is lost when it goes with its worktree. */
const REBUILT = new Set(["node_modules", "dist", ".turbo", ".next", ".astro", ".vite", "coverage", "playwright-report", "test-results", "__pycache__", ".pytest_cache", ".ruff_cache"]);

/**
 * The ignored files (.env, notes, ...) that `git worktree remove` would delete and nothing makes again. Installed packages
 * and build output don't count, nor do the project's own `rebuilt` paths; a folder that holds a committed file is source,
 * whatever its name. Null when git cannot tell.
 */
export function ignoredFilesToKeep(worktreePath: string, rebuilt: readonly string[]): string[] | null {
  if (!existsSync(worktreePath)) return [];
  const res = runGit(worktreePath, ["status", "--porcelain", "-z", "--ignored=matching", "--untracked-files=normal"]);
  if (res.exitCode !== 0) return null;
  const sourceless = new Map<string, boolean>();
  const isOutput = (folder: string): boolean => {
    const known = sourceless.get(folder);
    if (known !== undefined) return known;
    const committed = runGit(worktreePath, ["--literal-pathspecs", "ls-files", "-z", "--", folder]);
    const output = committed.exitCode === 0 && committed.stdout === "";
    sourceless.set(folder, output);
    return output;
  };
  return res.stdout
    .split("\0")
    .filter((line) => line.trim() !== "")
    .map((line) => line.slice(3))
    .filter((path) => {
      // The last name is a file's, or empty after a folder's slash.
      const folders = path.split("/").slice(0, -1);
      const named = folders.findIndex((name) => REBUILT.has(name));
      if (named >= 0 && isOutput(folders.slice(0, named + 1).join("/"))) return false;
      return !rebuilt.some((r) => (path === r || path.startsWith(`${r}/`)) && isOutput(r));
    })
    .map((path) => path.replace(/\/$/, ""));
}

/**
 * Safety rule for `clean`: the worktree HEAD must be reachable from some ref (branch, remote-tracking
 * branch or tag), otherwise removing the worktree would delete the only copy of its commits.
 * Returns null when HEAD is preserved, or a reason string when it is not (or cannot be proven).
 */
export function unpreservedHeadReason(repoRoot: string, worktreePath: string): string | null {
  const head = runGit(worktreePath, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (head.exitCode !== 0 || !head.stdout.trim()) {
    return "could not read worktree HEAD; keeping it to be safe";
  }
  const refs = runGit(repoRoot, [
    "for-each-ref",
    "--contains",
    head.stdout.trim(),
    "--format=%(refname)",
    "refs/heads",
    "refs/remotes",
    "refs/tags",
  ]);
  if (refs.exitCode !== 0) {
    return "could not check whether HEAD is contained in another ref; keeping it to be safe";
  }
  if (refs.stdout.trim().length === 0) {
    return "HEAD holds commits that no branch or tag contains; keeping it so they are not lost";
  }
  return null;
}

function pathEntryExists(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

export function canonicalizePath(p: string, depth = 0): string {
  const abs = resolve(p);
  if (depth > 40) return abs;
  const trailing: string[] = [];
  let cur = abs;
  while (!pathEntryExists(cur)) {
    const parent = dirname(cur);
    if (parent === cur) return abs;
    trailing.unshift(basename(cur));
    cur = parent;
  }
  try {
    return trailing.length === 0 ? realpathSync(cur) : join(realpathSync(cur), ...trailing);
  } catch {
    try {
      const st = lstatSync(cur);
      if (st.isSymbolicLink()) {
        const target = resolve(dirname(cur), readlinkSync(cur));
        const next = trailing.length === 0 ? target : join(target, ...trailing);
        return canonicalizePath(next, depth + 1);
      }
    } catch {
      // fall through
    }
    return abs;
  }
}

function isSubpath(base: string, target: string): boolean {
  const rel = relative(base, target);
  return rel.length > 0 && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export function isUnderWorktreesDir(repoRoot: string, wtPath: string): boolean {
  const canonRepo = canonicalizePath(repoRoot);
  const canonBase = canonicalizePath(worktreesDir(repoRoot));
  const canonTarget = canonicalizePath(wtPath);
  if (canonBase !== join(canonRepo, ".crew", "worktrees")) return false;
  if (!isSubpath(canonRepo, canonBase)) return false;
  if (!isSubpath(canonBase, canonTarget)) return false;
  return isSubpath(resolve(worktreesDir(repoRoot)), resolve(wtPath));
}

export function validateBranchName(repoRoot: string, branch: string, readOnly: boolean): void {
  if (!branch.trim() || /^\s*[-+]|[:*?[\s]/.test(branch)) {
    throw new CrewCliError(
      "INVALID_BRANCH",
      `Invalid branch or ref "${branch}".`,
      "Pass one branch name or commit, without spaces or any of : * ? [ and not starting with '-' or '+', or omit --branch.",
    );
  }
  if (!readOnly) {
    const check = runGit(repoRoot, ["check-ref-format", "--branch", branch]);
    if (check.exitCode !== 0) {
      throw new CrewCliError(
        "INVALID_BRANCH",
        `Invalid git branch name "${branch}".`,
        "Pass a valid git branch name (see `git help check-ref-format`) or omit --branch.",
      );
    }
  }
}

function sanitizeBranchSlug(branch: string): string {
  const base = branch.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "branch";
  if (base === branch && branch !== "." && branch !== "..") {
    return base;
  }
  const hash = createHash("sha256").update(branch).digest("hex").slice(0, 8);
  return `${base}-${hash}`;
}

export interface WorktreeAssignment {
  worktree: string;
  branch: string | null;
  reused: boolean;
  /** The branch did not exist here before this call. */
  createdBranch?: boolean;
  /** Said to the person when the branch did not start where it was: moved up to the remote, or a diverged tip saved. */
  notice?: string;
}

function findWorktreeHolder(
  runningJobs: JobRecord[] | undefined,
  wtPath: string,
  branchName: string,
): JobRecord | undefined {
  if (!runningJobs) return undefined;
  const canonTarget = canonicalizePath(wtPath);
  return runningJobs.find(
    (j) =>
      j.remotePath === null &&
      (canonicalizePath(j.worktree) === canonTarget ||
        // read-only jobs record the branch they inspect but use their own detached worktree
        (!isReadOnly(rolesOf(j)) && j.branch !== null && j.branch === branchName)),
  );
}

/** The commit a read-only job gets. One this machine does not know was pushed from elsewhere since, so it is fetched. */
function commitToRead(repoRoot: string, ref: string): string {
  if (commitOf(repoRoot, ref)) return ref;
  refreshRef(repoRoot, branchName(ref));
  return commitOf(repoRoot, ref) || commitOf(repoRoot, `refs/remotes/${CREW_REMOTE}/${branchName(ref)}`) || ref;
}

export function prepareWorktree(
  repoRoot: string,
  opts: {
    jobId: string;
    role: string;
    agent?: string;
    branch?: string;
    continueJob?: JobRecord | null;
    runningJobs?: JobRecord[];
  },
): WorktreeAssignment {
  const readOnly = isReadOnly(rolesOf(opts));
  if (opts.continueJob) {
    const prevReadOnly = isReadOnly(rolesOf(opts.continueJob));
    if (prevReadOnly !== readOnly) {
      throw new CrewCliError(
        "CONTINUE_ROLE_MISMATCH",
        `Cannot continue ${prevReadOnly ? "read-only" : "builder"} job "${opts.continueJob.id}" (role "${opts.continueJob.role}") with ${readOnly ? "read-only" : "builder"} role "${opts.role}".`,
        `Use role "${opts.continueJob.role}" with --continue ${opts.continueJob.id}, or start a fresh job without --continue.`,
      );
    }
    if (opts.branch !== undefined && opts.branch !== opts.continueJob.branch) {
      throw new CrewCliError(
        "CONTINUE_BRANCH_MISMATCH",
        `Cannot pass --branch "${opts.branch}" with --continue ${opts.continueJob.id} (recorded branch: ${opts.continueJob.branch ?? "none"}).`,
        `Omit --branch to continue on "${opts.continueJob.branch ?? "HEAD"}", or start a fresh job without --continue.`,
      );
    }
    const prevWt = opts.continueJob.worktree;
    if (existsSync(prevWt)) {
      if (!isUnderWorktreesDir(repoRoot, prevWt)) {
        throw new CrewCliError(
          "WORKTREE_OUTSIDE_CREW",
          `Refusing to reuse worktree outside .crew/worktrees/: ${prevWt}`,
          "Start a fresh job so the runner creates a worktree under .crew/worktrees/.",
        );
      }
      const canonPrev = canonicalizePath(prevWt);
      const isRegistered = listWorktrees(repoRoot).some((w) => canonicalizePath(w.path) === canonPrev);
      if (isRegistered) {
        if (!readOnly && opts.continueJob.branch) {
          const checkedOut = listWorktrees(repoRoot).find((w) => canonicalizePath(w.path) === canonPrev);
          if (checkedOut && checkedOut.branch !== opts.continueJob.branch) {
            throw new CrewCliError(
              "CONTINUE_BRANCH_CHANGED",
              `Worktree ${prevWt} has ${checkedOut.branch ? `branch "${checkedOut.branch}"` : "a detached HEAD"} checked out, not "${opts.continueJob.branch}" recorded for job "${opts.continueJob.id}".`,
              `Run \`git -C ${prevWt} switch ${opts.continueJob.branch}\` and retry, or start a fresh job without --continue.`,
            );
          }
          const external = listWorktrees(repoRoot).find(
            (w) => w.branch === opts.continueJob?.branch && !isUnderWorktreesDir(repoRoot, w.path),
          );
          if (external) {
            throw new CrewCliError(
              "BRANCH_CHECKED_OUT_ELSEWHERE",
              `Branch "${opts.continueJob.branch}" is already checked out outside .crew/worktrees/ at ${external.path}.`,
              `Switch ${external.path} to another branch or start a fresh job with a different --branch.`,
            );
          }
        }
        const holder = opts.runningJobs?.find(
          (j) => j.remotePath === null && canonicalizePath(j.worktree) === canonPrev,
        );
        if (holder) {
          throw new CrewCliError(
            "WORKTREE_IN_USE",
            `Worktree at ${prevWt} is already in use by running job "${holder.id}".`,
            `Wait for job "${holder.id}" (\`bun claude-agent-crew/runner/crew.ts wait ${holder.id}\`) before continuing.`,
          );
        }
        return { worktree: prevWt, branch: opts.continueJob.branch, reused: true };
      }
    }
  }

  const requestedBranch = opts.branch ?? opts.continueJob?.branch ?? undefined;

  if (readOnly) {
    const targetRef = requestedBranch ?? "HEAD";
    const wtPath = join(worktreesDir(repoRoot), opts.jobId);
    if (!isUnderWorktreesDir(repoRoot, wtPath)) {
      throw new CrewCliError(
        "WORKTREE_OUTSIDE_CREW",
        `Refusing to create worktree outside .crew/worktrees/: ${wtPath}`,
        "Ensure .crew/worktrees/ is a directory inside the repository, not a symlink pointing outside.",
      );
    }
    const addRes = runGit(repoRoot, ["worktree", "add", "--detach", "--", wtPath, commitToRead(repoRoot, targetRef)]);
    if (addRes.exitCode !== 0) {
      throw new CrewCliError(
        "WORKTREE_CREATE_FAILED",
        `Failed to create detached worktree for "${targetRef}": ${addRes.stderr}`,
        `Verify that branch or ref "${targetRef}" exists in git and try again.`,
      );
    }
    return { worktree: wtPath, branch: requestedBranch ?? null, reused: false };
  }

  const branchName = requestedBranch ?? `crew/${opts.jobId}`;
  const matchingWorktrees = listWorktrees(repoRoot).filter((w) => w.branch === branchName);
  const external = matchingWorktrees.find((w) => !isUnderWorktreesDir(repoRoot, w.path));
  if (external) {
    throw new CrewCliError(
      "BRANCH_CHECKED_OUT_ELSEWHERE",
      `Branch "${branchName}" is already checked out outside .crew/worktrees/ at ${external.path}.`,
      `Switch ${external.path} to another branch or pass a different --branch to crew start.`,
    );
  }

  const existing = matchingWorktrees.find((w) => isUnderWorktreesDir(repoRoot, w.path));
  if (existing) {
    const holder = findWorktreeHolder(opts.runningJobs, existing.path, branchName);
    if (holder) {
      throw new CrewCliError(
        "WORKTREE_IN_USE",
        `Worktree at ${existing.path} (branch "${branchName}") is already in use by running job "${holder.id}".`,
        `Wait for job "${holder.id}" (\`bun claude-agent-crew/runner/crew.ts wait ${holder.id}\`) or pass a different --branch.`,
      );
    }
    if (isWorktreeDirty(existing.path)) {
      throw new CrewCliError(
        "DIRTY_WORKSPACE",
        `Worktree for branch "${branchName}" at ${existing.path} has uncommitted changes.`,
        `Commit or stash changes in ${existing.path}, or pass --continue <job-id> to resume an existing job.`,
      );
    }
    return { worktree: existing.path, branch: branchName, reused: true };
  }

  const wtPath = join(worktreesDir(repoRoot), sanitizeBranchSlug(branchName));
  if (!isUnderWorktreesDir(repoRoot, wtPath)) {
    throw new CrewCliError(
      "WORKTREE_OUTSIDE_CREW",
      `Refusing to create worktree outside .crew/worktrees/: ${wtPath}`,
      "Ensure .crew/worktrees/ is a directory inside the repository, not a symlink pointing outside.",
    );
  }
  const holder = findWorktreeHolder(opts.runningJobs, wtPath, branchName);
  if (holder) {
    throw new CrewCliError(
      "WORKTREE_IN_USE",
      `Worktree for branch "${branchName}" is already in use by running job "${holder.id}".`,
      `Wait for job "${holder.id}" (\`bun claude-agent-crew/runner/crew.ts wait ${holder.id}\`) or pass a different --branch.`,
    );
  }

  const createdBranch = !localBranchExists(repoRoot, branchName);
  const start = chooseBranchStart(repoRoot, branchName);
  const addRes = runGit(repoRoot, start.addArgs(wtPath));
  if (addRes.exitCode !== 0) {
    throw new CrewCliError(
      "WORKTREE_CREATE_FAILED",
      `Failed to create worktree for branch "${branchName}": ${addRes.stderr}`,
      `Check git worktree state with \`git worktree list\` and try again.`,
    );
  }
  return { worktree: wtPath, branch: branchName, reused: false, createdBranch, notice: start.notice };
}

const CREW_REMOTE = "origin";
const FETCH_TIMEOUT_MS = 120_000;

interface BranchStart {
  addArgs: (wtPath: string) => string[];
  notice?: string;
}

function hasRef(repoRoot: string, ref: string): boolean {
  return runGit(repoRoot, ["show-ref", "--verify", "--quiet", ref]).exitCode === 0;
}

export function commitOf(repoRoot: string, ref: string): string {
  return runGit(repoRoot, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).stdout.trim();
}

function isAncestor(repoRoot: string, older: string, newer: string): boolean {
  return runGit(repoRoot, ["merge-base", "--is-ancestor", older, newer]).exitCode === 0;
}

/** Fetches the remote so a job branch starts from what the remote has now, not from a stale checkout (#698). */
function fetchRemote(repoRoot: string, remote: string): void {
  const proc = Bun.spawnSync(["git", "fetch", "--quiet", remote], {
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "pipe",
    timeout: FETCH_TIMEOUT_MS,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (proc.exitCode === 0) return;
  const detail = proc.stderr.toString().trim() || `git fetch exited ${proc.exitCode ?? "on a timeout"}`;
  throw new CrewCliError(
    "FETCH_FAILED",
    `Could not fetch "${remote}" before creating the job branch, so it would start from a stale base: ${detail}`,
    `Check the network and your access to the remote with \`git -C ${repoRoot} fetch ${remote}\`, then start the job again.`,
  );
}

const ASK_TIMEOUT_MS = 10_000;

/**
 * Fetches one branch or commit, best effort: when origin does not answer in time, what is already here counts. Anything
 * else is not handed to git, which reads "a:b" as "write a into the branch b here".
 */
export function refreshRef(repoRoot: string, ref: string): void {
  const isCommit = /^[0-9a-f]{40}$/.test(ref);
  if (!isCommit && runGit(repoRoot, ["check-ref-format", `refs/heads/${ref}`]).exitCode !== 0) return;
  Bun.spawnSync(["git", "fetch", "--quiet", "--", CREW_REMOTE, isCommit ? ref : `refs/heads/${ref}`], {
    cwd: repoRoot,
    stdout: "ignore",
    stderr: "ignore",
    timeout: ASK_TIMEOUT_MS,
    killSignal: "SIGKILL",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
}

/** A branch as a person names it: without refs/heads/ or origin/ in front. */
export function branchName(given: string): string {
  return given.trim().replace(/^refs\/heads\/|^(refs\/remotes\/)?origin\//, "");
}

/** The branches on origin now, or null when it did not answer. Asked, because refs fetched earlier may be out of date. */
function originBranches(repoRoot: string): Array<{ name: string; tip: string }> | null {
  const heads = Bun.spawnSync(["git", "ls-remote", "--heads", CREW_REMOTE], {
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "ignore",
    timeout: ASK_TIMEOUT_MS,
    killSignal: "SIGKILL",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (heads.exitCode !== 0) return null;
  return heads.stdout.toString().split("\n").filter(Boolean).map((line) => {
    const [tip = "", ref = ""] = line.split("\t");
    return { name: ref.replace("refs/heads/", ""), tip };
  });
}

export function isBranchHere(repoRoot: string, name: string): boolean {
  return name !== "HEAD" && (hasRef(repoRoot, `refs/heads/${name}`) || hasRef(repoRoot, `refs/remotes/${CREW_REMOTE}/${name}`));
}

/**
 * The branches a job's `--branch` stands for: itself when it names one, else those whose tip on origin is that commit
 * now. Null when origin had to be asked and did not answer.
 */
export function branchesAt(repoRoot: string, given: string): string[] | null {
  const name = branchName(given);
  if (isBranchHere(repoRoot, name)) return [name];
  const sha = commitOf(repoRoot, given) || given;
  return originBranches(repoRoot)?.filter((b) => b.tip === sha || b.name === name).map((b) => b.name) ?? null;
}

/** Null when the branch exists, here or on origin; else the names of those that do, and whether origin answered. */
export function missingBranch(repoRoot: string, name: string): { others: string[]; asked: boolean } | null {
  if (isBranchHere(repoRoot, name)) return null;
  const origin = originBranches(repoRoot);
  if (origin?.some((b) => b.name === name)) return null;
  const here = runGit(repoRoot, ["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"]).stdout.split("\n").filter(Boolean);
  return { others: [...new Set([...here, ...(origin ?? []).map((b) => b.name)])], asked: origin !== null };
}

/** The commit a worktree has checked out; "" when git cannot say. */
export function headOf(worktree: string): string {
  return commitOf(worktree, "HEAD");
}

/** Why a read-only job did not judge `head` as it is, or null: its checkout moved, or tracked files were changed. */
export function headProblem(worktree: string, head: string): string | null {
  const now = headOf(worktree);
  if (now !== head) return `the checkout moved to ${now || "an unreadable commit"}`;
  const changed = runGit(worktree, ["status", "--porcelain", "--untracked-files=no"]);
  if (changed.exitCode !== 0) return "git status failed";
  return changed.stdout === "" ? null : `tracked files were changed: ${changed.stdout.split("\n").map((l) => l.slice(3)).slice(0, 5).join(", ")}`;
}

/** The remote's default branch: refs/remotes/<remote>/HEAD, else what the remote says its HEAD is, else main. */
export function remoteDefaultBranch(repoRoot: string, remote: string): string {
  const prefix = `refs/remotes/${remote}/`;
  const sym = runGit(repoRoot, ["symbolic-ref", "--quiet", `${prefix}HEAD`]).stdout.trim();
  if (sym.startsWith(prefix) && sym.length > prefix.length) return sym.slice(prefix.length);
  const ls = runGit(repoRoot, ["ls-remote", "--symref", remote, "HEAD"]);
  const m = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(ls.stdout);
  if (ls.exitCode === 0 && m?.[1]) return m[1];
  return "main";
}

/**
 * Where a builder job's branch starts. With no origin remote (a local-only repo) it is HEAD, as before.
 * Otherwise the remote is fetched first, and a refusal is better than a stale base:
 * - a new branch starts at refs/remotes/origin/<default>, the full ref, so a local branch that happens
 *   to be named "origin/main" cannot be picked up;
 * - a branch only on the remote (a job on an open PR) is checked out at the remote head;
 * - a local branch behind the remote is moved up to it; one ahead keeps its unpushed commits;
 *   one that diverged is saved under crew-backup/ and the job starts from the remote head.
 */
function chooseBranchStart(repoRoot: string, branchName: string): BranchStart {
  const localRef = `refs/heads/${branchName}`;
  const localExists = hasRef(repoRoot, localRef);
  const checkoutLocal: BranchStart = { addArgs: (wt) => ["worktree", "add", "--", wt, branchName] };
  const remote = CREW_REMOTE;
  if (runGit(repoRoot, ["remote", "get-url", remote]).exitCode !== 0) {
    return localExists
      ? checkoutLocal
      : { addArgs: (wt) => ["worktree", "add", "-b", branchName, "--", wt, "HEAD"] };
  }

  fetchRemote(repoRoot, remote);
  const remoteRef = `refs/remotes/${remote}/${branchName}`;
  const remoteExists = hasRef(repoRoot, remoteRef);

  if (!localExists && remoteExists) {
    return { addArgs: (wt) => ["worktree", "add", "--track", "-b", branchName, "--", wt, remoteRef] };
  }

  if (!localExists) {
    const defaultBranch = remoteDefaultBranch(repoRoot, remote);
    const baseRef = `refs/remotes/${remote}/${defaultBranch}`;
    if (!hasRef(repoRoot, baseRef)) {
      throw new CrewCliError(
        "BASE_BRANCH_MISSING",
        `The remote "${remote}" has no branch "${defaultBranch}" to start the job branch from.`,
        `Push the default branch with \`git -C ${repoRoot} push -u ${remote} ${defaultBranch}\`, or set the remote's default with \`git -C ${repoRoot} remote set-head ${remote} --auto\`, then start the job again.`,
      );
    }
    return { addArgs: (wt) => ["worktree", "add", "--no-track", "-b", branchName, "--", wt, baseRef] };
  }

  if (!remoteExists) return checkoutLocal;
  const localSha = commitOf(repoRoot, localRef);
  const remoteSha = commitOf(repoRoot, remoteRef);
  if (!localSha || !remoteSha || localSha === remoteSha) return checkoutLocal;
  if (isAncestor(repoRoot, remoteSha, localSha)) return checkoutLocal; // ahead: unpushed work stays as it is

  let notice: string;
  if (isAncestor(repoRoot, localSha, remoteSha)) {
    notice = `Branch "${branchName}" was behind ${remote}; moved it up to ${remoteSha.slice(0, 12)}.`;
  } else {
    const backup = `crew-backup/${branchName}/${localSha.slice(0, 12)}`;
    const save = runGit(repoRoot, ["branch", "--", backup, localSha]);
    if (save.exitCode !== 0 && commitOf(repoRoot, `refs/heads/${backup}`) !== localSha) {
      throw new CrewCliError(
        "BRANCH_DIVERGED",
        `Local branch "${branchName}" diverged from ${remote}/${branchName} and its tip could not be saved: ${save.stderr}`,
        `Reconcile it by hand (\`git -C ${repoRoot} log ${branchName}...${remoteRef}\`), then start the job again.`,
      );
    }
    notice = `Branch "${branchName}" had diverged from ${remote}; the job starts from ${remote}/${branchName} (${remoteSha.slice(0, 12)}) and the old local tip is kept as "${backup}".`;
  }
  const moved = runGit(repoRoot, ["update-ref", "-m", "crew: start from the remote head", localRef, remoteSha, localSha]);
  if (moved.exitCode !== 0) {
    throw new CrewCliError(
      "BRANCH_UPDATE_FAILED",
      `Could not move branch "${branchName}" to ${remote}/${branchName}: ${moved.stderr}`,
      `Run \`git -C ${repoRoot} branch -f ${branchName} ${remoteRef}\`, then start the job again.`,
    );
  }
  return { addArgs: checkoutLocal.addArgs, notice };
}

function resolveBaseBranch(repoRoot: string): string | null {
  for (const candidate of ["origin/main", "origin/master", "main", "master"]) {
    const res = runGit(repoRoot, ["rev-parse", "--verify", "--quiet", candidate]);
    if (res.exitCode === 0) return candidate;
  }
  return null;
}

function localBranchExists(repoRoot: string, branch: string): boolean {
  return runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).exitCode === 0;
}

function isBranchMerged(repoRoot: string, branch: string): boolean {
  const base = resolveBaseBranch(repoRoot);
  if (!base || base === branch) return false;
  if (!localBranchExists(repoRoot, branch)) return false;
  const res = runGit(repoRoot, ["merge-base", "--is-ancestor", branch, base]);
  return res.exitCode === 0;
}

function isBranchDeletedOnOrigin(repoRoot: string, branch: string): boolean {
  const originUrl = runGit(repoRoot, ["remote", "get-url", "origin"]);
  if (originUrl.exitCode !== 0) return false;
  const hadRemoteTracking =
    runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${branch}`]).exitCode === 0 ||
    runGit(repoRoot, ["config", "--get", `branch.${branch}.remote`]).stdout.trim() === "origin";
  if (!hadRemoteTracking) return false;
  const remoteHeads = runGit(repoRoot, ["ls-remote", "--heads", "origin", branch]);
  if (remoteHeads.exitCode !== 0) return false;
  return remoteHeads.stdout.trim().length === 0;
}

function isBranchPresentOnOrigin(repoRoot: string, branch: string): boolean {
  const originUrl = runGit(repoRoot, ["remote", "get-url", "origin"]);
  if (originUrl.exitCode !== 0) return false;
  const remoteHeads = runGit(repoRoot, ["ls-remote", "--heads", "origin", branch]);
  if (remoteHeads.exitCode !== 0) return true; // Assume present if origin unreachable
  return remoteHeads.stdout.trim().length > 0;
}

/**
 * Removes a worktree the checks in `clean` have passed. Git refuses one with an initialised submodule unless forced,
 * so there the submodule gets the same checks first; without one --force is never used.
 */
function removeWorktree(repoRoot: string, wt: string): GitResult {
  if (!hasSubmodule(wt)) return runGit(repoRoot, ["worktree", "remove", wt]);
  const blocker = submoduleBlocker(wt);
  if (blocker) return { exitCode: 1, stdout: "", stderr: blocker };
  return runGit(repoRoot, ["worktree", "remove", "--force", wt]);
}

export interface CleanResult {
  removed: string[];
  kept: Array<{ worktree: string; reason: string }>;
}

export function cleanFinishedWorktrees(
  repoRoot: string,
  jobs: JobRecord[],
  isRunning: (job: JobRecord) => boolean,
  rebuilt: readonly string[],
): CleanResult {
  const activeWorktrees = new Set(
    jobs
      .filter((j) => isRunning(j) && j.remotePath === null)
      .map((j) => canonicalizePath(j.worktree)),
  );
  const trackedList = listWorktrees(repoRoot);
  const trackedMap = new Map<string, WorktreeInfo>();
  for (const w of trackedList) {
    trackedMap.set(canonicalizePath(w.path), w);
  }

  const seenWorktrees = new Set<string>();
  const removed: string[] = [];
  const kept: Array<{ worktree: string; reason: string }> = [];

  for (const job of jobs) {
    if (job.remotePath !== null) continue;
    const wt = resolve(job.worktree);
    const canonWt = canonicalizePath(wt);
    if (canonWt === canonicalizePath(repoRoot)) continue;
    if (seenWorktrees.has(canonWt)) continue;
    if (!existsSync(wt) && !trackedMap.has(canonWt)) continue;
    seenWorktrees.add(canonWt);

    if (!isUnderWorktreesDir(repoRoot, wt)) {
      kept.push({ worktree: wt, reason: "outside .crew/worktrees/" });
      continue;
    }

    if (activeWorktrees.has(canonWt)) {
      kept.push({ worktree: wt, reason: "job still running" });
      continue;
    }

    if (isWorktreeDirty(wt)) {
      kept.push({ worktree: wt, reason: "worktree has uncommitted changes" });
      continue;
    }

    if (!existsSync(wt)) {
      runGit(repoRoot, ["worktree", "prune"]);
      if (!listWorktrees(repoRoot).some((w) => canonicalizePath(w.path) === canonWt)) {
        removed.push(wt);
      } else {
        kept.push({ worktree: wt, reason: "worktree prune did not remove entry" });
      }
      continue;
    }

    const wtHead = trackedMap.get(canonWt);
    if (!wtHead || wtHead.detached || wtHead.branch === null) {
      const unsafe = unpreservedHeadReason(repoRoot, wt);
      if (unsafe) {
        kept.push({ worktree: wt, reason: unsafe });
        continue;
      }
    }

    const precious = ignoredFilesToKeep(wt, rebuilt);
    if (precious === null || precious.length > 0) {
      const which = precious === null ? "" : `: ${precious.slice(0, 3).join(", ")}${precious.length > 3 ? ` and ${precious.length - 3} more` : ""}`;
      kept.push({ worktree: wt, reason: `worktree contains ignored or untracked files that removal would delete${which}` });
      continue;
    }

    if (isReadOnly(rolesOf(job))) {
      const rm = removeWorktree(repoRoot, wt);
      if (rm.exitCode === 0) {
        removed.push(wt);
      } else {
        kept.push({ worktree: wt, reason: rm.stderr || "worktree remove failed" });
      }
      continue;
    }

    const branch = job.branch;
    if (!branch) {
      kept.push({ worktree: wt, reason: "builder job has no branch recorded" });
      continue;
    }

    const wtInfo = trackedMap.get(canonWt);
    if (wtInfo?.detached && localBranchExists(repoRoot, branch)) {
      kept.push({ worktree: wt, reason: "builder worktree is in detached HEAD state" });
      continue;
    }
    const effectiveBranch = wtInfo?.branch ?? branch;

    if (localBranchExists(repoRoot, effectiveBranch)) {
      const merged = isBranchMerged(repoRoot, effectiveBranch);
      const deletedRemote = isBranchDeletedOnOrigin(repoRoot, effectiveBranch);
      if (!merged && !deletedRemote) {
        kept.push({ worktree: wt, reason: `branch "${effectiveBranch}" not merged or deleted on origin` });
        continue;
      }
    } else if (isBranchPresentOnOrigin(repoRoot, effectiveBranch)) {
      kept.push({ worktree: wt, reason: `branch "${effectiveBranch}" still exists on origin` });
      continue;
    }

    // Never force-remove a builder worktree's own work
    const rm = removeWorktree(repoRoot, wt);
    if (rm.exitCode === 0) {
      removed.push(wt);
    } else {
      kept.push({ worktree: wt, reason: rm.stderr || "worktree remove failed" });
    }
  }

  runGit(repoRoot, ["worktree", "prune"]);
  return { removed, kept };
}
