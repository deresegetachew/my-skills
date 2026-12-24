// What every command file shares: how to call the runner again, flag parsing and env knobs.

import { isAbsolute, join, relative } from "node:path";
import { CrewCliError } from "./types.ts";

/** Same quoting as worker.ts's shellQuote; kept here so this file imports nothing but the error type. */
function quote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** The runner's entry file (crew.ts), whichever command file asks. */
export const CREW_TS = join(import.meta.dir, "crew.ts");

// How to call this runner again: relative inside the repo that holds it (my-skills), else its absolute path
// (a project using the installed skill).
const RUNNER_REL = relative(process.cwd(), CREW_TS);
export const RUNNER_CMD = `bun ${
  RUNNER_REL && !RUNNER_REL.startsWith("..") && !isAbsolute(RUNNER_REL) && /^[A-Za-z0-9_./-]+$/.test(RUNNER_REL)
    ? RUNNER_REL
    : quote(CREW_TS)
}`;

export interface ParseSpec {
  booleanFlags?: string[];
  valueFlags?: string[];
  /** Value flags that may be given more than once; read them with `listFlag`. */
  listFlags?: string[];
  maxPositionals?: number;
  usage: string;
}

export type Flags = Map<string, string | boolean | string[]>;

export function parseFlags(args: string[], spec: ParseSpec): { positionals: string[]; flags: Flags; help: boolean } {
  const booleanSet = new Set(spec.booleanFlags ?? []);
  const valueSet = new Set(spec.valueFlags ?? []);
  const listSet = new Set(spec.listFlags ?? []);
  const positionals: string[] = [];
  const flags: Flags = new Map();
  let help = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    if (!arg.startsWith("--")) {
      throw new CrewCliError("UNKNOWN_FLAG", `Unknown flag "${arg}".`, spec.usage);
    }
    const key = arg.slice(2);
    if (booleanSet.has(key)) {
      flags.set(key, true);
      continue;
    }
    if (!valueSet.has(key) && !listSet.has(key)) {
      throw new CrewCliError("UNKNOWN_FLAG", `Unknown flag "--${key}".`, spec.usage);
    }
    const next = args[i + 1];
    if (next === undefined || next.startsWith("--")) {
      throw new CrewCliError(
        "MISSING_FLAG_VALUE",
        `Flag "--${key}" requires a value.`,
        `Pass a value after "--${key}".`,
      );
    }
    if (listSet.has(key)) {
      const seen = flags.get(key);
      flags.set(key, [...(Array.isArray(seen) ? seen : []), next]);
    } else {
      flags.set(key, next);
    }
    i++;
  }

  if (!help && spec.maxPositionals !== undefined && positionals.length > spec.maxPositionals) {
    throw new CrewCliError(
      "UNEXPECTED_ARGUMENT",
      `Unexpected argument "${positionals[spec.maxPositionals]}".`,
      spec.usage,
    );
  }

  return { positionals, flags, help };
}

export function stringFlag(flags: Flags, name: string): string | undefined {
  const v = flags.get(name);
  return typeof v === "string" ? v : undefined;
}

export function listFlag(flags: Flags, name: string): string[] {
  const v = flags.get(name);
  return Array.isArray(v) ? v : [];
}

export function envMs(name: string, fallback: number): number {
  const raw = process.env[name];
  const n = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** Prints rows of cells as aligned columns. */
export function printTable(table: string[][]): void {
  const width = (table[0] ?? []).map((_, i) => Math.max(...table.map((cells) => cells[i]?.length ?? 0)));
  for (const cells of table) console.log(cells.map((c, i) => c.padEnd(width[i] ?? 0)).join("  ").trimEnd());
}
