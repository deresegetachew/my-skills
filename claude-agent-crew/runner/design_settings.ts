// The "design" setting of crew.json: which files are screens, and where the designs live. One reader for the two that
// use it, the design rule of `crew start` (design_first.ts) and the design gate of `crew merge-when-green` (design.ts).

import { asRecord, asString } from "./gh.ts";
import { globMatches } from "./skills.ts";
import type { CrewCliError, DesignSettings } from "./types.ts";

const DEFAULT_IGNORE = ["*.{test,spec,cy}.*", "**/{__tests__,tests,test,e2e}/**"];

export const DESIGN_FIX =
  'Fix it: "design": { "screens": ["apps/*/src/**/*.tsx"], "designs": "design/" }, or remove "design" if the project has no screens.';

/** Null when the project has no such setting. `bad` makes the error, so each caller says what did not happen. */
export function parseDesignSettings(raw: unknown, bad: (what: string) => CrewCliError): DesignSettings | null {
  if (raw === undefined) return null;
  const design = asRecord(raw);
  if (!design) throw bad('"design" must be an object');
  const unknown = Object.keys(design).find((k) => !["screens", "ignore", "designs", "run"].includes(k));
  if (unknown) throw bad(`"design.${unknown}" is not a setting (use screens, ignore, designs, run)`);
  const globs = (key: string, value: unknown): string[] => {
    const ok = Array.isArray(value) && value.every((g) => typeof g === "string" && g.trim() !== "" && !g.startsWith("!"));
    if (!ok) throw bad(`"design.${key}" must be a list of globs, none starting with "!"`);
    return value as string[];
  };
  const screens = globs("screens", design.screens);
  if (screens.length === 0) throw bad('"design.screens" is empty');
  if (asString(design.designs).trim() === "") throw bad('"design.designs" must say where the designs are');
  const { run } = design;
  if (run !== undefined && !(Array.isArray(run) && run.length > 0 && run.every((c) => typeof c === "string" && c.trim() !== ""))) {
    throw bad('"design.run" must be a list of commands');
  }
  return {
    screens,
    ignore: design.ignore === undefined ? DEFAULT_IGNORE : globs("ignore", design.ignore),
    designs: asString(design.designs),
    ...(run === undefined ? {} : { run: run as string[] }),
  };
}

export function isScreen(settings: DesignSettings, path: string): boolean {
  return settings.screens.some((g) => globMatches(g, path)) && !settings.ignore.some((g) => globMatches(g, path));
}
