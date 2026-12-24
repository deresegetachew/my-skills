import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { CrewConfig, JobRecord, PipelineSettings, QueueSettings, RoleConfig, UsageRecord } from "./types.ts";
import { parseDesign } from "./design_first.ts";
import { parseLimits } from "./limits.ts";
import { parseSkillRoutes } from "./skills.ts";
import { CrewCliError } from "./types.ts";

export function crewDir(repoRoot: string): string {
  return join(repoRoot, ".crew");
}

export function jobsDir(repoRoot: string): string {
  return join(crewDir(repoRoot), "jobs");
}

export function logsDir(repoRoot: string): string {
  return join(crewDir(repoRoot), "logs");
}

export function worktreesDir(repoRoot: string): string {
  return join(crewDir(repoRoot), "worktrees");
}

export function usageFile(repoRoot: string): string {
  return join(crewDir(repoRoot), "usage.jsonl");
}

function assertSafeCrewDirPath(dirPath: string): void {
  let st;
  try {
    st = lstatSync(dirPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return;
    throw err;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new CrewCliError(
      "WORKTREE_OUTSIDE_CREW",
      `Refusing to use non-directory or symlinked crew path: ${dirPath}`,
      "Ensure .crew/ and .crew/worktrees/ are real directories inside the repository, not symlinks.",
    );
  }
}

export function ensureCrewDirs(repoRoot: string): void {
  assertSafeCrewDirPath(crewDir(repoRoot));
  for (const dir of [jobsDir(repoRoot), logsDir(repoRoot), worktreesDir(repoRoot)]) {
    assertSafeCrewDirPath(dir);
    mkdirSync(dir, { recursive: true });
  }
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** When a process started, in seconds; 0 when it is gone or `ps` cannot say. */
export function startOf(pid: number): number {
  try {
    const ps = Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(pid)], { stdout: "pipe", stderr: "ignore", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
    return (Date.parse(`${ps.stdout.toString().trim()} UTC`) || 0) / 1000;
  } catch {
    return 0; // no `ps` here
  }
}

/** Whether a process that was written down still runs, and is not a later one with its number. */
export function isSameProcess({ pid, started }: { pid: number; started: number }): boolean {
  if (!isPidAlive(pid)) return false;
  const now = started > 0 ? startOf(pid) : 0;
  return now === 0 || Math.abs(now - started) < 10; // Linux counts it from the boot time, which can shift a little
}

const JOB_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

export function isValidJobId(jobId: string): boolean {
  return JOB_ID_PATTERN.test(jobId);
}

export function assertValidJobId(jobId: string): void {
  if (!isValidJobId(jobId)) {
    throw new CrewCliError(
      "INVALID_JOB_ID",
      `Invalid job id "${jobId}".`,
      "Job ids contain only letters, digits, '_' and '-'. Run `list` to see recorded jobs.",
    );
  }
}

export function jobFilePath(repoRoot: string, jobId: string): string {
  assertValidJobId(jobId);
  return join(jobsDir(repoRoot), `${jobId}.json`);
}

/**
 * A file `cancel` writes before it signals a job. The supervisor can see its worker die before its own signal
 * handler has run, so it reads this file to know the stop was a cancel and not a worker failure.
 */
export function cancelMarkerPath(repoRoot: string, jobId: string): string {
  assertValidJobId(jobId);
  return join(jobsDir(repoRoot), `${jobId}.cancel`);
}

export function writeJob(repoRoot: string, job: JobRecord): void {
  ensureCrewDirs(repoRoot);
  const target = jobFilePath(repoRoot, job.id);
  const tmp = `${target}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  writeFileSync(tmp, JSON.stringify(job, null, 2) + "\n", "utf8");
  renameSync(tmp, target);
}

export function readJob(repoRoot: string, jobId: string): JobRecord | null {
  const target = jobFilePath(repoRoot, jobId);
  if (!existsSync(target)) return null;
  try {
    const raw = readFileSync(target, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    return parsed as JobRecord;
  } catch {
    return null;
  }
}

export function listJobs(repoRoot: string): JobRecord[] {
  const dir = jobsDir(repoRoot);
  if (!existsSync(dir)) return [];
  const jobs: JobRecord[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json") || name.includes(".tmp.")) continue;
    const id = name.slice(0, -".json".length);
    if (!isValidJobId(id)) continue;
    const job = readJob(repoRoot, id);
    if (job) jobs.push(job);
  }
  jobs.sort((a, b) => String(b.start).localeCompare(String(a.start))); // a damaged record may have none
  return jobs;
}

export function appendUsage(repoRoot: string, record: UsageRecord): void {
  ensureCrewDirs(repoRoot);
  appendFileSync(usageFile(repoRoot), JSON.stringify(record) + "\n", "utf8");
}

export function generateJobId(role: string): string {
  const now = new Date();
  const pad = (n: number, len = 2): string => String(n).padStart(len, "0");
  const stamp =
    `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-` +
    `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  const hex = randomBytes(2).toString("hex");
  const safeRole = role.replace(/[^a-zA-Z0-9_-]/g, "-");
  return `${safeRole}-${stamp}-${hex}`;
}

export function parseDurationMs(raw: string): number | null {
  const trimmed = raw.trim();
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/.exec(trimmed);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 0) return null;
  const unit = match[2] ?? "s";
  switch (unit) {
    case "ms":
      return Math.round(value);
    case "s":
      return Math.round(value * 1000);
    case "m":
      return Math.round(value * 60_000);
    case "h":
      return Math.round(value * 3_600_000);
    default:
      return null;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readCrewConfig(repoRoot: string): CrewConfig {
  const cfgPath = join(repoRoot, ".claude", "crew.json");
  if (!existsSync(cfgPath)) {
    throw new CrewCliError(
      "CONFIG_MISSING",
      `Missing crew config at ${cfgPath}.`,
      "Copy claude-agent-crew/crew.example.json to .claude/crew.json and configure roles and machines.",
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(cfgPath, "utf8"));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new CrewCliError(
      "CONFIG_INVALID",
      `Invalid JSON in ${cfgPath}: ${msg}`,
      `Fix the JSON syntax in ${cfgPath}.`,
    );
  }

  if (!isPlainObject(parsed) || !isPlainObject(parsed.roles)) {
    throw new CrewCliError(
      "CONFIG_INVALID",
      `Invalid ${cfgPath}: expected a top-level "roles" object.`,
      `Ensure ${cfgPath} has a "roles" object mapping role names to { worker, model, machine }.`,
    );
  }

  const roles: Record<string, RoleConfig> = {};
  for (const [roleName, rawRole] of Object.entries(parsed.roles)) {
    if (!isPlainObject(rawRole) || typeof rawRole.worker !== "string" || !rawRole.worker.trim()) {
      throw new CrewCliError(
        "CONFIG_INVALID",
        `Role "${roleName}" in ${cfgPath} must specify a string "worker".`,
        `Set "worker" (for example "agy") on role "${roleName}" in ${cfgPath}.`,
      );
    }
    roles[roleName] = {
      worker: rawRole.worker.trim(),
      model: typeof rawRole.model === "string" ? rawRole.model.trim() : undefined,
      machine: typeof rawRole.machine === "string" ? rawRole.machine.trim() : undefined,
      agent: typeof rawRole.agent === "string" && rawRole.agent.trim() !== "" ? rawRole.agent.trim() : undefined,
      maxTurns: positiveNumber(rawRole.maxTurns, "maxTurns", roleName, cfgPath, true),
      maxBudgetUsd: positiveNumber(rawRole.maxBudgetUsd, "maxBudgetUsd", roleName, cfgPath, false),
    };
  }

  const machines: Record<string, string> = {};
  if (isPlainObject(parsed.machines)) {
    for (const [k, v] of Object.entries(parsed.machines)) {
      if (typeof v === "string") machines[k] = v.trim();
    }
  }

  const paths: Record<string, string> = {};
  if (isPlainObject(parsed.paths)) {
    for (const [k, v] of Object.entries(parsed.paths)) {
      if (typeof v === "string") paths[k] = v.trim();
    }
  }

  return { roles, machines, paths, skillRoutes: parseSkillRoutes(parsed.skillRoutes, cfgPath), design: parseDesign(parsed.design, cfgPath), limits: parseLimits(parsed, machines, cfgPath), pipeline: parsePipeline(parsed.pipeline, cfgPath), queue: parseQueue(parsed.queue, cfgPath) };
}

function parsePipeline(raw: unknown, cfgPath: string): PipelineSettings {
  const given = isPlainObject(raw) ? raw : raw === undefined ? {} : { days: 0 };
  const { tests = "ci.yml", deploy = "deploy.yml", testJobs = null, days = 7 } = given;
  const isFile = (v: unknown): v is string | null => v === null || (typeof v === "string" && v.trim() !== "");
  const words = testJobs === null || (Array.isArray(testJobs) && testJobs.length > 0 && testJobs.every((w) => typeof w === "string" && w.trim() !== ""));
  if (isFile(tests) && isFile(deploy) && words && typeof days === "number" && Number.isInteger(days) && days > 0) return { tests, deploy, testJobs, days };
  throw new CrewCliError("CONFIG_INVALID", `${cfgPath}: "pipeline" is not usable.`, 'Write "pipeline": { "tests": "ci.yml", "deploy": "deploy.yml", "testJobs": ["test"], "days": 7 }, with null for a workflow the project does not have, or remove it.');
}

function parseQueue(raw: unknown, cfgPath: string): QueueSettings | undefined {
  if (raw === undefined) return undefined;
  const { required, inTest = 2 } = isPlainObject(raw) ? raw : {};
  const names = Array.isArray(required) && required.length > 0 && required.every((n) => typeof n === "string" && n.trim() !== "");
  if (names && typeof inTest === "number" && Number.isInteger(inTest) && inTest > 0) return { required, inTest };
  throw new CrewCliError("CONFIG_INVALID", `${cfgPath}: "queue" is not usable.`, 'Write "queue": { "required": ["CI / build"], "inTest": 2 }, or remove it.');
}

/** An optional positive number (a whole number when `integer`) from a role's config; anything else is refused. */
function positiveNumber(
  value: unknown,
  field: string,
  roleName: string,
  cfgPath: string,
  integer: boolean,
): number | undefined {
  if (value === undefined) return undefined;
  const ok = typeof value === "number" && Number.isFinite(value) && value > 0 && (!integer || Number.isInteger(value));
  if (!ok) {
    throw new CrewCliError(
      "CONFIG_INVALID",
      `Role "${roleName}" in ${cfgPath} has an invalid "${field}": ${JSON.stringify(value)}.`,
      `Set "${field}" on role "${roleName}" in ${cfgPath} to a ${integer ? "whole number" : "number"} above 0, or remove it.`,
    );
  }
  return value;
}
