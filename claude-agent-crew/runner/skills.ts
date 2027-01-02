// The skill router: which skills a job gets (code picks, by role and paths), whether each can be read before any
// token is spent, how the worker is told, and which of them it opened.

import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { CREW_TS } from "./cli.ts";
import { canonicalizePath, isDesignCheck, remoteDefaultBranch, runGit, type WorktreeAssignment } from "./git.ts";
import { CrewCliError, type JobSkill, type JobSkills, type SkillRoute } from "./types.ts";

const SUBMODULE_TIMEOUT_MS = 120_000;
/** Whole paths: the worker runs it in its own worktree, where bun may not be on PATH. */
const FIND_CMD = `'${process.execPath}' '${CREW_TS}' skills find`;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `skillRoutes` from crew.json. Absent means the router is off and jobs run as they did without it. */
export function parseSkillRoutes(raw: unknown, cfgPath: string): SkillRoute[] | undefined {
  if (raw === undefined) return undefined;
  const refuse = (what: string): never => {
    throw new CrewCliError(
      "CONFIG_INVALID",
      `"skillRoutes" in ${cfgPath}: ${what}.`,
      'Write a list such as [{ "roles": ["builder"], "paths": ["apps/api/**"], "skills": ["api-style"] }]; roles and paths may be left out.',
    );
  };
  if (!Array.isArray(raw)) return refuse("it must be a list");
  return raw.map((route: unknown, i) => {
    if (!isRecord(route)) return refuse(`route ${i + 1} must be an object`);
    const list = (key: string): string[] | undefined => {
      const value = route[key];
      if (value === undefined) return undefined;
      const items = Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim() !== "") : [];
      if (!Array.isArray(value) || items.length === 0 || items.length !== value.length) {
        return refuse(`"${key}" in route ${i + 1} must be a list of names`);
      }
      return items;
    };
    const unknown = Object.keys(route).find((k) => !["roles", "paths", "skills"].includes(k));
    if (unknown) return refuse(`route ${i + 1} has an unknown key "${unknown}"`);
    const skills = list("skills") ?? refuse(`route ${i + 1} names no "skills"`);
    if (skills.some((s) => isAbsolute(s) || s.split("/").includes(".."))) {
      return refuse(`route ${i + 1} names a skill outside the repo`);
    }
    return { skills, roles: list("roles"), paths: list("paths") };
  });
}

/** A glob without a `/` matches the file name in any folder. */
export function globMatches(glob: string, path: string): boolean {
  return new Bun.Glob(glob.includes("/") ? glob.replace(/^\//, "") : `**/${glob}`).match(path);
}

/** The skills the routes give this role and these paths, in the order of the routes, each with the reason. */
export function routeSkills(routes: SkillRoute[], roles: string[], paths: string[]): Array<{ name: string; why: string }> {
  const picked = new Map<string, string>();
  for (const route of routes) {
    const role = route.roles ? roles.find((r) => route.roles?.some((g) => globMatches(g, r))) : undefined;
    if (route.roles && role === undefined) continue;
    const path = route.paths ? paths.find((p) => route.paths?.some((g) => globMatches(g, p))) : undefined;
    if (route.paths && path === undefined) continue;
    const why = [role && `role ${role}`, path && `path ${path}`].filter(Boolean).join(", ") || "every job";
    for (const name of route.skills) if (!picked.has(name)) picked.set(name, why);
  }
  return [...picked].map(([name, why]) => ({ name, why }));
}

/** Files the branch changed since it left the default branch; empty when there is none to compare with. */
function changedFiles(worktree: string): string[] {
  const remote = runGit(worktree, ["remote", "get-url", "origin"]).exitCode === 0;
  const bases = [...(remote ? [`refs/remotes/origin/${remoteDefaultBranch(worktree, "origin")}`] : []), "refs/heads/main", "refs/heads/master"];
  const base = bases.find((ref) => runGit(worktree, ["rev-parse", "--verify", "--quiet", ref]).exitCode === 0);
  if (!base) return [];
  const diff = runGit(worktree, ["diff", "--name-only", "-z", `${base}...HEAD`]);
  return diff.exitCode === 0 ? diff.stdout.split("\0").filter(Boolean) : [];
}

/** Words in the brief that hold a "/" and start at a file or folder of the repo; the file itself may be new. */
export function pathsInBrief(repoRoot: string, worktree: string, brief: string): string[] {
  const words = brief
    .replaceAll(`${worktree}/`, "")
    .replaceAll(`${repoRoot}/`, "")
    .replace(/\bhttps?:\/\/\S+/g, " ")
    .split(/[\s`'"<>|,]+|\]\(/)
    .map((w) => w.replace(/^[([{*_]+|^\.\//g, "").replace(/:\d.*$/, "").replace(/[)\]}*_.:;!?]+$/, ""))
    .filter((w) => /^[^/]+\//.test(w) && !w.startsWith("..") && existsSync(join(worktree, w.split("/")[0] ?? "")));
  return [...new Set(words)];
}

/** A folder or a glob stands for the files it holds; anything else stays as it is written. */
function expand(worktree: string, paths: string[]): string[] {
  return paths.flatMap((p) => {
    const files = runGit(worktree, ["ls-files", "-z", "--", p]);
    const found = files.exitCode === 0 ? files.stdout.split("\0").filter(Boolean) : [];
    return found.length > 0 ? found : [p];
  });
}

/** The paths a job concerns: `--paths` alone when given, else the branch's changed files plus those the brief names. */
export function jobPaths(repoRoot: string, worktree: string, brief: string, told: string[]): string[] {
  const paths = told.length > 0 ? expand(worktree, told) : [...changedFiles(worktree), ...expand(worktree, pathsInBrief(repoRoot, worktree, brief))];
  return [...new Set(paths)];
}

export function claudeDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || join(process.env.HOME ?? homedir(), ".claude");
}

function linkExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** Where a routed skill lives: a path in the repo when it has a "/", else the project's skills, else the user's own. */
export function skillDir(worktree: string, name: string): string {
  if (name.includes("/")) return join(worktree, name);
  const project = join(worktree, ".claude", "skills", name);
  const own = join(claudeDir(), "skills", name);
  // A broken link in the project is an error to report, not a reason to use another copy.
  return linkExists(project) || !linkExists(own) ? project : own;
}

/** The git tree id of the skill's folder: the same id is the same content. Null when git does not track it. */
export function skillVersion(dir: string): string | null {
  const real = realpathSync(dir);
  const tree = runGit(real, ["rev-parse", "--verify", "--quiet", "HEAD:./"]);
  if (tree.exitCode !== 0) return null;
  const changed = runGit(real, ["--no-optional-locks", "status", "--porcelain", "--", "."]).stdout !== "";
  return tree.stdout.slice(0, 12) + (changed ? "-changed" : "");
}

export function readableSkill(worktree: string, name: string, why: string, dir = skillDir(worktree, name)): JobSkill {
  const path = join(dir, "SKILL.md");
  try {
    readFileSync(path);
  } catch (err) {
    const target = canonicalizePath(path);
    const link = target === canonicalizePath(worktree) + path.slice(worktree.length) ? "" : ` (it links to ${target})`;
    throw new CrewCliError(
      "SKILL_UNREADABLE",
      `The job needs the skill "${name}" (${why}), but ${path} cannot be read${link}: ${err instanceof Error ? err.message : String(err)}`,
      `Restore the skill or its link on the branch the job starts from, or change "skillRoutes" in .claude/crew.json.`,
    );
  }
  return { name: basename(name), path, version: skillVersion(dir), why };
}

interface Submodule {
  name: string;
  path: string;
}

function listSubmodules(worktree: string): Submodule[] {
  if (!existsSync(join(worktree, ".gitmodules"))) return [];
  const out = runGit(worktree, ["config", "-z", "-f", ".gitmodules", "--get-regexp", "^submodule\\..*\\.path$"]).stdout;
  return out.split("\0").flatMap((entry) => {
    const m = /^submodule\.(.*)\.path\n(.+)$/s.exec(entry);
    return m?.[1] && m[2] ? [{ name: m[1], path: m[2] }] : [];
  });
}

/** Initialises the submodules the project's skills link into: git leaves them empty in a new worktree. */
function initSkillSubmodules(worktree: string, routed: string[]): void {
  const missing = listSubmodules(worktree).filter((s) => !existsSync(join(worktree, s.path, ".git")));
  if (missing.length === 0) return;
  const skills = join(worktree, ".claude", "skills");
  const entries = existsSync(skills) ? readdirSync(skills).map((n) => join(skills, n)) : [];
  const targets = [skills, ...entries, ...routed.map((n) => skillDir(worktree, n))].map((p) => `${canonicalizePath(p)}/`);
  for (const sub of missing) {
    if (!targets.some((t) => t.startsWith(`${join(canonicalizePath(worktree), sub.path)}/`))) continue;
    // Objects the main checkout already has are copied from it, so the start does not wait for a full clone.
    const local = join(runGit(worktree, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).stdout, "modules", sub.name);
    const args = ["submodule", "update", "--init", ...(existsSync(local) ? ["--reference", local, "--dissociate"] : []), "--", sub.path];
    const proc = Bun.spawnSync(["git", ...args], {
      cwd: worktree,
      stdout: "pipe",
      stderr: "pipe",
      timeout: SUBMODULE_TIMEOUT_MS,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    if (proc.exitCode === 0) continue;
    throw new CrewCliError(
      "SUBMODULE_INIT_FAILED",
      `The project's skills link into the submodule "${sub.path}", which could not be initialised in the job's worktree: ${proc.stderr.toString().trim() || "git gave no reason (timed out?)"}`,
      `Check your access to it with \`git -C ${dirname(dirname(dirname(worktree)))} submodule update --init -- ${sub.path}\`, then start the job again.`,
    );
  }
}

/** Runs the checks of a start; when they refuse, what it had just made is removed: nobody has worked in it yet. */
export function undoOnRefusal<T>(repoRoot: string, made: WorktreeAssignment, check: () => T): T {
  try {
    return check();
  } catch (err) {
    if (!made.reused) {
      runGit(repoRoot, ["worktree", "remove", "--force", "--", made.worktree]);
      if (made.createdBranch && made.branch) runGit(repoRoot, ["branch", "-D", "--", made.branch]);
    }
    throw err;
  }
}

export interface SkillRequest {
  repoRoot: string;
  worktree: string;
  routes: SkillRoute[] | undefined;
  /** The role's name and the agent it runs: a route for either applies. */
  roles: string[];
  brief: string;
  paths: string[];
  without: string[];
  /** The design rule also reads --paths, so without routes the flag is still of use. */
  designOn: boolean;
}

/**
 * The skills a job gets by the routes. What a design check does stands in one place, the crew's own `design-check/`: a
 * project's skill of that name is for whoever builds, so a check never gets it.
 */
export function pickSkills(o: { routes: SkillRoute[] | undefined; roles: string[]; designOn: boolean }, paths: () => string[]): Array<{ name: string; why: string; dir?: string }> {
  const routed = o.routes ? routeSkills(o.routes, o.roles, paths()) : [];
  if (!o.designOn || !isDesignCheck(o.roles)) return routed;
  const own = { name: "design-check", why: "the crew's own check", dir: join(import.meta.dir, "..", "design-check") };
  return [own, ...routed.filter((s) => basename(s.name) !== own.name)];
}

/** Picks a job's skills and checks each can be read. Undefined when the router is off. */
export function assignSkills(o: SkillRequest): JobSkills | undefined {
  const picked = pickSkills(o, () => jobPaths(o.repoRoot, o.worktree, o.brief, o.paths));
  if (!o.routes && picked.length === 0) {
    if ((o.paths.length === 0 || o.designOn) && o.without.length === 0) return undefined;
    throw new CrewCliError(
      "NO_SKILL_ROUTES",
      "--paths and --without-skill choose between skill routes, and .claude/crew.json has none.",
      'Add "skillRoutes" to .claude/crew.json, or leave the flags out.',
    );
  }
  const names = picked.map((s) => basename(s.name));
  const typo = o.without.find((name) => !names.includes(name));
  if (typo !== undefined) {
    throw new CrewCliError(
      "SKILL_NOT_ROUTED",
      `--without-skill ${typo}: this job would not get that skill anyway.`,
      `Name one it gets: ${names.join(", ") || "none"}.`,
    );
  }
  const kept = picked.filter((s) => !o.without.includes(basename(s.name)));
  initSkillSubmodules(o.worktree, kept.filter((s) => !s.dir).map((s) => s.name));
  return { given: kept.map((s) => readableSkill(o.worktree, s.name, s.why, s.dir)), without: o.without, opened: null };
}

/** The line `start` prints. */
export function describeSkills(skills: JobSkills): string {
  const given = skills.given.map((s) => `${s.name}@${s.version ?? "untracked"} (${s.why})`).join("; ");
  const off = skills.without.length > 0 ? ` | without ${skills.without.join(", ")}` : "";
  return `Skills: ${given || "none routed to this job"}${off}`;
}

/** The brief with the job's skills named above it: files to read, not pasted text. */
export function briefWithSkills(brief: string, skills: JobSkills | undefined): string {
  if (!skills) return brief;
  const files = skills.given.map((s) => `- ${s.path}\n`).join("");
  const read = files
    ? `Read these files in full first. They hold the rules for this job; where one points at another file your task needs, read that too.\n${files}`
    : "";
  return `${read}If the task needs a skill beyond that, find it with \`${FIND_CMD} <words>\` and read the one file that fits; no other list is complete.\n\n${brief}`;
}

function toolCalls(transcript: string): Array<{ id: string; name: string; input: Record<string, unknown> }> {
  const calls: Array<{ id: string; name: string; input: Record<string, unknown> }> = [];
  const failed = new Set<string>();
  for (const line of transcript.split("\n")) {
    if (!line.includes("tool_use")) continue; // also in every tool_result's "tool_use_id"
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const message = isRecord(entry) ? entry.message : null;
    const content = isRecord(message) && Array.isArray(message.content) ? (message.content as unknown[]) : [];
    for (const part of content) {
      if (!isRecord(part)) continue;
      if (part.type === "tool_use" && isRecord(part.input)) calls.push({ id: String(part.id), name: String(part.name), input: part.input });
      if (part.type === "tool_result" && part.is_error === true) failed.add(String(part.tool_use_id));
    }
  }
  return calls.filter((c) => !failed.has(c.id));
}

function canonicalSkillFile(path: string, worktree: string): string {
  const home = path.replace(/^(~|\$HOME|\$\{HOME\})(?=\/)/, process.env.HOME ?? homedir());
  return canonicalizePath(isAbsolute(home) ? home : join(worktree, home));
}

/** The transcript Claude Code kept of a session on this machine, one JSON object a line. Null when there is none to read. */
export function readTranscript(sessionId: string | null): string | null {
  if (!sessionId) return null;
  try {
    const projects = join(claudeDir(), "projects");
    const folder = readdirSync(projects).find((d) => existsSync(join(projects, d, `${sessionId}.jsonl`)));
    return folder === undefined ? null : readFileSync(join(projects, folder, `${sessionId}.jsonl`), "utf8");
  } catch {
    return null;
  }
}

/**
 * The skills a finished claude job opened (its SKILL.md read by Read, Bash or the Skill tool, without an error), from
 * the session's transcript: the ones it was given and any it found itself. Null when there is no transcript to read.
 */
export function openedSkills(sessionId: string | null, worktree: string, given: JobSkill[]): string[] | null {
  const transcript = readTranscript(sessionId);
  if (transcript === null) return null;
  try {
    const files = given.map((s) => ({ name: s.name, file: canonicalizePath(s.path) }));
    const opened = new Set<string>();
    for (const call of toolCalls(transcript)) {
      if (call.name === "Skill") {
        opened.add(String(call.input.skill));
        continue;
      }
      if (call.name !== "Read" && call.name !== "Bash") continue;
      const text = String(call.name === "Read" ? call.input.file_path : call.input.command);
      const paths = call.name === "Read" ? [text] : text.split(/[\s'"`;|&<>()]+/);
      for (const path of paths.filter((p) => basename(p) === "SKILL.md")) {
        const file = canonicalSkillFile(path, worktree);
        opened.add(files.find((f) => f.file === file)?.name ?? basename(dirname(file)));
      }
    }
    return [...opened];
  } catch {
    return null;
  }
}

/** Why git would lose something if this worktree's submodules went with it, or null. */
export function submoduleBlocker(worktree: string): string | null {
  for (const sub of listSubmodules(worktree)) {
    const dir = join(worktree, sub.path);
    if (!existsSync(join(dir, ".git"))) continue;
    const files = runGit(dir, ["status", "--porcelain", "--ignored"]);
    if (files.exitCode !== 0 || files.stdout !== "") return `submodule ${sub.path} holds files that removal would delete`;
    const commits = runGit(dir, ["rev-list", "--max-count=1", "--all", "--not", "--remotes", "HEAD"]);
    if (commits.exitCode !== 0 || commits.stdout !== "") return `submodule ${sub.path} holds commits its remote does not have`;
  }
  return null;
}

/** True when the worktree has an initialised submodule: git then only removes it with --force. */
export function hasSubmodule(worktree: string): boolean {
  return listSubmodules(worktree).some((s) => existsSync(join(worktree, s.path, ".git")));
}
