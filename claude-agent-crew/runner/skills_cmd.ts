// `crew skills find | list | check | usage`: which installed skill fits, what a job would get, what is wrong with the
// project's skills, and which ones jobs really open. Everything is read from local files.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { RUNNER_CMD, listFlag, parseFlags, stringFlag } from "./cli.ts";
import { canonicalizePath, getRepoRoot } from "./git.ts";
import { claudeDir, globMatches, jobPaths, readableSkill, routeSkills, skillDir } from "./skills.ts";
import { crewDir, readCrewConfig } from "./store.ts";
import { CrewCliError, type UsageRecord } from "./types.ts";

export const SKILLS_USAGE = "skills find <words> | skills list --role <role> [--paths <a,b>] [--brief <file>] | skills check | skills usage";

const FIND_LIMIT = 5;
/** Every listed description is paid for in every session; about 100 tokens is a good size, twice that is reported. */
const DESCRIPTION_TOKENS = 200;
const BODY_LINES = 500;

interface Installed {
  name: string;
  file: string;
  /** In the project or among the user's own skills, not synced or from a plugin. */
  own: boolean;
  description: string;
  lines: number;
  readable: boolean;
}

function folders(dir: string): string[] {
  try {
    return readdirSync(dir).filter((n) => !n.startsWith(".")).sort().map((n) => join(dir, n));
  } catch {
    return [];
  }
}

/** `description` from the frontmatter, on one line, also when it is folded over several. */
function descriptionOf(text: string): string {
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const value = /^description:([\s\S]*?)(?=\n[\w-]+:|$(?![\s\S]))/m.exec(head)?.[1] ?? "";
  return value.replace(/^\s*[>|][+-]?\s*\n/, "").replace(/\s+/g, " ").trim().replace(/^(["'])(.*)\1$/, "$2");
}

function readInstalled(dir: string, own: boolean): Installed {
  const file = join(dir, "SKILL.md");
  try {
    const text = readFileSync(file, "utf8");
    return { name: basename(dir), file, own, description: descriptionOf(text), lines: text.trimEnd().split("\n").length, readable: true };
  } catch {
    return { name: basename(dir), file, own, description: "", lines: 0, readable: false };
  }
}

function pluginFolders(): string[] {
  const plugins = join(claudeDir(), "plugins");
  const paths: string[] = [];
  try {
    const raw = JSON.parse(readFileSync(join(plugins, "installed_plugins.json"), "utf8")) as { plugins?: Record<string, Array<{ installPath?: unknown }>> };
    for (const installs of Object.values(raw.plugins ?? {})) {
      for (const i of installs) if (typeof i.installPath === "string") paths.push(i.installPath);
    }
  } catch {
    // no plugins
  }
  return [...paths, ...folders(join(plugins, "synced")).flatMap(folders)].map((p) => join(p, "skills"));
}

const ownFolders = (root: string): string[] =>
  [...folders(join(root, ".claude", "skills")), ...folders(join(claudeDir(), "skills")).filter((d) => basename(d) !== "synced")];

/** Every installed skill once, the project's first, then the user's own, then synced ones and plugins. */
function installed(root: string): Installed[] {
  const others = [...folders(join(claudeDir(), "skills", "synced")), ...pluginFolders()].flatMap(folders);
  const all = [...ownFolders(root).map((d) => readInstalled(d, true)), ...others.map((d) => readInstalled(d, false))];
  const seen = new Set<string>();
  return all.filter((s) => s.readable && !seen.has(s.name) && seen.add(s.name));
}

const FILLER = new Set("a an and are as at be by do for from how i in is it my of on or our that the this to use we what when with you".split(" "));

function words(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !FILLER.has(w)).map((w) => w.replace(/(?<=\w{3})s$/, ""));
}

/** Two points for each word found, one more when it is in the name; the start of a longer word is enough. */
function score(skill: Installed, query: string[]): number {
  const has = (text: string, q: string): boolean => words(text).some((w) => w.startsWith(q));
  return query.reduce((sum, q) => sum + (has(skill.name, q) ? 3 : has(skill.description, q) ? 2 : 0), 0);
}

function oneLine(description: string): string {
  const sentence = /^.*?[.!?](?=\s|$)/.exec(description)?.[0] ?? description;
  return sentence.length > 160 ? `${sentence.slice(0, 157)}...` : sentence;
}

function find(root: string, args: string[]): number {
  const query = [...new Set(words(args.join(" ")))];
  if (query.length === 0) {
    throw new CrewCliError("MISSING_WORDS", "Say what to look for.", `Run: ${RUNNER_CMD} skills find <two to five words about the task>`);
  }
  const off = new Set((process.env.CREW_WITHOUT_SKILLS ?? "").split(","));
  const scored = installed(root).filter((s) => !off.has(s.name)).map((skill) => ({ skill, points: score(skill, query) }));
  const best = Math.max(0, ...scored.map((s) => s.points));
  const hits = scored
    .filter((s) => s.points > 0 && s.points * 2 >= best)
    .sort((a, b) => Number(b.skill.own) - Number(a.skill.own) || b.points - a.points)
    .slice(0, FIND_LIMIT);
  if (hits.length === 0) {
    console.log(`No installed skill matches "${args.join(" ")}". Try other words once, else go on without a skill.`);
    return 0;
  }
  for (const { skill } of hits) console.log(`${skill.name}: ${oneLine(skill.description)}\n  ${skill.file}`);
  console.log("Read the one that fits, by its path, and ignore the rest.");
  return 0;
}

function list(root: string, args: string[]): number {
  const usage = `Run: ${RUNNER_CMD} skills list --role <role> [--paths <a,b>] [--brief <file>]`;
  const { flags } = parseFlags(args, { valueFlags: ["role", "brief"], listFlags: ["paths"], maxPositionals: 0, usage });
  const config = readCrewConfig(root);
  const role = stringFlag(flags, "role");
  const roleConfig = role === undefined ? undefined : config.roles[role];
  if (role === undefined || !roleConfig) {
    throw new CrewCliError("UNKNOWN_ROLE", `--role must name a role of .claude/crew.json: ${Object.keys(config.roles).join(", ")}.`, usage);
  }
  if (!config.skillRoutes) {
    console.log("There are no skillRoutes in .claude/crew.json: the job gets no skill named, and every installed one is listed to it.");
    return 0;
  }
  const briefFile = stringFlag(flags, "brief");
  const told = listFlag(flags, "paths").flatMap((p) => p.split(",")).map((p) => p.trim()).filter(Boolean);
  const paths = jobPaths(root, root, briefFile === undefined ? "" : readFileSync(briefFile, "utf8"), told);
  const picked = routeSkills(config.skillRoutes, [role, roleConfig.agent ?? role], paths);
  for (const { name, why } of picked) {
    try {
      const skill = readableSkill(root, name, why);
      console.log(`${skill.name} (${why}): ${skill.path}`);
    } catch (err) {
      if (!(err instanceof CrewCliError)) throw err;
      console.log(`${name}: ${err.message}`);
    }
  }
  if (picked.length === 0) console.log(`none routed to ${role} for ${paths.length} path(s)`);
  return 0;
}

function check(root: string): number {
  const config = readCrewConfig(root);
  const routes = config.skillRoutes ?? [];
  const all = ownFolders(root).map((d) => readInstalled(d, true));
  const inProject = all.filter((s) => dirname(dirname(s.file)) === join(root, ".claude", "skills"));
  const broken = inProject.filter((s) => !s.readable).map((s) => `broken: ${s.name} -> ${canonicalizePath(s.file)} cannot be read`);
  const notes: string[] = [];
  const roleNames = Object.entries(config.roles).flatMap(([name, r]) => [name, r.agent ?? name]);
  routes.forEach((route, i) => {
    for (const name of route.skills) {
      const known = inProject.some((s) => !s.readable && s.name === name);
      if (!known && !existsSync(join(skillDir(root, name), "SKILL.md"))) broken.push(`broken: ${name} (route ${i + 1}) is not installed in the project or for this user`);
    }
    const dead = route.roles?.filter((g) => !roleNames.some((r) => globMatches(g, r))) ?? [];
    if (dead.length > 0) notes.push(`no such role: route ${i + 1} names ${dead.join(", ")}`);
  });
  if (config.skillRoutes) {
    const routed = new Set(routes.flatMap((r) => r.skills.map((s) => basename(s))));
    for (const s of inProject) if (s.readable && !routed.has(s.name)) notes.push(`unrouted: ${s.name} is in the project and no job gets it`);
  }
  for (const s of all) {
    const tokens = Math.round(s.description.length / 4);
    if (tokens > DESCRIPTION_TOKENS) notes.push(`long description: ${s.name}, about ${tokens} tokens (aim for 100)`);
    if (s.lines > BODY_LINES) notes.push(`long body: ${s.name}, ${s.lines} lines (at most ${BODY_LINES}; move detail to files it points at)`);
  }
  for (const line of [...broken, ...notes]) console.log(line);
  const off = config.skillRoutes ? "" : " No skillRoutes in .claude/crew.json: every worker sees every installed skill.";
  const found = broken.length + notes.length;
  console.log(`${all.length} skill${all.length === 1 ? "" : "s"} checked, ${found === 0 ? "nothing" : `${found} thing${found === 1 ? "" : "s"}`} to report.${off}`);
  return broken.length > 0 ? 3 : 0;
}

interface Row {
  given: number;
  opened: number;
  unknown: number;
  costs: number[];
  off: number;
  offCosts: number[];
}

function readUsage(root: string): UsageRecord[] {
  const file = join(crewDir(root), "usage.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").flatMap((line) => {
    try {
      const record = JSON.parse(line) as UsageRecord;
      return record.skills ? [record] : [];
    } catch {
      return [];
    }
  });
}

function average(costs: number[]): string {
  if (costs.length === 0) return "-";
  const mean = costs.reduce((a, b) => a + b, 0) / costs.length;
  return `$${mean.toFixed(mean > 0 && mean < 0.1 ? 4 : 2)}`;
}

function usage(root: string): number {
  const rows = new Map<string, Row>();
  const row = (name: string): Row => {
    const known = rows.get(name) ?? { given: 0, opened: 0, unknown: 0, costs: [], off: 0, offCosts: [] };
    rows.set(name, known);
    return known;
  };
  for (const { skills, usage: spent } of readUsage(root)) {
    if (!skills) continue;
    const cost = typeof spent.total_cost_usd === "number" ? [spent.total_cost_usd] : [];
    for (const { name } of skills.given) {
      const r = row(name);
      r.given++;
      r.costs.push(...cost);
      if (skills.opened === null) r.unknown++;
    }
    for (const name of skills.opened ?? []) row(name).opened++;
    for (const name of skills.without) {
      const r = row(name);
      r.off++;
      r.offCosts.push(...cost);
    }
  }
  if (rows.size === 0) {
    console.log("No job has recorded its skills yet on this machine (jobs do once .claude/crew.json has skillRoutes).");
    return 0;
  }
  const table = [
    ["skill", "given", "opened", "not known", "avg cost", "switched off", "avg cost then"],
    ...[...rows]
      .sort(([a, x], [b, y]) => y.given - x.given || a.localeCompare(b))
      .map(([name, r]) => [name, String(r.given), String(r.opened), String(r.unknown), average(r.costs), String(r.off), average(r.offCosts)]),
  ];
  const width = (table[0] ?? []).map((_, i) => Math.max(...table.map((cells) => cells[i]?.length ?? 0)));
  for (const cells of table) console.log(cells.map((c, i) => c.padEnd(width[i] ?? 0)).join("  ").trimEnd());
  return 0;
}

function rootOrHere(): string {
  try {
    return getRepoRoot(process.cwd());
  } catch {
    return process.cwd();
  }
}

export function cmdSkills(args: string[]): number {
  const [what, ...rest] = args;
  switch (what) {
    case "find":
      return find(rootOrHere(), rest);
    case "list":
      return list(getRepoRoot(process.cwd()), rest);
    case "check":
      return check(getRepoRoot(process.cwd()));
    case "usage":
      return usage(getRepoRoot(process.cwd()));
    default:
      throw new CrewCliError("UNKNOWN_COMMAND", `Unknown command "skills ${what ?? ""}".`, `Run: ${RUNNER_CMD} ${SKILLS_USAGE}`);
  }
}
