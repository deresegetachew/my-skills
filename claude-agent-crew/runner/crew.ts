#!/usr/bin/env bun
// Job runner for claude-agent-crew.
// Job-lifecycle design (start/wait/status/result/cancel/list/clean) credited to
// github.com/keli-wen/agy-staff (MIT).

import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { CI_USAGE, cmdCi } from "./ci.ts";
import { RUNNER_CMD, envMs, listFlag, parseFlags, stringFlag } from "./cli.ts";
import { readVerdict } from "./gate.ts";
import { MERGE_USAGE, cmdMergeWhenGreen } from "./merge.ts";
import { PIPELINE_USAGE, cmdPipeline } from "./pipeline.ts";
import { QUEUE_USAGE, cmdQueue } from "./queue.ts";
import { RESULTS_USAGE, cmdResults } from "./results.ts";
import { RUN_USAGE, cmdRun } from "./run.ts";
import { assignDesign, briefWithDesign, describeDesign } from "./design_first.ts";
import { stopLeftovers } from "./leftovers.ts";
import { assertFreePlace, jobLimit, thisMachine } from "./limits.ts";
import { assertRoundsLeft, reviewedBranch } from "./rounds.ts";
import { reviewSize, sizeWarning } from "./size.ts";
import { WAIVE_USAGE, cmdWaive } from "./waive.ts";
import {
  type CleanResult,
  canonicalizePath,
  cleanFinishedWorktrees,
  ensureCrewExcluded,
  getRepoRoot,
  headOf,
  headProblem,
  isReadOnly,
  listWorktrees,
  prepareWorktree,
  rolesOf,
  runGit,
  validateBranchName,
} from "./git.ts";
import {
  appendUsage,
  assertValidJobId,
  cancelMarkerPath,
  crewDir,
  ensureCrewDirs,
  generateJobId,
  isValidJobId,
  jobFilePath,
  jobsDir,
  listJobs,
  logsDir,
  parseDurationMs,
  readCrewConfig,
  readJob,
  writeJob,
} from "./store.ts";
import { ASK_AGAIN, ASK_AGAIN_MS, afterAsking, owesVerdict } from "./report.ts";
import { assignSkills, briefWithSkills, describeSkills, openedSkills, undoOnRefusal } from "./skills.ts";
import { SKILLS_USAGE, cmdSkills } from "./skills_cmd.ts";
import { CrewCliError, type CrewErrorPayload, type JobRecord, type JobStatus } from "./types.ts";
import {
  COUNTED_ENV,
  assertWorkerSupported,
  buildAgyArgs,
  buildClaudeArgs,
  claudeJobEnv,
  buildSshCrewCommand,
  buildSshStartCommand,
  crewRootForWorkers,
  parseAgyOutput,
  parseClaudeOutput,
  readCrewRules,
  readWorkerSettings,
  shellQuote,
  toRemoteBriefPath,
  workerTimeoutMs,
} from "./worker.ts";

/** A remote runner prints its own path in "Next:" lines; the orchestrator must see this machine's runner. */
function localizeNext(remoteOut: string): string {
  return remoteOut.replace(/^Next: bun (?:'(?:[^']|'\\'')*'|\S+) /gm, `Next: ${RUNNER_CMD} `);
}

interface ProcEntry {
  pid: number;
  pgid: number;
  stat: string;
  args: string;
}

function listProcesses(): ProcEntry[] | null {
  const res = Bun.spawnSync(["ps", "-ww", "-eo", "pid=,pgid=,stat=,args="], {
    stdout: "pipe",
    stderr: "ignore",
  });
  if (res.exitCode !== 0) return null;
  const entries: ProcEntry[] = [];
  for (const line of res.stdout.toString().split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!match) continue;
    entries.push({
      pid: Number(match[1]),
      pgid: Number(match[2]),
      stat: match[3] ?? "",
      args: match[4] ?? "",
    });
  }
  return entries;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** When a process started, in seconds; 0 when it is gone or `ps` cannot say. */
function startOf(pid: number): number {
  try {
    const ps = Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(pid)], { stdout: "pipe", stderr: "ignore", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
    return (Date.parse(`${ps.stdout.toString().trim()} UTC`) || 0) / 1000;
  } catch {
    return 0; // no `ps` here
  }
}

/** Whether a process that was written down still runs, and is not a later one with its number. */
function isSameProcess({ pid, started }: { pid: number; started: number }): boolean {
  if (!isPidAlive(pid)) return false;
  const now = started > 0 ? startOf(pid) : 0;
  return now === 0 || Math.abs(now - started) < 10; // Linux counts it from the boot time, which can shift a little
}

function hasLiveProcessInPgid(pgid: number): boolean {
  const entries = listProcesses();
  if (entries !== null) {
    return entries.some((e) => e.pgid === pgid && !e.stat.startsWith("Z"));
  }
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

function inspectJobPgid(pid: number, jobId: string): "alive" | "mismatch" | "exited" {
  const entries = listProcesses();
  if (entries === null) {
    return isPidAlive(pid) ? "alive" : "exited";
  }
  const leader = entries.find((e) => e.pid === pid);
  const liveInGroup = entries.some((e) => e.pgid === pid && !e.stat.startsWith("Z"));
  if (leader) {
    if (!leader.stat.startsWith("Z")) {
      return leader.args.includes(jobId) ? "alive" : "mismatch";
    }
    return liveInGroup ? "alive" : "exited";
  }
  return liveInGroup ? "alive" : "exited";
}

/** How long a `running` job may go without `_exec` recording its pid before it counts as never started. */
function pidGraceMs(): number {
  return envMs("CREW_PID_GRACE_MS", 30_000);
}

function syncJobLiveness(repoRoot: string, job: JobRecord): JobRecord {
  if (job.status === "running" && job.pid === null && job.remotePath === null) {
    const age = Date.now() - Date.parse(job.start);
    if (!(age > pidGraceMs())) return job;
    const fresh = readJob(repoRoot, job.id);
    if (fresh && (fresh.status !== "running" || fresh.pid !== null)) return syncJobLiveness(repoRoot, fresh);
    const stuck: JobRecord = {
      ...(fresh ?? job),
      status: "error",
      end: new Date().toISOString(),
      exit: 1,
      error: {
        code: "EXEC_START_FAILED",
        message: `Job "${job.id}" never recorded a pid: its supervisor did not start (start was interrupted).`,
        fix: `Run \`${RUNNER_CMD} start\` again; \`${RUNNER_CMD} clean\` can then release its worktree.`,
      },
    };
    writeJob(repoRoot, stuck);
    return stuck;
  }
  if (job.status !== "running" || job.pid === null || job.remotePath !== null) return job;
  if (inspectJobPgid(job.pid, job.id) === "alive") return job;
  const fresh = readJob(repoRoot, job.id);
  if (fresh && fresh.status !== "running") return fresh;

  const updated: JobRecord = {
    ...(fresh ?? job),
    status: "error",
    end: new Date().toISOString(),
    exit: 1,
    error: {
      code: "WORKER_CRASHED",
      message: `Job "${job.id}" process (pid ${job.pid}) exited unexpectedly without recording a result.`,
      fix: `Check the job log at ${job.logFile}.`,
    },
  };
  writeJob(repoRoot, updated);
  return updated;
}

function exitCodeForStatus(status: JobStatus): number {
  switch (status) {
    case "done":
      return 0;
    case "running":
      return 2;
    case "error":
      return 3;
    case "canceled":
      return 4;
    case "attention":
      return 5;
  }
}

function formatContinueCmd(job: JobRecord): string {
  const safeArg = (v: string): string =>
    /^[a-zA-Z0-9_./:@%+=,-]+$/.test(v) ? v : shellQuote(v);
  return `${RUNNER_CMD} start --role ${safeArg(job.role)} --brief ${shellQuote(job.briefFile)} --continue ${safeArg(job.id)}`;
}

/**
 * Lock owner file content is "<pid>-<token>-<start time>". A lock is stale when that process is gone, or, for a lock
 * with no owner file at all (written by an older runner), when its directory is older than 10 s.
 * A live owner is never stolen, however long `git worktree add` takes.
 */
function readLockOwner(lockDir: string): string | null {
  try {
    return readFileSync(join(lockDir, "owner"), "utf8");
  } catch {
    return null;
  }
}

function isLockStale(lockDir: string): boolean {
  const owner = readLockOwner(lockDir);
  if (owner !== null && owner.trim() !== "") {
    const [pid, , started = 0] = owner.split("-").map(Number);
    return !(pid !== undefined && Number.isInteger(pid) && pid > 0 && isSameProcess({ pid, started }));
  }
  try {
    return Date.now() - statSync(lockDir).mtimeMs > 10_000;
  } catch {
    return false;
  }
}

function reclaimStaleLock(lockDir: string, reclaimLock: string): boolean {
  if (!isLockStale(lockDir)) return false;
  const seen = readLockOwner(lockDir);
  let held = false;
  try {
    mkdirSync(reclaimLock);
    held = true;
    if (isLockStale(lockDir) && readLockOwner(lockDir) === seen) {
      rmSync(lockDir, { recursive: true, force: true });
      return true;
    }
    return false;
  } catch {
    try {
      if (Date.now() - statSync(reclaimLock).mtimeMs > 10_000) {
        rmSync(reclaimLock, { recursive: true, force: true });
      }
    } catch {
      // reclaim lock already released
    }
    return false;
  } finally {
    if (held) rmSync(reclaimLock, { recursive: true, force: true });
  }
}

function withStartLock<T>(repoRoot: string, fn: () => T): T {
  ensureCrewDirs(repoRoot);
  return withLock(join(crewDir(repoRoot), "start.lock"), fn);
}

/** Starts from every worktree of the repository take turns, because they share the machine's places. */
function withRepoLock<T>(repoRoot: string, fn: () => T): T {
  const common = resolve(repoRoot, runGit(repoRoot, ["rev-parse", "--git-common-dir"]).stdout);
  return withLock(join(common, "crew-start.lock"), () => withStartLock(repoRoot, fn));
}

const warned = new Set<string>(); // a start that waits looks again and again

/** The jobs that run on this machine and were started from another worktree. What cannot be read there never stops a start. */
function runningIn(folder: string): Array<{ job: JobRecord; folder: string }> {
  const warn = (why: string): void => {
    if (!warned.has(folder)) console.error(`Warning: jobs of ${folder} are not counted: ${why}.`);
    warned.add(folder);
  };
  try {
    try {
      readdirSync(jobsDir(folder)); // listJobs takes a folder it may not look into for an empty one
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    const jobs = listJobs(folder);
    const usable = jobs.filter((j) => typeof j.start === "string" && isValidJobId(String(j.id)));
    if (usable.length < jobs.length) warn(`${jobs.length - usable.length} damaged record(s) in ${jobsDir(folder)}`);
    const running = usable.filter((j) => j.status === "running" && j.remotePath === null).map((j) => ({ job: syncJobLiveness(folder, j), folder }));
    return running.filter(({ job }) => job.status === "running");
  } catch (err) {
    warn(err instanceof Error ? err.message : String(err));
    return [];
  }
}

function jobsElsewhere(repoRoot: string): Array<{ job: JobRecord; folder: string }> {
  return listWorktrees(repoRoot).filter((w) => canonicalizePath(w.path) !== canonicalizePath(repoRoot)).flatMap((w) => runningIn(w.path));
}

function withLock<T>(lockDir: string, fn: () => T): T {
  const reclaimLock = `${lockDir}.reclaim`;
  const ownerToken = `${process.pid}-${randomBytes(4).toString("hex")}-${startOf(process.pid)}`;
  // The lock directory appears atomically with its owner file already inside (rename of a
  // non-empty directory fails when the target exists), so there is no ownerless window.
  const staging = `${lockDir}.${ownerToken}`;
  mkdirSync(staging);
  writeFileSync(join(staging, "owner"), ownerToken, "utf8");
  const deadline = Date.now() + envMs("CREW_LOCK_WAIT_MS", 5000);
  const waitBuf = new Int32Array(new SharedArrayBuffer(4));
  let acquired = false;

  try {
    while (!acquired) {
      try {
        renameSync(staging, lockDir);
        acquired = true;
        break;
      } catch {
        // lock is held
      }
      if (reclaimStaleLock(lockDir, reclaimLock)) continue;
      if (Date.now() >= deadline) {
        throw new CrewCliError(
          "LOCK_TIMEOUT",
          `Timed out waiting for ${lockDir}, held by another crew command.`,
          "Wait a moment and retry.",
        );
      }
      Atomics.wait(waitBuf, 0, 0, 15);
    }
  } finally {
    if (!acquired) rmSync(staging, { recursive: true, force: true });
  }

  try {
    return fn();
  } finally {
    try {
      if (readLockOwner(lockDir) === ownerToken) {
        rmSync(lockDir, { recursive: true, force: true });
      }
    } catch {
      // Lock already removed or reclaimed
    }
  }
}

interface SshResult {
  exitCode: number;
  stdout: Buffer;
  stderr: Buffer;
}

/** Runs an ssh command with a hard timeout (CREW_SSH_TIMEOUT_MS, default 60 s, plus `extraMs`). */
function runSsh(
  cmd: string[],
  failure: { code: string; what: string; target: string },
  opts: { extraMs?: number; maxMs?: number; stdin?: Buffer } = {},
): SshResult {
  const base = envMs("CREW_SSH_TIMEOUT_MS", 60_000);
  const timeoutMs = Math.min(base, opts.maxMs ?? base) + (opts.extraMs ?? 0);
  let res: ReturnType<typeof Bun.spawnSync>;
  try {
    res = Bun.spawnSync(cmd, {
      stdin: opts.stdin ?? "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: timeoutMs,
      killSignal: "SIGKILL",
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new CrewCliError(
      failure.code,
      `Failed to run ssh (${failure.target}) while ${failure.what}: ${msg}`,
      `Verify that \`ssh\` is installed on PATH and ${failure.target} is reachable.`,
    );
  }
  if (res.exitCode === null || res.exitedDueToTimeout === true) {
    throw new CrewCliError(
      failure.code,
      `Failed to run ssh (${failure.target}) while ${failure.what}${res.exitedDueToTimeout === true ? ` (timed out after ${Math.round(timeoutMs / 1000)}s)` : ""}.`,
      `Verify that \`ssh\` is installed on PATH and ${failure.target} is reachable.`,
    );
  }
  return { exitCode: res.exitCode, stdout: Buffer.from(res.stdout ?? ""), stderr: Buffer.from(res.stderr ?? "") };
}

/** The lines `status` and `wait` print for a finished job, so the machine that started it keeps its verdict and cost. */
function printFacts(job: JobRecord): void {
  const verdict = job.status === "done" ? readVerdict(job.resultText ?? "") : null;
  if (verdict) console.log(`Verdict: ${verdict.pass ? "PASS" : "FAIL"} ${verdict.sha}`);
  if (job.costUsd !== undefined) console.log(costLine(job.costUsd));
}

const costLine = (usd: number): string => `Cost: $${usd.toFixed(4)}`;

/** What another machine printed about its job, else what was known here. */
function remoteFacts(job: JobRecord, out: string): Pick<JobRecord, "verdict" | "costUsd"> {
  const cost = /^Cost: \$(\d+\.\d+)$/m.exec(out)?.[1];
  return { verdict: /^Verdict: .+$/m.exec(out)?.[0] ?? job.verdict, costUsd: cost === undefined ? job.costUsd : Number(cost) };
}

const REMOTE_STATUSES: readonly JobStatus[] = ["running", "done", "error", "canceled", "attention"];

/** Applies the output of a remote `status <id>` to the local record. Returns the updated record, or null. */
function applyRemoteStatusOutput(repoRoot: string, raw: JobRecord, out: string): JobRecord | null {
  const statusVal = /^Status:\s*(\S+)/m.exec(out)?.[1];
  const status = REMOTE_STATUSES.find((s) => s === statusVal);
  if (!status) return null;
  const convMatch = /^Conversation:\s*(\S+)/m.exec(out);
  const updated: JobRecord = {
    ...raw,
    status,
    conversationId: convMatch?.[1] ?? raw.conversationId,
    ...remoteFacts(raw, out),
    end: status === "running" ? null : (raw.end ?? new Date().toISOString()),
  };
  writeJob(repoRoot, updated);
  return updated;
}

/** Best-effort refresh of a running remote job for `list`: never throws, leaves the record alone on failure. */
function refreshRemoteJob(repoRoot: string, job: JobRecord): JobRecord {
  if (job.remotePath === null || job.status !== "running") return job;
  try {
    const res = runSsh(
      buildSshCrewCommand({ sshCommand: job.machineTarget, remotePath: job.remotePath, crewArgs: ["status", job.id] }),
      { code: "SSH_EXEC_FAILED", what: `refreshing job "${job.id}"`, target: job.machineTarget },
      { maxMs: 15_000 },
    );
    if (res.exitCode !== 0) return job;
    return applyRemoteStatusOutput(repoRoot, job, res.stdout.toString()) ?? job;
  } catch {
    return job;
  }
}

function statusFromExitCode(code: number): JobStatus | null {
  switch (code) {
    case 0:
      return "done";
    case 2:
      return "running";
    case 3:
      return "error";
    case 4:
      return "canceled";
    case 5:
      return "attention";
    default:
      return null;
  }
}

function syncRemoteJobStatus(repoRoot: string, job: JobRecord, exitCode: number): void {
  const nextStatus = statusFromExitCode(exitCode);
  if (!nextStatus) return;
  const updated: JobRecord = {
    ...job,
    status: nextStatus,
    end: nextStatus === "running" ? null : (job.end ?? new Date().toISOString()),
    exit:
      nextStatus === "done" || nextStatus === "attention"
        ? 0
        : nextStatus === "canceled"
          ? 143
          : nextStatus === "error"
            ? 1
            : null,
  };
  writeJob(repoRoot, updated);
}

/** Tells the file a brief is copied to apart from those of other starts; a start that waits writes the same one again. */
const BRIEF_COPY = `.crew/briefs/brief-${Date.now()}-${randomBytes(3).toString("hex")}.md`;
const TRY_LATER = ["MACHINE_FULL", "LOCK_TIMEOUT"];

/** With --queue a start that finds no place looks again until there is one, and makes every other check anew. */
async function cmdStart(repoRoot: string, args: string[]): Promise<number> {
  for (let said = false; ; said = true) {
    try {
      return await startJob(repoRoot, args);
    } catch (err) {
      if (!(err instanceof CrewCliError) || !TRY_LATER.includes(err.code) || !args.includes("--queue")) throw err;
      if (!said) console.error(`Waiting for a place: ${err.message.replace(/ Nothing was started\.$/, "")}`);
      await Bun.sleep(envMs("CREW_QUEUE_POLL_MS", 15_000));
    }
  }
}

async function startJob(repoRoot: string, args: string[]): Promise<number> {
  const { flags, help } = parseFlags(args, {
    booleanFlags: ["local", "queue"],
    valueFlags: ["role", "brief", "branch", "continue", "timeout", "no-design", "new-approach", "of", "base", "owner-ok", "max-jobs", "job-id"],
    listFlags: ["paths", "without-skill", "design"],
    maxPositionals: 0,
    usage: `Run: ${RUNNER_CMD} start --role <role> --brief <file> [--branch <name>] [--continue <job-id>] [--timeout <dur>] [--local] [--paths <a,b>] [--without-skill <name>] [--design <path[#frame]>] [--no-design "<reason>"] [--new-approach "<what changed>"] [--of <branch>] [--base <branch>] [--owner-ok "<the owner's words>"] [--queue]`,
  });
  if (help) {
    printHelp();
    return 0;
  }

  const role = stringFlag(flags, "role");
  const briefArg = stringFlag(flags, "brief");
  const branch = stringFlag(flags, "branch");
  const continueId = stringFlag(flags, "continue");
  const timeout = stringFlag(flags, "timeout") ?? "30m";
  const forceLocal = flags.get("local") === true;
  const paths = listFlag(flags, "paths").flatMap((p) => p.split(",")).map((p) => p.trim()).filter(Boolean);
  const withoutSkills = listFlag(flags, "without-skill");
  const designs = listFlag(flags, "design");
  const noDesign = stringFlag(flags, "no-design");

  const timeoutMs = parseDurationMs(timeout);
  if (timeoutMs === null || timeoutMs <= 0) {
    throw new CrewCliError(
      "INVALID_TIMEOUT",
      `Invalid timeout duration "${timeout}".`,
      "Use a positive duration like 30s, 10m, 1h, or 500ms.",
    );
  }

  if (!role) {
    throw new CrewCliError(
      "MISSING_ROLE",
      "Missing required --role <role> flag.",
      `Run: ${RUNNER_CMD} start --role <role> --brief <file>`,
    );
  }
  if (!briefArg) {
    throw new CrewCliError(
      "MISSING_BRIEF",
      "Missing required --brief <file> flag.",
      `Run: ${RUNNER_CMD} start --role ${role} --brief <file>`,
    );
  }
  if (branch !== undefined && !branch.trim()) {
    throw new CrewCliError(
      "INVALID_BRANCH",
      'Flag "--branch" cannot be empty.',
      "Pass a non-empty branch name or omit --branch.",
    );
  }

  const briefPath = resolve(process.cwd(), briefArg);

  const config = readCrewConfig(repoRoot);
  const roleConfig = config.roles[role];
  if (!roleConfig) {
    throw new CrewCliError(
      "UNKNOWN_ROLE",
      `Role "${role}" is not defined in .claude/crew.json.`,
      `Add "${role}" to "roles" in .claude/crew.json or use one of: ${Object.keys(config.roles).join(", ")}.`,
    );
  }

  const roles = rolesOf({ role, agent: roleConfig.agent });
  const [reads, edits] = [roles.find((r) => isReadOnly([r])), roles.find((r) => /^(builder|test-writer|designer)(-|$)/.test(r))];
  if (reads && edits) {
    throw new CrewCliError("ROLE_UNCLEAR", `Role "${role}" runs the agent "${roles[1]}": "${reads}" only reads and "${edits}" edits files. Nothing was started.`, `Give the role another name or another "agent" in .claude/crew.json.`);
  }
  if (branch !== undefined) {
    validateBranchName(repoRoot, branch, isReadOnly(roles));
  }

  assertWorkerSupported(roleConfig.worker, role);
  if (roleConfig.worker === "claude") workerTimeoutMs(timeout);

  // Set when another machine's runner asked for this job: it has made the checks that need its records.
  const counted = process.env[COUNTED_ENV] !== undefined;
  delete process.env[COUNTED_ENV]; // not for the worker
  const ownMachine = roleConfig.machine ?? "local";
  const machineName = forceLocal && !counted && config.machines?.[ownMachine] !== "local" ? thisMachine(config) : ownMachine;
  const machineTarget =
    machineName === "local" ? "local" : (config.machines?.[machineName] ?? "");

  if (machineName !== "local" && !machineTarget) {
    throw new CrewCliError(
      "UNKNOWN_MACHINE",
      `Machine "${machineName}" for role "${role}" is not defined in .claude/crew.json.`,
      `Add "${machineName}": "local" or "ssh user@host" under "machines" in .claude/crew.json.`,
    );
  }

  const continued = continueId && isValidJobId(continueId) ? readJob(repoRoot, continueId) : null;
  const given = branch ?? continued?.branch ?? undefined;
  const asked = stringFlag(flags, "new-approach");
  const newApproach = counted ? asked : assertRoundsLeft({ repoRoot, roles, branch: given, newApproach: asked });
  const review = counted ? {} : reviewedBranch({ repoRoot, role, given, of: stringFlag(flags, "of"), continued: continued?.reviewOf });

  const maxJobs = stringFlag(flags, "max-jobs");
  if (maxJobs !== undefined && !counted) throw new CrewCliError("UNKNOWN_FLAG", 'Unknown flag "--max-jobs".', 'Set "maxJobs" in .claude/crew.json.');
  // Given by the machine that asked, so that it can call the job off when this start's answer never reaches it.
  const givenId = stringFlag(flags, "job-id");
  if (givenId !== undefined && !counted) throw new CrewCliError("UNKNOWN_FLAG", 'Unknown flag "--job-id".', "Leave it out: the runner numbers its jobs itself.");
  if (givenId !== undefined) assertValidJobId(givenId);
  const limit = Number(maxJobs) || jobLimit(config, machineName);
  const remote = !forceLocal && machineTarget !== "local";
  const base = stringFlag(flags, "base") ?? (continued?.role === role ? continued.base : undefined);
  const { size, line: sizeLine } = counted ? {} : reviewSize({ repoRoot, roles, given: given ?? stringFlag(flags, "of") ?? continued?.reviewOf, remote, base, offline: review.offline, ownerOk: stringFlag(flags, "owner-ok"), limits: config.limits });

  if (remote) {
    if (!existsSync(briefPath)) {
      throw new CrewCliError(
        "BRIEF_NOT_FOUND",
        `Brief file not found: ${briefPath}`,
        "Write the brief file first, then retry.",
      );
    }
    const remotePath = config.paths?.[machineName];
    if (!remotePath) {
      throw new CrewCliError(
        "MISSING_MACHINE_PATH",
        `No repo path configured for remote machine "${machineName}" in .claude/crew.json.`,
        `Add "paths": { "${machineName}": "/path/to/repo" } in .claude/crew.json.`,
      );
    }
    let remoteBrief = toRemoteBriefPath(repoRoot, briefPath, remotePath);
    if (isAbsolute(remoteBrief)) {
      // A brief outside the repo (the usual case: the orchestrator's scratch folder) is copied to the remote.
      remoteBrief = BRIEF_COPY;
      const copy = runSsh(
        [
          ...machineTarget.trim().split(/\s+/).filter(Boolean),
          `cd ${shellQuote(remotePath)} && mkdir -p .crew/briefs && cat > ${shellQuote(remoteBrief)}`,
        ],
        { code: "SSH_START_FAILED", what: "copying the brief", target: machineTarget },
        { stdin: readFileSync(briefPath) },
      );
      if (copy.exitCode !== 0) {
        throw new CrewCliError(
          "SSH_START_FAILED",
          `Could not copy brief ${briefPath} to ${remotePath} on "${machineName}": ${copy.stderr.toString().trim()}`,
          `Verify SSH connectivity (${machineTarget}) and that ${remotePath} exists on ${machineName}.`,
        );
      }
    }
    const askedId = generateJobId(role);
    const sshCmd = buildSshStartCommand({
      sshCommand: machineTarget,
      remotePath,
      role,
      briefArg: remoteBrief,
      branch,
      continueJobId: continueId,
      timeout,
      extraArgs: [
        "--max-jobs",
        String(limit),
        "--job-id",
        askedId,
        ...paths.flatMap((p) => ["--paths", p]),
        ...withoutSkills.flatMap((s) => ["--without-skill", s]),
        ...designs.flatMap((d) => ["--design", d]),
        ...(noDesign === undefined ? [] : ["--no-design", noDesign]),
        ...(newApproach === undefined ? [] : ["--new-approach", newApproach]),
      ],
    });
    const remoteJob = { id: askedId, machineName, machineTarget, remotePath };
    let res: SshResult;
    try {
      // A start fetches the branch and makes a worktree, which takes a busy machine longer than any other call.
      res = runSsh(sshCmd, { code: "SSH_START_FAILED", what: `starting a ${role} job`, target: machineTarget }, { extraMs: envMs("CREW_SSH_TIMEOUT_MS", 60_000) / 2 });
    } catch (err) {
      if (err instanceof CrewCliError) throw callOff(remoteJob, err.message);
      throw err;
    }
    if (res.exitCode === SSH_LOST) throw callOff(remoteJob, `Failed to start remote job on "${machineName}": ${res.stderr.toString().trim() || "the connection was lost"}`);
    if (/"code":"UNKNOWN_FLAG"/.test(res.stderr.toString())) {
      throw new CrewCliError("REMOTE_SKILL_OLD", `The claude-agent-crew skill on "${machineName}" is older than this one: ${res.stderr.toString().trim()}`, `Update the skill on ${machineName}: \`${machineTarget} 'git -C ~/.claude/skills/claude-agent-crew pull --ff-only'\`. Then start the job again.`);
    }
    const busy = res.stderr.toString().split("\n").find((l) => TRY_LATER.some((code) => l.startsWith(`{"code":"${code}"`)));
    if (busy) {
      const { code, message, fix } = JSON.parse(busy) as CrewErrorPayload;
      throw new CrewCliError(code, message, fix);
    }
    if (res.exitCode !== 0) {
      throw new CrewCliError(
        "SSH_START_FAILED",
        `Failed to start remote job on "${machineName}": ${res.stderr.toString().trim() || res.stdout.toString().trim()}`,
        `Verify SSH connectivity (${machineTarget}) and that ${remotePath} exists on ${machineName}.`,
      );
    }
    const out = res.stdout.toString().trim();
    const idMatch = /Started job (\S+)/.exec(out);
    if (!idMatch || !idMatch[1]) {
      throw new CrewCliError(
        "SSH_START_FAILED",
        `Remote start on "${machineName}" succeeded but did not return a job ID:\n${out}`,
        `Verify that ${remotePath} on ${machineName} runs the crew job runner.`,
      );
    }
    const remoteJobId = idMatch[1];
    if (!isValidJobId(remoteJobId)) {
      throw new CrewCliError(
        "SSH_START_FAILED",
        `Remote start on "${machineName}" returned an invalid job id "${remoteJobId}".`,
        `Verify that ${remotePath} on ${machineName} runs the crew job runner.`,
      );
    }
    const branchMatch = /, branch: ([^)\r\n]+)/.exec(out);
    const remoteBranch = branchMatch?.[1]?.trim() ?? branch ?? null;

    ensureCrewExcluded(repoRoot);
    ensureCrewDirs(repoRoot);
    const remoteJobRecord: JobRecord = {
      id: remoteJobId,
      role,
      worker: roleConfig.worker,
      agent: roleConfig.agent ?? role,
      maxTurns: roleConfig.maxTurns,
      maxBudgetUsd: roleConfig.maxBudgetUsd,
      model: roleConfig.model ?? null,
      machine: machineName,
      machineTarget,
      remotePath,
      branch: remoteBranch,
      head: /^Head: ([0-9a-f]{40})$/m.exec(out)?.[1] ?? null,
      worktree: `(remote:${machineName}:${remotePath})`,
      briefFile: briefPath,
      pid: null,
      start: new Date().toISOString(),
      end: null,
      exit: null,
      status: "running",
      conversationId: null,
      continuedFrom: continueId ?? null,
      logFile: "",
      stdoutFile: "",
      newApproach,
      reviewOf: review.branch,
      base,
      size,
      resultText: null,
      error: null,
    };
    writeJob(repoRoot, remoteJobRecord);

    console.log(`Started remote job on ${machineName} (${remotePath}):\n${localizeNext(out)}`);
    if (review.line) console.log(review.line);
    if (sizeLine) console.log(sizeLine);
    return 0;
  }

  if (!existsSync(briefPath)) {
    throw new CrewCliError(
      "BRIEF_NOT_FOUND",
      `Brief file not found: ${briefPath}`,
      "Pass a valid path to --brief <file>.",
    );
  }

  ensureCrewExcluded(repoRoot);
  ensureCrewDirs(repoRoot);

  const { jobId, assignment, skills, design } = withRepoLock(repoRoot, () => {
    let continueJob: JobRecord | null = null;
    if (continueId) {
      continueJob = readJob(repoRoot, continueId);
      if (!continueJob) {
        throw new CrewCliError(
          "JOB_NOT_FOUND",
          `Cannot continue: job "${continueId}" was not found.`,
          `Run \`${RUNNER_CMD} list\` to see recorded jobs.`,
        );
      }
      if (!continueJob.conversationId) {
        throw new CrewCliError(
          "NO_CONVERSATION_ID",
          `Job "${continueId}" has no recorded conversationId to continue.`,
          `Start a fresh job without --continue.`,
        );
      }
    }

    const runningJobs = listJobs(repoRoot)
      .map((j) => syncJobLiveness(repoRoot, j))
      .filter((j) => j.status === "running");
    // Two builders on one branch are refused below, whatever room there is: waiting for a place would not help.
    const held = !isReadOnly(roles) && runningJobs.some((j) => j.remotePath === null && j.branch === branch && !isReadOnly(rolesOf(j)));
    if (!held) assertFreePlace([...runningJobs.map((job) => ({ job })), ...jobsElsewhere(repoRoot)], machineName, limit);

    if (givenId !== undefined && existsSync(cancelMarkerPath(repoRoot, givenId))) {
      throw new CrewCliError("CALLED_OFF", `Job "${givenId}" was called off before it started.`, "Start the job again.");
    }
    let id = givenId ?? generateJobId(role);
    for (let n = 0; n < 20 && existsSync(jobFilePath(repoRoot, id)); n++) id = generateJobId(role);
    const wtAssignment = prepareWorktree(repoRoot, {
      jobId: id,
      role,
      agent: roleConfig.agent,
      branch,
      continueJob,
      runningJobs,
    });
    const inputs = undoOnRefusal(repoRoot, wtAssignment, () => {
      const about = {
        repoRoot,
        worktree: wtAssignment.worktree,
        roles: [role, roleConfig.agent ?? role],
        brief: readFileSync(briefPath, "utf8"),
        paths,
      };
      return {
        design: assignDesign({ ...about, settings: config.design, told: designs, noDesign }),
        skills: assignSkills({ ...about, routes: config.skillRoutes, without: withoutSkills, designOn: config.design !== undefined }),
      };
    });

    const logFile = resolve(logsDir(repoRoot), `${id}.log`);
    const stdoutFile = resolve(logsDir(repoRoot), `${id}.stdout.json`);

    const job: JobRecord = {
      id,
      role,
      worker: roleConfig.worker,
      agent: roleConfig.agent ?? role,
      maxTurns: roleConfig.maxTurns,
      maxBudgetUsd: roleConfig.maxBudgetUsd,
      model: roleConfig.model ?? null,
      machine: machineName,
      machineTarget,
      remotePath: null,
      branch: wtAssignment.branch,
      head: headOf(wtAssignment.worktree) || null,
      worktree: wtAssignment.worktree,
      briefFile: briefPath,
      pid: null,
      start: new Date().toISOString(),
      end: null,
      exit: null,
      status: "running",
      conversationId: continueJob?.conversationId ?? null,
      continuedFrom: continueJob?.id ?? null,
      logFile,
      stdoutFile,
      ...inputs,
      newApproach,
      reviewOf: review.branch,
      base,
      size,
      resultText: null,
      error: null,
    };
    writeJob(repoRoot, job);
    return { jobId: id, assignment: wtAssignment, ...inputs };
  });

  let execExited = false;
  let execExitCode: number | null = null;
  let spawnErrorMsg: string | null = null;

  const child = spawn(
    process.execPath,
    [import.meta.path, "_exec", jobId, "--timeout", timeout],
    {
      cwd: repoRoot,
      detached: true,
      stdio: "ignore",
      env: { ...process.env, CREW_JOB: undefined }, // started from inside a job, it is still a job of its own
    },
  );
  child.on("exit", (code) => {
    execExited = true;
    execExitCode = code;
  });
  child.on("error", (err) => {
    execExited = true;
    spawnErrorMsg = err.message;
  });
  child.unref();

  // Wait briefly for _exec to record its pid (or finish) before returning
  const deadline = Date.now() + 2000;
  let current: JobRecord | null = null;
  while (Date.now() < deadline) {
    current = readJob(repoRoot, jobId);
    if (current && (current.pid !== null || current.end !== null)) break;
    if (execExited) {
      current = readJob(repoRoot, jobId);
      break;
    }
    await Bun.sleep(15);
  }
  if (!current || (current.pid === null && current.end === null)) {
    current = readJob(repoRoot, jobId);
  }

  if (!current || (current.pid === null && current.end === null)) {
    if (child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        try {
          process.kill(child.pid, "SIGKILL");
        } catch {
          // already exited
        }
      }
    }
    const baseJob = readJob(repoRoot, jobId) ?? current;
    const errMsg = spawnErrorMsg
      ? `Failed to spawn job supervisor: ${spawnErrorMsg}`
      : `Job supervisor exited (${execExitCode ?? "timeout"}) before recording a PID.`;
    if (baseJob && baseJob.status === "running") {
      writeJob(repoRoot, {
        ...baseJob,
        status: "error",
        end: new Date().toISOString(),
        exit: execExitCode ?? 1,
        error: {
          code: "EXEC_START_FAILED",
          message: errMsg,
          fix: `Inspect ${baseJob.logFile} or verify \`${RUNNER_CMD} --help\`.`,
        },
      });
    }
    throw new CrewCliError(
      "EXEC_START_FAILED",
      errMsg,
      `Verify Bun and worker environment, then retry \`${RUNNER_CMD} start\`.`,
    );
  }

  const branchInfo = assignment.branch ? `, branch: ${assignment.branch}` : "";
  console.log(`Started job ${jobId} (role: ${role}, machine: ${machineName}${branchInfo})`);
  if (assignment.notice) console.log(assignment.notice);
  if (skills) console.log(describeSkills(skills));
  if (design) console.log(describeDesign(design, assignment.worktree));
  if (newApproach) console.log(`New approach: ${newApproach}`);
  if (review.line) console.log(review.line);
  if (sizeLine) console.log(sizeLine);
  if (current.head) console.log(`Head: ${current.head}`);
  console.log(`Next: ${RUNNER_CMD} wait ${jobId}`);
  return 0;
}

/** Signals a process and every descendant, deepest first (pgrep -P walks the tree). */
function killProcessTree(pid: number, signal: NodeJS.Signals): void {
  const found = Bun.spawnSync(["pgrep", "-P", String(pid)], { stdout: "pipe", stderr: "ignore" });
  for (const line of found.stdout.toString().split("\n")) {
    const child = Number(line.trim());
    if (Number.isInteger(child) && child > 0) killProcessTree(child, signal);
  }
  try {
    process.kill(pid, signal);
  } catch {
    // already gone
  }
}

async function cmdExec(repoRoot: string, args: string[]): Promise<number> {
  const { positionals, flags, help } = parseFlags(args, {
    valueFlags: ["timeout"],
    maxPositionals: 1,
    usage: `Run: ${RUNNER_CMD} _exec <job-id> [--timeout 30m]`,
  });
  if (help) {
    printHelp();
    return 0;
  }

  const jobId = positionals[0];
  if (!jobId) {
    throw new CrewCliError(
      "MISSING_JOB_ID",
      "Missing required <job-id> argument.",
      `Run: ${RUNNER_CMD} _exec <job-id> [--timeout 30m]`,
    );
  }

  let signalSeen = false;
  // `cancel` writes the marker before it signals the group: the worker can die, and be seen dead here, before
  // this process has run its own signal handler (seen on Linux), so the handler's flag alone is not enough.
  const cancelMarker = isValidJobId(jobId) ? cancelMarkerPath(repoRoot, jobId) : null;
  const cancelRequested = (): boolean => signalSeen || (cancelMarker !== null && existsSync(cancelMarker));
  let activeProc: Bun.Subprocess<"ignore", "pipe", "pipe"> | null = null;
  const forwardedSignals = new Set<NodeJS.Signals>();
  const onSignal = (sig: NodeJS.Signals): void => {
    signalSeen = true;
    if (forwardedSignals.has(sig)) return;
    forwardedSignals.add(sig);
    if (activeProc) {
      try {
        process.kill(-process.pid, sig);
      } catch {
        try {
          activeProc.kill(sig);
        } catch {
          // already exited
        }
      }
    }
  };
  process.on("SIGTERM", () => onSignal("SIGTERM"));
  process.on("SIGINT", () => onSignal("SIGINT"));
  // JS signal handlers only run when the event loop turns: yield here and again right before
  // spawning agy, so a cancel that arrived earlier is seen by the guards below.
  await Bun.sleep(1);

  const job = readJob(repoRoot, jobId);
  if (!job) {
    throw new CrewCliError(
      "JOB_NOT_FOUND",
      `Job "${jobId}" not found.`,
      `Run \`${RUNNER_CMD} list\` to see available jobs.`,
    );
  }
  if (job.status !== "running") {
    return exitCodeForStatus(job.status);
  }
  if (cancelRequested()) {
    const latest = readJob(repoRoot, job.id);
    if (latest && latest.status !== "running") {
      return exitCodeForStatus(latest.status);
    }
    writeJob(repoRoot, {
      ...(latest ?? job),
      pid: process.pid,
      status: "canceled",
      end: new Date().toISOString(),
      exit: 143,
    });
    return 4;
  }

  job.pid = process.pid;
  writeJob(repoRoot, job);

  try {
    const printTimeout = stringFlag(flags, "timeout") ?? "30m";
    const briefText = briefWithSkills(briefWithDesign(readFileSync(job.briefFile, "utf8"), job.design), job.skills);
    const isClaude = job.worker === "claude";
    const settingsJson = readWorkerSettings(repoRoot, job.worker);
    const resume = Boolean(job.continuedFrom && job.conversationId);
    const sessionId = resume && job.conversationId ? job.conversationId : crypto.randomUUID();
    const timeoutMs = isClaude ? workerTimeoutMs(printTimeout) : null;
    const claudeArgs = (session: string, resumed: boolean): string[] =>
      buildClaudeArgs({
        model: job.model,
        settingsJson,
        rulesText: readCrewRules(),
        readOnly: isReadOnly(rolesOf(job)),
        hideSkills: job.skills !== undefined,
        sessionId: session,
        resume: resumed,
        maxTurns: job.maxTurns,
        maxBudgetUsd: job.maxBudgetUsd,
      });
    const workerArgs = isClaude
      ? claudeArgs(sessionId, resume)
      : buildAgyArgs({
          briefText,
          role: job.agent ?? job.role,
          model: job.model,
          printTimeout,
          worktree: job.worktree,
          settingsJson,
          conversationId: job.continuedFrom ? job.conversationId : null,
        });
    if (isClaude) {
      // Record the session id first, so a run that times out or crashes can still be continued.
      job.conversationId = sessionId;
      writeJob(repoRoot, job);
    }

    await Bun.sleep(5);
    const latestBefore = readJob(repoRoot, job.id);
    if (latestBefore && latestBefore.status !== "running") {
      return exitCodeForStatus(latestBefore.status);
    }
    if (cancelRequested()) {
      writeJob(repoRoot, {
        ...(latestBefore ?? job),
        pid: process.pid,
        status: "canceled",
        end: new Date().toISOString(),
        exit: 143,
      });
      return 4;
    }

    // `crew skills find`, run by the worker, must not bring back a skill this job goes without.
    process.env.CREW_WITHOUT_SKILLS = job.skills?.without.join(",") ?? "";
    const forGuard = { CREW_JOB: job.id, CREW_READ_ONLY: isReadOnly(rolesOf(job)) ? "1" : "" };
    /** One run of the worker, to its end. */
    const work = async (args: string[], input: string, limitMs: number | null) => {
      const proc = Bun.spawn([isClaude ? "claude" : "agy", ...args], {
        cwd: job.worktree,
        stdin: isClaude ? new Blob([input]) : "ignore",
        stdout: "pipe",
        stderr: "pipe",
        env: isClaude
          ? claudeJobEnv(process.env, { CREW_ROOT: crewRootForWorkers(), CREW_BUN: process.execPath, ...forGuard })
          : { ...process.env, ...forGuard },
      });
      activeProc = proc;

      let workerTimedOut = false;
      const timer =
        limitMs === null
          ? null
          : setTimeout(() => {
              workerTimedOut = true;
              // Tool commands (and their children) would keep the output pipes open, so stop the whole tree.
              killProcessTree(proc.pid, "SIGTERM");
              setTimeout(() => killProcessTree(proc.pid, "SIGKILL"), 2000).unref();
            }, limitMs);

      const stdoutPromise = new Response(proc.stdout).text();
      const stderrPromise = new Response(proc.stderr).text();
      const exitCode = await proc.exited;
      if (timer) clearTimeout(timer);
      // Before the output is read: a server left in the background can hold the pipe open and keep the job waiting.
      await stopLeftovers(new Set([job.id]));
      const pipes = Promise.all([stdoutPromise, stderrPromise]);
      const [stdoutText, stderrText] = workerTimedOut
        ? await Promise.race([pipes, Bun.sleep(3000).then((): [string, string] => ["", ""])])
        : await pipes;
      return { exitCode, stdoutText, stderrText, workerTimedOut };
    };
    const { exitCode, stdoutText, stderrText, workerTimedOut } = await work(workerArgs, briefText, timeoutMs);

    writeFileSync(job.stdoutFile, stdoutText, "utf8");
    writeFileSync(
      job.logFile,
      `[job ${job.id}] exit=${exitCode}\n--- stderr ---\n${stderrText}\n--- stdout ---\n${stdoutText}\n`,
      "utf8",
    );

    const latest = readJob(repoRoot, job.id);
    if (cancelRequested() || (latest && latest.status === "canceled")) {
      if (!latest || latest.status !== "canceled") {
        writeJob(repoRoot, {
          ...(latest ?? job),
          pid: process.pid,
          status: "canceled",
          end: new Date().toISOString(),
          exit: exitCode,
        });
      }
      return 4;
    }
    if (latest && latest.status !== "running") {
      return exitCodeForStatus(latest.status);
    }

    let parsed = isClaude
      ? parseClaudeOutput(stdoutText, stderrText, exitCode, workerTimedOut, sessionId)
      : parseAgyOutput(stdoutText, stderrText, exitCode);
    if (isClaude && owesVerdict(job.role, parsed)) {
      const session = parsed.conversationId ?? sessionId;
      const again = await work(claudeArgs(session, true), ASK_AGAIN, ASK_AGAIN_MS);
      appendFileSync(job.logFile, `[job ${job.id}] asked once more for the verdict: exit=${again.exitCode}\n--- stderr ---\n${again.stderrText}\n--- stdout ---\n${again.stdoutText}\n`);
      if (cancelRequested()) {
        const now = readJob(repoRoot, job.id);
        if (now?.status !== "canceled") writeJob(repoRoot, { ...(now ?? job), pid: process.pid, status: "canceled", end: new Date().toISOString(), exit: again.exitCode });
        return 4;
      }
      parsed = afterAsking(parsed, parseClaudeOutput(again.stdoutText, again.stderrText, again.exitCode, again.workerTimedOut, session));
    }
    const endTime = new Date().toISOString();
    const effectiveConversationId = parsed.conversationId ?? job.conversationId;
    let status: JobStatus;
    let errorPayload: JobRecord["error"] = null;

    if (parsed.timedOut) {
      if (effectiveConversationId) {
        status = "attention";
      } else {
        status = "error";
        errorPayload = {
          code: "WORKER_TIMEOUT",
          message:
            parsed.resultText ||
            stderrText.trim() ||
            `Worker timed out without a resumable conversationId (exit ${exitCode}).`,
          fix: `Inspect ${job.logFile} and re-run without --continue.`,
        };
      }
    } else if (exitCode !== 0 || parsed.isError) {
      status = "error";
      errorPayload = {
        code: "WORKER_FAILED",
        message: parsed.resultText || stderrText.trim() || `Worker exited with code ${exitCode}.`,
        fix: `Inspect ${job.logFile} for details.`,
      };
    } else if (!parsed.resultText.trim()) {
      status = "error";
      errorPayload = {
        code: "EMPTY_RESPONSE",
        message: "Worker exited 0 without delivering a response.",
        fix: `Inspect ${job.logFile} and re-run with a clearer brief.`,
      };
    } else {
      status = "done";
    }

    const opened = job.skills && isClaude ? openedSkills(effectiveConversationId, job.worktree, job.skills.given) : null;
    // Re-read right before the final write so a cancel that landed meanwhile is not overwritten.
    const beforeFinish = readJob(repoRoot, job.id);
    if (beforeFinish && beforeFinish.status !== "running") {
      return exitCodeForStatus(beforeFinish.status);
    }

    const finished: JobRecord = {
      ...(beforeFinish ?? latest ?? job),
      pid: process.pid,
      end: endTime,
      exit: exitCode,
      status,
      conversationId: effectiveConversationId,
      headProblem: job.head && isReadOnly(rolesOf(job)) ? headProblem(job.worktree, job.head) : null,
      resultText: parsed.resultText || null,
      error: errorPayload,
      costUsd: parsed.usage?.total_cost_usd,
      ...(job.skills ? { skills: { ...job.skills, opened } } : {}),
    };
    if (parsed.usage || finished.skills) try {
      appendUsage(repoRoot, {
        jobId: finished.id,
        role: finished.role,
        worker: finished.worker,
        model: finished.model,
        machine: finished.machine,
        timestamp: endTime,
        usage: parsed.usage ?? {},
        ...(finished.skills
          ? {
              skills: { ...finished.skills, given: finished.skills.given.map(({ name, version }) => ({ name, version })) },
              turns: parsed.turns ?? null,
              result: status,
            }
          : {}),
      });
    } catch (err) {
      // The result counts more than the line about its cost.
      try {
        appendFileSync(job.logFile, `[job ${job.id}] its line in usage.jsonl could not be written: ${err instanceof Error ? err.message : String(err)}\n`);
      } catch { /* nor the log */ }
    }
    writeJob(repoRoot, finished); // last: whoever waits for the job finds everything it left
    return exitCodeForStatus(status);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    try {
      writeFileSync(job.logFile, `[job ${job.id}] supervisor error: ${msg}\n`, "utf8");
    } catch {
      // ignore if log directory is unreachable
    }
    const latest = readJob(repoRoot, job.id);
    if (latest && latest.status !== "running") {
      return exitCodeForStatus(latest.status);
    }
    if (cancelRequested()) {
      writeJob(repoRoot, {
        ...(latest ?? job),
        pid: process.pid,
        status: "canceled",
        end: new Date().toISOString(),
        exit: 143,
      });
      return 4;
    }
    writeJob(repoRoot, {
      ...(latest ?? job),
      pid: process.pid,
      end: new Date().toISOString(),
      exit: 1,
      status: "error",
      error: {
        code: "EXEC_FAILED",
        message: msg,
        fix: `Inspect ${job.logFile} and ensure "${job.worker}" is installed on PATH.`,
      },
    });
    return 3;
  }
}

async function cmdWait(repoRoot: string, args: string[]): Promise<number> {
  const { positionals, flags, help } = parseFlags(args, {
    valueFlags: ["timeout"],
    maxPositionals: 1,
    usage: `Run: ${RUNNER_CMD} wait <job-id> [--timeout 10m]`,
  });
  if (help) {
    printHelp();
    return 0;
  }

  const jobId = positionals[0];
  if (!jobId) {
    throw new CrewCliError(
      "MISSING_JOB_ID",
      "Missing required <job-id> argument.",
      `Run: ${RUNNER_CMD} wait <job-id> [--timeout 10m]`,
    );
  }

  const timeoutRaw = stringFlag(flags, "timeout") ?? "10m";
  const timeoutMs = parseDurationMs(timeoutRaw);
  if (timeoutMs === null) {
    throw new CrewCliError(
      "INVALID_TIMEOUT",
      `Invalid timeout duration "${timeoutRaw}".`,
      "Use a duration like 30s, 10m, 1h, or 500ms.",
    );
  }

  let job = readJob(repoRoot, jobId);
  if (!job) {
    throw new CrewCliError(
      "JOB_NOT_FOUND",
      `Job "${jobId}" not found.`,
      `Run \`${RUNNER_CMD} list\` to see available jobs.`,
    );
  }

  if (job.remotePath !== null) {
    const sshCmd = buildSshCrewCommand({
      sshCommand: job.machineTarget,
      remotePath: job.remotePath,
      crewArgs: ["wait", job.id, "--timeout", timeoutRaw],
    });
    const res = runSsh(
      sshCmd,
      { code: "SSH_EXEC_FAILED", what: `waiting for job "${job.id}"`, target: job.machineTarget },
      { extraMs: timeoutMs },
    );
    process.stdout.write(localizeNext(res.stdout.toString()));
    process.stderr.write(res.stderr);
    const code = res.exitCode;
    syncRemoteJobStatus(repoRoot, { ...job, ...remoteFacts(job, res.stdout.toString()) }, code);
    return code;
  }

  const deadline = Date.now() + timeoutMs;
  while (true) {
    job = syncJobLiveness(repoRoot, job);
    if (job.status !== "running") break;
    if (Date.now() >= deadline) break;
    await Bun.sleep(100);
    const next = readJob(repoRoot, jobId);
    if (next) job = next;
  }

  const code = exitCodeForStatus(job.status);
  switch (job.status) {
    case "done":
      console.log(`Job ${job.id} done.`);
      console.log(`Next: ${RUNNER_CMD} result ${job.id}`);
      break;
    case "running":
      console.log(`Job ${job.id} still running.`);
      console.log(`Next: ${RUNNER_CMD} wait ${job.id}`);
      break;
    case "canceled":
      console.log(`Job ${job.id} canceled.`);
      break;
    case "attention":
      console.log(`Job ${job.id} needs attention (resumable timeout).`);
      console.log(`Next: ${formatContinueCmd(job)}`);
      break;
    case "error":
      console.log(`Job ${job.id} failed (exit ${job.exit ?? 1}): ${job.error?.message ?? "unknown error"}`);
      console.log(`Log: ${job.logFile}`);
      break;
  }
  printFacts(job);
  return code;
}

function cmdStatus(repoRoot: string, args: string[]): number {
  const { positionals, help } = parseFlags(args, {
    maxPositionals: 1,
    usage: `Run: ${RUNNER_CMD} status [job-id]`,
  });
  if (help) {
    printHelp();
    return 0;
  }

  const jobId = positionals[0];
  if (!jobId) return cmdList(repoRoot, []);

  const raw = readJob(repoRoot, jobId);
  if (!raw) {
    throw new CrewCliError(
      "JOB_NOT_FOUND",
      `Job "${jobId}" not found.`,
      `Run \`${RUNNER_CMD} list\` to see available jobs.`,
    );
  }

  if (raw.remotePath !== null) {
    const sshCmd = buildSshCrewCommand({
      sshCommand: raw.machineTarget,
      remotePath: raw.remotePath,
      crewArgs: ["status", raw.id],
    });
    const res = runSsh(sshCmd, {
      code: "SSH_EXEC_FAILED",
      what: `checking status for job "${raw.id}"`,
      target: raw.machineTarget,
    });
    process.stdout.write(localizeNext(res.stdout.toString()));
    process.stderr.write(res.stderr);
    const code = res.exitCode;
    if (code === 0) applyRemoteStatusOutput(repoRoot, raw, res.stdout.toString());
    return code;
  }

  const job = syncJobLiveness(repoRoot, raw);
  console.log(`Job: ${job.id}`);
  console.log(`Status: ${job.status}`);
  console.log(`Role: ${job.role} (${job.worker}${job.model ? ` / ${job.model}` : ""})`);
  console.log(`Machine: ${job.machine}`);
  if (job.branch) console.log(`Branch: ${job.branch}`);
  if (job.head) console.log(`Head: ${job.head}${job.headProblem ? ` (${job.headProblem})` : ""}`);
  if (job.newApproach) console.log(`New approach: ${job.newApproach}`);
  console.log(`Worktree: ${job.worktree}`);
  if (job.conversationId) console.log(`Conversation: ${job.conversationId}`);
  console.log(`Start: ${job.start}`);
  if (job.end) console.log(`End: ${job.end} (exit ${job.exit ?? "?"})`);
  printFacts(job);
  if (job.status === "running") {
    console.log(`Next: ${RUNNER_CMD} wait ${job.id}`);
  } else if (job.status === "done") {
    console.log(`Next: ${RUNNER_CMD} result ${job.id}`);
  } else if (job.status === "attention") {
    console.log(`Next: ${formatContinueCmd(job)}`);
  }
  return 0;
}

function warnAboutSize(repoRoot: string, job: JobRecord): void {
  const warning = sizeWarning(repoRoot, job, () => readCrewConfig(repoRoot).limits);
  if (warning) console.error(warning);
}

function cmdResult(repoRoot: string, args: string[]): number {
  const { positionals, help } = parseFlags(args, {
    maxPositionals: 1,
    usage: `Run: ${RUNNER_CMD} result <job-id>`,
  });
  if (help) {
    printHelp();
    return 0;
  }

  const jobId = positionals[0];
  if (!jobId) {
    throw new CrewCliError(
      "MISSING_JOB_ID",
      "Missing required <job-id> argument.",
      `Run: ${RUNNER_CMD} result <job-id>`,
    );
  }

  const raw = readJob(repoRoot, jobId);
  if (!raw) {
    throw new CrewCliError(
      "JOB_NOT_FOUND",
      `Job "${jobId}" not found.`,
      `Run \`${RUNNER_CMD} list\` to see available jobs.`,
    );
  }

  if (raw.remotePath !== null) {
    const sshCmd = buildSshCrewCommand({
      sshCommand: raw.machineTarget,
      remotePath: raw.remotePath,
      crewArgs: ["result", raw.id],
    });
    const res = runSsh(sshCmd, {
      code: "SSH_EXEC_FAILED",
      what: `reading result for job "${raw.id}"`,
      target: raw.machineTarget,
    });
    process.stdout.write(localizeNext(res.stdout.toString()));
    process.stderr.write(res.stderr);
    const code = res.exitCode;
    if (code === 0) warnAboutSize(repoRoot, raw);
    const verdict = code === 0 ? (res.stdout.toString().trim().split("\n", 1)[0] ?? "") : raw.verdict;
    syncRemoteJobStatus(repoRoot, { ...raw, costUsd: remoteFacts(raw, res.stderr.toString()).costUsd, verdict }, code);
    return code;
  }

  const job = syncJobLiveness(repoRoot, raw);

  if (job.status === "running") {
    throw new CrewCliError(
      "JOB_STILL_RUNNING",
      `Job "${job.id}" is still running.`,
      `Run \`${RUNNER_CMD} wait ${job.id}\` first.`,
      2,
    );
  }
  if (job.status === "canceled") {
    console.log("Status: CANCELED");
    console.log(`Job ${job.id} was canceled.`);
    return 4;
  }
  if (job.status === "error") {
    console.log("Status: ERROR");
    console.log(job.error?.message ?? job.resultText ?? "Job failed.");
    return 3;
  }

  // Beside the report, not in it. A job started from another machine is measured there.
  if (job.costUsd !== undefined) console.error(costLine(job.costUsd));
  if (job.machineTarget === "local") warnAboutSize(repoRoot, job);
  const text = (job.resultText ?? "").trim();
  const [firstLine = "", ...rest] = text.split("\n");
  const labelled = /^(Status|Verdict):\s*\S+/i.test(firstLine.replace(/[*`]/g, ""));
  console.log(labelled ? firstLine : `Status: ${job.status === "attention" ? "ATTENTION" : "DONE"}`);
  if (job.newApproach) console.log(`New approach: ${job.newApproach}`);
  const body = labelled ? rest.join("\n") : text;
  if (body) console.log(body);
  if (job.status === "attention") {
    console.log(`\nNext: ${formatContinueCmd(job)}`);
    return 5;
  }
  return 0;
}

/** What ssh itself exits with when it cannot connect or loses the connection. */
const SSH_LOST = 255;

interface RemoteJob {
  id: string;
  machineName: string;
  machineTarget: string;
  remotePath: string;
}

/** Calls a job off on its machine, started or not: "off", how it had already ended, or why it is not known to be off. */
function callOffThere(job: RemoteJob): "off" | { ended: string } | { failed: string } {
  const cmd = buildSshCrewCommand({ sshCommand: job.machineTarget, remotePath: job.remotePath, crewArgs: ["cancel", "--not-started", job.id] });
  try {
    // Short, since many callers stop a command after two minutes, and the start before it took most of that.
    const res = runSsh(cmd, { code: "SSH_START_FAILED", what: `calling off job "${job.id}"`, target: job.machineTarget }, { maxMs: 25_000 });
    if (res.exitCode === 0) return "off";
    const ended = /"code":"JOB_NOT_RUNNING".*\(?status:? \\?"?(done|error|canceled|attention)/.exec(res.stderr.toString())?.[1];
    if (ended === undefined) return { failed: res.stderr.toString().trim() || `exit ${res.exitCode}` };
    return ended === "canceled" ? "off" : { ended };
  } catch (err) {
    return { failed: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * A start whose answer never came may have started the job all the same, and nobody here would know its number. So it
 * is called off by the number it was given, and the error says what came of it.
 */
function callOff(job: RemoteJob, why: string): CrewCliError {
  const { id, machineName: on } = job;
  const seen = callOffThere(job);
  if (seen === "off") {
    return new CrewCliError("SSH_START_FAILED", `${why} The job was called off on "${on}", so nothing of it runs there.`, `Look at how busy ${on} is, then start the job again.`);
  }
  if ("ended" in seen) {
    return new CrewCliError("SSH_START_FAILED", `${why} The job had started all the same and has already ended on "${on}" (${id}, status: ${seen.ended}).`, `Look at what it did before you start it again: \`result ${id}\`, run in ${job.remotePath} on ${on}.`);
  }
  return new CrewCliError(
    "SSH_START_FAILED",
    `${why} It could not be called off either (${seen.failed}): if the start reached "${on}", the job runs there as ${id}.`,
    `Verify SSH connectivity (${job.machineTarget}) and that ${job.remotePath} exists on ${on}. When it answers, run this before you start the job again: ${RUNNER_CMD} cancel ${id} --on ${on}`,
  );
}

/** `cancel <id> --on <machine>`: for a job this machine has no record of, since its start gave no answer. */
function cancelOn(repoRoot: string, id: string, machineName: string): number {
  assertValidJobId(id);
  const config = readCrewConfig(repoRoot);
  const [machineTarget, remotePath] = [config.machines?.[machineName], config.paths?.[machineName]];
  if (!machineTarget || machineTarget === "local" || !remotePath) {
    throw new CrewCliError("UNKNOWN_MACHINE", `"${machineName}" is not another machine with a path in .claude/crew.json.`, `Use one of: ${Object.keys(config.paths ?? {}).join(", ") || "none"}.`);
  }
  const seen = callOffThere({ id, machineName, machineTarget, remotePath });
  if (seen !== "off" && "failed" in seen) {
    throw new CrewCliError("SSH_EXEC_FAILED", `"${machineName}" did not call job "${id}" off: ${seen.failed}`, `Do what that says, or verify SSH connectivity (${machineTarget}), then run it again.`);
  }
  console.log(seen === "off" ? `Job ${id} does not run on ${machineName}.` : `Job ${id} had already ended on ${machineName} (status: ${seen.ended}).`);
  return 0;
}

async function cmdCancel(repoRoot: string, args: string[]): Promise<number> {
  const { positionals, flags, help } = parseFlags(args, {
    booleanFlags: ["not-started"],
    valueFlags: ["on"],
    maxPositionals: 1,
    usage: `Run: ${RUNNER_CMD} cancel <job-id> [--on <machine>]`,
  });
  if (help) {
    printHelp();
    return 0;
  }

  const jobId = positionals[0];
  if (!jobId) {
    throw new CrewCliError(
      "MISSING_JOB_ID",
      "Missing required <job-id> argument.",
      `Run: ${RUNNER_CMD} cancel <job-id> [--on <machine>]`,
    );
  }

  const on = stringFlag(flags, "on");
  if (on !== undefined) return cancelOn(repoRoot, jobId, on);
  if (flags.has("not-started")) {
    // For a job whose start may still be on its way: the mark stays, so a start or a supervisor that comes later stops at it.
    ensureCrewDirs(repoRoot);
    writeFileSync(cancelMarkerPath(repoRoot, jobId), `${new Date().toISOString()}\n`, "utf8");
    const started = readJob(repoRoot, jobId);
    if (!started || (started.status === "running" && started.pid === null)) {
      console.log(`Called off job ${jobId}: it does not start.`);
      return 0;
    }
  }

  let raw = readJob(repoRoot, jobId);
  if (!raw) {
    throw new CrewCliError(
      "JOB_NOT_FOUND",
      `Job "${jobId}" not found.`,
      `Run \`${RUNNER_CMD} list\` to see available jobs.`,
    );
  }

  if (raw.remotePath !== null) {
    const sshCmd = buildSshCrewCommand({
      sshCommand: raw.machineTarget,
      remotePath: raw.remotePath,
      crewArgs: ["cancel", raw.id],
    });
    const res = runSsh(sshCmd, {
      code: "SSH_EXEC_FAILED",
      what: `canceling job "${raw.id}"`,
      target: raw.machineTarget,
    });
    process.stdout.write(localizeNext(res.stdout.toString()));
    process.stderr.write(res.stderr);
    const code = res.exitCode;
    if (code === 0) {
      writeJob(repoRoot, {
        ...raw,
        status: "canceled",
        end: new Date().toISOString(),
        exit: 143,
      });
    } else {
      const errLines = res.stderr.toString().trim().split(/\r?\n/).reverse();
      for (const line of errLines) {
        if (!line.trim().startsWith("{")) continue;
        try {
          const parsedErr: unknown = JSON.parse(line);
          if (
            typeof parsedErr === "object" &&
            parsedErr !== null &&
            "code" in parsedErr &&
            (parsedErr as { code?: unknown }).code === "JOB_NOT_RUNNING" &&
            "message" in parsedErr &&
            typeof (parsedErr as { message?: unknown }).message === "string"
          ) {
            const msg = (parsedErr as { message: string }).message;
            const m = /\(status:\s*(done|error|canceled|attention)\)|status\s+"(done|error|canceled|attention)"/.exec(
              msg,
            );
            const remoteStatus = (m?.[1] ?? m?.[2]) as JobStatus | undefined;
            if (remoteStatus) {
              syncRemoteJobStatus(repoRoot, raw, exitCodeForStatus(remoteStatus));
              break;
            }
          }
        } catch {
          // Non-JSON stderr line from SSH/remote
        }
      }
    }
    return code;
  }

  if (raw.status === "running" && raw.pid === null) {
    const pidDeadline = Date.now() + 2000;
    while (Date.now() < pidDeadline) {
      await Bun.sleep(25);
      const refreshed = readJob(repoRoot, jobId);
      if (!refreshed) break;
      raw = refreshed;
      if (raw.status !== "running" || raw.pid !== null) break;
    }
  }

  if (raw.status === "running" && raw.pid === null) {
    // The supervisor never recorded a pid (start was interrupted): nothing to kill, so mark it canceled.
    const latestRaw = readJob(repoRoot, raw.id);
    if (latestRaw && latestRaw.status === "running" && latestRaw.pid === null) {
      writeJob(repoRoot, { ...latestRaw, status: "canceled", end: new Date().toISOString(), exit: 143 });
      console.log(`Canceled job ${raw.id} (it had not started yet).`);
      return 0;
    }
    raw = latestRaw ?? raw;
  }

  if (raw.status !== "running" || raw.pid === null) {
    const job = syncJobLiveness(repoRoot, raw);
    throw new CrewCliError(
      "JOB_NOT_RUNNING",
      `Job "${job.id}" is not running (status: ${job.status}).`,
      `Run \`${RUNNER_CMD} status ${job.id}\` to inspect it.`,
    );
  }

  const pgidState = inspectJobPgid(raw.pid, raw.id);
  if (pgidState === "mismatch") {
    throw new CrewCliError(
      "PROCESS_MISMATCH",
      `Refusing to kill pid ${raw.pid}: process command line does not match job "${raw.id}".`,
      `Inspect \`ps -ww -p ${raw.pid} -o args=\` manually.`,
    );
  }
  if (pgidState === "exited") {
    const fresh = readJob(repoRoot, raw.id);
    if (fresh && fresh.status !== "running") {
      throw new CrewCliError(
        "JOB_NOT_RUNNING",
        `Job "${raw.id}" is not running (status: ${fresh.status}).`,
        `Run \`${RUNNER_CMD} status ${raw.id}\` to inspect it.`,
      );
    }
    const synced = syncJobLiveness(repoRoot, fresh ?? raw);
    throw new CrewCliError(
      "JOB_NOT_RUNNING",
      `Job "${raw.id}" is not running (status: ${synced.status}).`,
      `Run \`${RUNNER_CMD} status ${raw.id}\` to inspect it.`,
    );
  }
  const job = raw;
  const pid = job.pid;
  if (pid === null) {
    throw new CrewCliError(
      "JOB_NOT_RUNNING",
      `Job "${job.id}" has no recorded process.`,
      `Run \`${RUNNER_CMD} status ${job.id}\` to inspect it.`,
    );
  }

  // Written before the signal, so the supervisor reads its worker's death as this cancel (see cmdExec).
  const cancelMarker = cancelMarkerPath(repoRoot, job.id);
  writeFileSync(cancelMarker, `${new Date().toISOString()}\n`, "utf8");
  try {
    const code = await signalAndRecordCancel(repoRoot, job, pid);
    await stopLeftovers(new Set([job.id])); // what left the job's process group is not reached by the signal above
    return code;
  } finally {
    rmSync(cancelMarker, { force: true });
  }
}

async function signalAndRecordCancel(repoRoot: string, job: JobRecord, pid: number): Promise<number> {
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // already exited
    }
  }

  // Longer than the supervisor needs to stop what its worker left and write the log (leftovers.ts).
  const killDeadline = Date.now() + 4000;
  while (Date.now() < killDeadline && hasLiveProcessInPgid(pid)) {
    await Bun.sleep(50);
  }
  if (hasLiveProcessInPgid(pid)) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already exited
      }
    }
    const reapDeadline = Date.now() + 500;
    while (Date.now() < reapDeadline && hasLiveProcessInPgid(pid)) {
      await Bun.sleep(25);
    }
  }

  const latest = readJob(repoRoot, job.id);
  if (latest && latest.status !== "running") {
    if (latest.status === "canceled") {
      console.log(`Canceled job ${job.id} (pid ${job.pid}).`);
      return 0;
    }
    throw new CrewCliError(
      "JOB_NOT_RUNNING",
      `Job "${job.id}" already finished with status "${latest.status}" before cancel completed.`,
      `Run \`${RUNNER_CMD} status ${job.id}\` to inspect it.`,
    );
  }

  const canceled: JobRecord = {
    ...(latest ?? job),
    status: "canceled",
    end: new Date().toISOString(),
    exit: 143,
  };
  writeJob(repoRoot, canceled);
  console.log(`Canceled job ${job.id} (pid ${job.pid}).`);
  return 0;
}

function cmdList(repoRoot: string, args: string[]): number {
  const { help } = parseFlags(args, {
    maxPositionals: 0,
    usage: `Run: ${RUNNER_CMD} list`,
  });
  if (help) {
    printHelp();
    return 0;
  }

  const jobs = listJobs(repoRoot).map((j) =>
    j.remotePath !== null ? refreshRemoteJob(repoRoot, j) : syncJobLiveness(repoRoot, j),
  );
  if (jobs.length === 0) {
    console.log("No crew jobs recorded.");
    return 0;
  }
  for (const job of jobs) {
    const branch = job.branch ? ` branch=${job.branch}` : "";
    console.log(`${job.id}\t${job.status}\t${job.role}\t${job.machine}${branch}`);
  }
  return 0;
}

async function cmdClean(repoRoot: string, args: string[]): Promise<number> {
  const { help } = parseFlags(args, {
    maxPositionals: 0,
    usage: `Run: ${RUNNER_CMD} clean`,
  });
  if (help) {
    printHelp();
    return 0;
  }

  const { rebuilt } = readCrewConfig(repoRoot);
  // Same lock as `start`: a worktree that start just handed out must not be removed under its new job,
  // and job statuses are read inside the lock so liveness is current when clean decides.
  const runClean = (): CleanResult =>
    cleanFinishedWorktrees(
      repoRoot,
      listJobs(repoRoot).map((j) => syncJobLiveness(repoRoot, j)),
      (job) => job.status === "running",
      rebuilt,
    );
  let crewDirsSafe = true;
  try {
    ensureCrewDirs(repoRoot);
  } catch (err) {
    // A symlinked .crew or .crew/worktrees cannot be locked safely, but clean still has to run so it can
    // report that it keeps everything (nothing outside the real .crew/worktrees is ever removed).
    if (!(err instanceof CrewCliError && err.code === "WORKTREE_OUTSIDE_CREW")) throw err;
    crewDirsSafe = false;
  }
  const ended = listJobs(repoRoot).filter((j) => j.remotePath === null && syncJobLiveness(repoRoot, j).status !== "running");
  const stopped = await stopLeftovers(new Set(ended.map((j) => j.id)));
  if (stopped > 0) console.log(`Stopped ${stopped} process(es) that finished jobs had left running.`);
  const result = crewDirsSafe ? withStartLock(repoRoot, runClean) : runClean();
  console.log(`Removed ${result.removed.length} worktree(s); kept ${result.kept.length}.`);
  for (const wt of result.removed) {
    console.log(`- removed: ${wt}`);
  }
  for (const item of result.kept) {
    console.log(`- kept: ${item.worktree} (${item.reason})`);
  }
  return 0;
}

function printHelp(): void {
  console.log(`Usage: ${RUNNER_CMD} <command>

Commands:
  start --role <role> --brief <file> [--branch <name>] [--continue <job-id>] [--timeout <dur>] [--local] [--paths <a,b>] [--without-skill <name>] [--design <path[#frame]>] [--no-design "<reason>"] [--new-approach "<what changed>"] [--of <branch>] [--base <branch>] [--owner-ok "<the owner's words>"] [--queue]
  wait <job-id> [--timeout 10m]
  status [job-id]
  result <job-id>
  cancel <job-id> [--on <machine>]
  list
  clean
  ${RUN_USAGE}
  ${MERGE_USAGE}
  ${WAIVE_USAGE}
  ${CI_USAGE}
  ${SKILLS_USAGE}
  ${RESULTS_USAGE}
  ${PIPELINE_USAGE}
  ${QUEUE_USAGE}

run starts a job, waits for it and prints its report from the Status line (exit codes as wait).
start and run refuse a review of a change over maxChangedLines without --owner-ok, and a job on a machine that already
runs maxJobs (--queue waits for a place); both are set in .claude/crew.json.
merge-when-green waits for a pull request's checks and merges only when every --require check passed
and that head has a reviewer's PASS and, for a changed screen where .claude/crew.json has "design" settings,
a design-check PASS.
waive records the human's instruction to skip one gate for one head: a comment with their words, and a label.
ci says why CI is red for a pull request, commit or branch.
skills finds an installed skill, shows what a job would get, and reports broken or unused ones.
results shows what each merged pull request took, by setup; results add records a mistake found later or a subagent's round.
pipeline says where every piece of work is; --json gives the whole timeline.
queue is the one list of what goes into test; next brings the next reviewed drafts up to date and marks them ready.`);
}

/** Commands that only talk to GitHub: they need no crew repository around them. */
async function runGithubCommand(command: string, rest: string[]): Promise<number | "help" | null> {
  if (command === "merge-when-green") return cmdMergeWhenGreen(rest);
  if (command === "waive") return cmdWaive(rest);
  if (command === "ci") return cmdCi(rest);
  return null;
}

function helpOr(outcome: number | "help"): number {
  if (outcome !== "help") return outcome;
  printHelp();
  return 0;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const command = argv[0];
  const rest = argv.slice(1);

  if (!command || command === "--help" || command === "-h") {
    printHelp();
    return command ? 0 : 1;
  }

  const knownCommands = new Set([
    "start",
    "_exec",
    "wait",
    "status",
    "result",
    "cancel",
    "list",
    "clean",
    "run",
    "merge-when-green",
    "waive",
    "ci",
    "skills",
    "results",
    "pipeline",
    "queue",
  ]);
  if (!knownCommands.has(command)) {
    throw new CrewCliError(
      "UNKNOWN_COMMAND",
      `Unknown command "${command}".`,
      `Run \`${RUNNER_CMD} --help\` for supported commands.`,
    );
  }

  if (rest.includes("--help") || rest.includes("-h")) {
    printHelp();
    return 0;
  }

  const github = await runGithubCommand(command, rest);
  if (github !== null) return helpOr(github);

  if (command === "skills") return cmdSkills(rest);

  const repoRoot = getRepoRoot(process.cwd());
  switch (command) {
    case "run":
      return helpOr(await cmdRun(rest));
    case "start":
      return await cmdStart(repoRoot, rest);
    case "_exec":
      return await cmdExec(repoRoot, rest);
    case "wait":
      return await cmdWait(repoRoot, rest);
    case "status":
      return cmdStatus(repoRoot, rest);
    case "result":
      return cmdResult(repoRoot, rest);
    case "cancel":
      return await cmdCancel(repoRoot, rest);
    case "list":
      return cmdList(repoRoot, rest);
    case "clean":
      return cmdClean(repoRoot, rest);
    case "results":
      return cmdResults(repoRoot, rest);
    case "pipeline":
      return await cmdPipeline(repoRoot, rest);
    case "queue":
      return await cmdQueue(repoRoot, rest, { withLock, startOf, isSameProcess });
    default:
      throw new CrewCliError(
        "UNKNOWN_COMMAND",
        `Unknown command "${command}".`,
        `Run \`${RUNNER_CMD} --help\` for supported commands.`,
      );
  }
}

if (import.meta.main) {
  try {
    const code = await main();
    process.exit(code);
  } catch (err) {
    if (err instanceof CrewCliError) {
      console.error(JSON.stringify(err.toPayload()));
      process.exit(err.exitCode);
    }
    const msg = err instanceof Error ? err.message : String(err);
    console.error(
      JSON.stringify({
        code: "INTERNAL_ERROR",
        message: msg,
        fix: `Re-run with \`${RUNNER_CMD} --help\` or inspect .crew/logs/.`,
      }),
    );
    process.exit(1);
  }
}
