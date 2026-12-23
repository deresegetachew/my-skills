// `crew waive`: records that the human told the orchestrator to merge one head without one gate's check.

import { sep } from "node:path";
import { RUNNER_CMD, parseFlags, stringFlag } from "./cli.ts";
import { GATES, type GateName, apiPath, readPr, readWaivers, waiveLabel, waiverComment } from "./gate.ts";
import { type GhFn, assertRepo, realGh } from "./gh.ts";
import { getRepoRoot } from "./git.ts";
import { CrewCliError } from "./types.ts";

const NAMES = Object.keys(GATES).join("|");
export const WAIVE_USAGE = `waive <${NAMES}> <pr> --quote "<the human's words>" [--date YYYY-MM-DD] [--repo owner/name]`;

/** A crew job may not lift the gate that judges its work. */
function assertNotAWorker(): void {
  const inWorktree = `${process.cwd()}${sep}`.includes(`${sep}.crew${sep}worktrees${sep}`);
  if (!process.env.CREW_JOB && !inWorktree) return;
  throw new CrewCliError(
    "WAIVE_NOT_ALLOWED",
    `A crew job cannot waive a gate (${process.env.CREW_JOB ?? "this folder is a crew worktree"}). Nothing was changed.`,
    "Report what blocks you; only the orchestrator records a waiver, and only on the human's instruction.",
  );
}

function today(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

function isGate(name: string | undefined): name is GateName {
  return name !== undefined && Object.hasOwn(GATES, name);
}

function readArgs(args: string[]): { gate: GateName; pr: string; quote: string; date: string; repo?: string } | null {
  const usage = `Run: ${RUNNER_CMD} ${WAIVE_USAGE}`;
  const { positionals, flags, help } = parseFlags(args, { valueFlags: ["quote", "date", "repo"], maxPositionals: 2, usage });
  if (help) return null;
  const gate = positionals[0];
  if (!isGate(gate)) throw new CrewCliError("UNKNOWN_GATE", `"${gate ?? ""}" is not a gate (${NAMES}).`, usage);
  const pr = (positionals[1] ?? "").replace(/^#/, "");
  if (!/^\d+$/.test(pr)) throw new CrewCliError("INVALID_PR", `"${pr}" is not a pull request number.`, usage);
  const quote = stringFlag(flags, "quote")?.trim() ?? "";
  if (!quote) throw new CrewCliError("MISSING_QUOTE", "--quote must hold the words the human used to waive it.", usage);
  const date = stringFlag(flags, "date") ?? today();
  const real = /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)) && new Date(date).toISOString().startsWith(date);
  if (!real || date > today()) throw new CrewCliError("INVALID_DATE", `--date "${date}" is not a past day.`, "Give the day the human said it, as YYYY-MM-DD.");
  const repo = stringFlag(flags, "repo");
  assertRepo(repo, usage);
  return { gate, pr, quote, date, repo };
}

/** Safe to run again: what is already there for this head is left alone, so a half-recorded waiver is completed. */
export async function cmdWaive(args: string[], gh: GhFn = realGh): Promise<number | "help"> {
  const o = readArgs(args);
  if (!o) return "help";
  assertNotAWorker();
  const label = waiveLabel(getRepoRoot(process.cwd()), o.gate);
  const deps = { gh, sleep: (ms: number) => Bun.sleep(ms) };
  const pr = await readPr(o, deps);
  const known = (await readWaivers(o, o.gate, deps)).some((w) => w.head === pr.head);
  const post = (path: string, field: string): void => {
    const res = gh(["api", "--method", "POST", `${apiPath(o, "issues")}/${path}`, "-f", field]);
    if (res.exitCode === 0) return;
    throw new CrewCliError("WAIVE_FAILED", `The waiver's ${path} could not be added to pull request ${o.pr}: ${res.stderr.trim()}. It does not count yet.`, "Check that the token may write to issues, then run the same command again; it adds only what is missing.", 3);
  };
  if (!known) post("comments", `body=${waiverComment({ ...o, head: pr.head })}`);
  if (!pr.labels.includes(label)) post("labels", `labels[]=${label}`); // GitHub makes the label when it is new
  console.log(`Waived: the ${GATES[o.gate].what} of pull request ${o.pr} at ${pr.head}, that head only (label "${label}").`);
  return 0;
}
