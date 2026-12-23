// The design gate of `crew merge-when-green`: a pull request that changes a screen merges only with a design-check
// PASS for exactly the head being merged, or the human's waiver (gate.ts). This file knows what a screen is.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG, type GateDeps, type GateInput, type GateOutcome, apiPath, parseConfig, passOrWaiver, readPrAt, refuse } from "./gate.ts";
import { asRecord, asString, ghJson } from "./gh.ts";
import { getRepoRoot, remoteDefaultBranch, runGit } from "./git.ts";
import type { CrewCliError } from "./types.ts";

const DEFAULT_IGNORE = ["*.{test,spec,cy}.*", "**/{__tests__,tests,test,e2e}/**"];

interface DesignSettings {
  screens: string[];
  ignore: string[];
  designs: string;
}

// --- settings ---

function parseSettings(text: string, where: string): DesignSettings | null {
  const bad = (what: string): CrewCliError =>
    refuse("CONFIG_INVALID", `${where}: ${what}, so the design gate cannot be read.`, `Fix it: "design": { "screens": ["apps/*/src/**/*.tsx"], "designs": "design/" }, or remove "design" if the project has no screens.`);
  const config = parseConfig(text, where);
  if (config.design === undefined) return null;
  const design = asRecord(config.design);
  if (!design) throw bad('"design" must be an object');
  const unknown = Object.keys(design).find((k) => !["screens", "ignore", "designs"].includes(k));
  if (unknown) throw bad(`"design.${unknown}" is not a setting (use screens, ignore, designs)`);
  const globs = (key: string, value: unknown): string[] => {
    const ok = Array.isArray(value) && value.every((g) => typeof g === "string" && g.trim() !== "" && !g.startsWith("!"));
    if (!ok) throw bad(`"design.${key}" must be a list of globs, none starting with "!"`);
    return value as string[];
  };
  const screens = globs("screens", design.screens);
  if (screens.length === 0) throw bad('"design.screens" is empty');
  if (asString(design.designs).trim() === "") throw bad('"design.designs" must say where the designs are');
  return { screens, ignore: design.ignore === undefined ? DEFAULT_IGNORE : globs("ignore", design.ignore), designs: asString(design.designs) };
}

/** The settings on origin's default branch, as last fetched: "" when that branch or its config does not exist. */
function committedConfig(root: string): string {
  if (runGit(root, ["remote", "get-url", "origin"]).exitCode !== 0 && runGit(root, ["for-each-ref", "refs/remotes/origin"]).stdout === "") return "";
  const ref = `refs/remotes/origin/${remoteDefaultBranch(root, "origin")}`;
  if (runGit(root, ["show-ref", "--verify", "--quiet", ref]).exitCode !== 0) return "";
  if (runGit(root, ["ls-tree", ref, "--", CONFIG]).stdout === "") return "";
  const shown = runGit(root, ["show", `${ref}:${CONFIG}`]);
  if (shown.exitCode !== 0) throw refuse("CONFIG_INVALID", `Could not read ${CONFIG} from ${ref}: ${shown.stderr}`, "Run `git fetch origin`, then run the command again.");
  return shown.stdout;
}

/**
 * Every version of the settings that applies: the folder's own file and origin's default branch. A path is a screen
 * when either says so, so editing the local file does not turn the gate off for a project that has it.
 */
function readSettings(root: string): DesignSettings[] {
  const file = join(root, CONFIG);
  const found: (DesignSettings | null)[] = [];
  if (existsSync(file)) found.push(parseSettings(readFileSync(file, "utf8"), file));
  const committed = committedConfig(root);
  if (committed) found.push(parseSettings(committed, `${CONFIG} on origin's default branch`));
  return found.filter((s): s is DesignSettings => s !== null);
}

/** A glob without a `/` matches the file name in any folder. */
function matches(globs: string[], path: string): boolean {
  return globs.some((g) => new Bun.Glob(g.includes("/") ? g.replace(/^\//, "") : `**/${g}`).match(path));
}

// --- the pull request's files ---

/** `gh api --paginate --slurp` gives a list of pages. A renamed file counts under both names. */
function parseFiles(raw: unknown): string[][] | null {
  if (!Array.isArray(raw)) return null;
  const files: string[][] = [];
  for (const item of raw.flat()) {
    const name = asString(asRecord(item)?.filename);
    if (!name) return null;
    files.push([name, asString(asRecord(item)?.previous_filename)].filter(Boolean));
  }
  return files;
}

async function changedFiles(i: GateInput, d: GateDeps): Promise<string[]> {
  const pr = await readPrAt(i, d);
  const args = ["api", `${apiPath(i, "pulls")}/files?per_page=100`, "--paginate", "--slurp"];
  const files = await ghJson(d.gh, args, parseFiles, `reading the files of pull request ${i.pr} for the design gate`, d.sleep);
  if (files.length < pr.count) {
    throw refuse("DESIGN_FILES_INCOMPLETE", `GitHub listed ${files.length} of the ${pr.count} files pull request ${i.pr} changes, so the design gate cannot tell whether a screen is among them.`, "Run the command again; a pull request over GitHub's 3000-file limit has to be split.");
  }
  return files.flat();
}

/** Decides whether the design lets this head merge. Throws (exit 3) when it does not or when that cannot be read. */
export async function designGate(i: GateInput, d: GateDeps): Promise<GateOutcome> {
  let root: string;
  try {
    root = getRepoRoot(process.cwd());
  } catch {
    return { note: `No design gate: this folder is not in a git repository, so there is no ${CONFIG} to read. Run it from the project's repo.` };
  }
  const settings = readSettings(root);
  if (settings.length === 0) return { note: `No design gate: ${CONFIG} in ${root} has no "design" settings.` };

  const files = await changedFiles(i, d);
  const screens = [...new Set(files.filter((f) => settings.some((s) => matches(s.screens, f) && !matches(s.ignore, f))))];
  if (screens.length === 0) return { note: "Design gate: no screen changed." };
  const list = `${screens.slice(0, 5).join(", ")}${screens.length > 5 ? ` and ${screens.length - 5} more` : ""}`;
  const designs = [...new Set(settings.map((s) => s.designs))].join(", ");
  return passOrWaiver("design", root, i, d, `Pull request ${i.pr} changes ${screens.length} screen file(s) (${list})`, ` (designs: ${designs})`);
}
