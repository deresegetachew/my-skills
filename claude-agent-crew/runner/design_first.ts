// No design, no screen work: a builder job that concerns a screen starts only with a design file it can open.
// Which files are screens and where the designs live is the "design" setting of crew.json, the same one the design
// gate of `crew merge-when-green` reads.

import { readdirSync, statSync } from "node:fs";
import { isAbsolute, join, normalize, relative } from "node:path";
import { RUNNER_CMD } from "./cli.ts";
import { globMatches, jobPaths, pathsInBrief } from "./skills.ts";
import { CrewCliError, type DesignSettings, type JobDesign } from "./types.ts";

const DEFAULT_IGNORE = ["*.{test,spec,cy}.*", "**/{__tests__,tests,test,e2e}/**"];
/** Files that can show a screen. Tokens, styles and written rules beside them do not say what a screen looks like. */
const PICTURE = /\.(html?|png|jpe?g|webp|svg|pdf)$/i;
const INDEX = /^(readme|index)\.(md|html|json)$/i;

export function parseDesign(raw: unknown, cfgPath: string): DesignSettings | undefined {
  if (raw === undefined) return undefined;
  const refuse = (what: string): never => {
    throw new CrewCliError(
      "CONFIG_INVALID",
      `"design" in ${cfgPath}: ${what}.`,
      'Write "design": { "screens": ["apps/*/src/**/*.tsx"], "designs": "design/" }, or remove it if the project has no screens.',
    );
  };
  if (typeof raw !== "object" || raw === null) return refuse("it must be an object");
  const { screens, ignore, designs } = raw as Record<string, unknown>;
  const globs = (key: string, value: unknown): string[] =>
    Array.isArray(value) && value.length > 0 && value.every((g): g is string => typeof g === "string" && g.trim() !== "")
      ? value
      : refuse(`"${key}" must be a list of globs`);
  if (typeof designs !== "string" || designs.trim() === "") return refuse('"designs" must say where the designs are');
  return { screens: globs("screens", screens), ignore: ignore === undefined ? DEFAULT_IGNORE : globs("ignore", ignore), designs };
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isBuilder(roles: string[]): boolean {
  return roles.some((r) => /^builder(-|$)/.test(r));
}

export interface DesignRequest {
  repoRoot: string;
  worktree: string;
  settings: DesignSettings | undefined;
  /** The role's name and the agent it runs. */
  roles: string[];
  brief: string;
  paths: string[];
  /** From --design: `<path>[#frame]`. */
  told: string[];
  /** From --no-design: why this job needs none. */
  noDesign: string | undefined;
}

function toldDesigns(o: DesignRequest): JobDesign["files"] {
  return o.told.map((value) => {
    const [name = "", ...frame] = value.split("#");
    const path = normalize(isAbsolute(name) ? relative(o.repoRoot, name) : name);
    if (path.startsWith("..") || isAbsolute(path) || !isFile(join(o.worktree, path))) {
      throw new CrewCliError(
        "DESIGN_UNREADABLE",
        `--design ${value}: ${path} is not a file on the branch the job starts from.`,
        "Give the path of one design file inside the repo, and commit it to that branch first.",
      );
    }
    return { path: join(o.worktree, path), frame: frame.join("#") || null };
  });
}

function missingDesign(o: DesignRequest, folder: string, screens: string[]): CrewCliError {
  let index: string | undefined;
  try {
    index = readdirSync(join(o.worktree, folder)).find((f) => INDEX.test(f));
  } catch {
    // no such folder yet: the message still says where the design goes
  }
  const more = screens.length > 3 ? ` and ${screens.length - 3} more` : "";
  return new CrewCliError(
    "DESIGN_MISSING",
    `This job builds a screen (${screens.slice(0, 3).join(", ")}${more}) and names no design for it.`,
    `1. Look in ${folder}/${index ? ` and its index ${folder}/${index}` : ""} for the design of this screen, and start the job again with --design <path>[#frame]. ` +
      `2. If there is none, make it first: \`${RUNNER_CMD} run --role designer --brief <brief>\`, get the human's approval, commit the file to ${folder}/, then build. ` +
      '3. Only for a fix after which every screen looks the same: --no-design "<reason>". If the job touches no screen, name its files with --paths.',
  );
}

/** The job's design, or a refusal when it needs one and has none. Undefined when nothing asks for a design. */
export function assignDesign(o: DesignRequest): JobDesign | undefined {
  if (o.noDesign !== undefined && o.noDesign.trim() === "") {
    throw new CrewCliError("NO_DESIGN_REASON", "--no-design needs a reason.", 'Say why no screen will look different: --no-design "<reason>".');
  }
  const files = toldDesigns(o);
  const skipped = o.noDesign?.trim() ?? null;
  if (files.length > 0 || skipped !== null) return { files, skipped };
  if (!o.settings || !isBuilder(o.roles)) return undefined;

  const { screens, ignore, designs } = o.settings;
  const folder = normalize(designs).replace(/\/+$/, "");
  const paths = jobPaths(o.repoRoot, o.worktree, o.brief, o.paths);
  if (paths.length === 0) return { files, skipped, unknown: true };
  const changed = paths.filter(
    (p) => !p.startsWith(`${folder}/`) && screens.some((g) => globMatches(g, p)) && !ignore.some((g) => globMatches(g, p)),
  );
  if (changed.length === 0) return undefined;
  const named = pathsInBrief(o.repoRoot, o.worktree, o.brief)
    .map((word) => word.split("#"))
    .filter(([path = ""]) => path.startsWith(`${folder}/`) && PICTURE.test(path) && isFile(join(o.worktree, path)))
    .map(([path = "", ...frame]) => ({ path: join(o.worktree, path), frame: frame.join("#") || null }));
  if (named.length === 0) throw missingDesign(o, folder, changed);
  return { files: named, skipped };
}

/** The line `start` prints. */
export function describeDesign(design: JobDesign, worktree: string): string {
  if (design.unknown) return "Design: not checked, neither the brief nor the branch names a path; name the files the job is about";
  const files = design.files.map((f) => relative(worktree, f.path) + (f.frame ? `#${f.frame}` : "")).join(", ");
  const skipped = design.skipped === null ? "" : `(--no-design: ${design.skipped})`;
  return `Design: ${[files || "none", skipped].filter(Boolean).join(" ")}`;
}

export function briefWithDesign(brief: string, design: JobDesign | undefined): string {
  if (!design) return brief;
  const parts: string[] = [];
  if (design.files.length > 0) {
    const files = design.files.map((f) => `- ${f.path}${f.frame ? ` (frame ${f.frame})` : ""}`).join("\n");
    parts.push(`The approved design for this job. Open it before you start; where the code or your own taste differs from it, the design wins.\n${files}`);
  }
  if (design.skipped !== null) {
    parts.push(`This job has no design, because no screen may change its look (${design.skipped}). Every screen must look the same afterwards; if that cannot be, stop and report BLOCKED.`);
  }
  return [...parts, brief].join("\n\n");
}
