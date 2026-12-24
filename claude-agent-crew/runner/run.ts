// `crew run`: start a job, wait for it, print its report from the first line. One call instead of three.
// It runs the runner's own `start`, `wait` and `result`, so a job behaves exactly as with those commands.

import { CREW_TS, RUNNER_CMD, listFlag, parseFlags, stringFlag } from "./cli.ts";
import { parseDurationMs } from "./store.ts";
import { CrewCliError } from "./types.ts";

export const RUN_USAGE =
  "run --role <role> --brief <file> [--branch <name>] [--timeout <dur>] [--job-timeout <dur>] [--local] [--paths <a,b>] [--without-skill <name>] [--design <path[#frame]>] [--no-design \"<reason>\"] [--new-approach \"<what changed>\"] [--of <branch>] [--base <branch>] [--owner-ok \"<the owner's words>\"] [--queue] [--full] [--json]";

/** Lines of the report printed after the Status line and the conflicts, unless --full. */
export const REPORT_CAP = 60;
/** Without --timeout, `run` waits this much longer than the job may take, so the job's own timeout ends first. */
const WAIT_MARGIN_MS = 60_000;
const START_DEFAULT_TIMEOUT = "30m";

interface Step {
  code: number;
  stdout: string;
  stderr: string;
}

let activeStep: Bun.Subprocess | null = null;

/** Runs one runner command and waits for it to exit: nothing of it is left behind. `live` shows its stderr as it comes. */
async function crew(args: string[], live = false): Promise<Step> {
  const proc = Bun.spawn([process.execPath, CREW_TS, ...args], {
    cwd: process.cwd(),
    stdin: "ignore",
    stdout: "pipe",
    stderr: live ? "inherit" : "pipe",
  });
  activeStep = proc;
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    proc.stderr ? new Response(proc.stderr).text() : "",
    proc.exited,
  ]);
  activeStep = null;
  return { code, stdout, stderr };
}

/** Ctrl-C or a kill ends the step in progress too; the job itself keeps running and can be waited on again. */
function stopStepOnSignal(): void {
  // SIGHUP: the terminal or the ssh session that started `run` went away.
  for (const [signal, exit] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) {
    process.on(signal, () => {
      activeStep?.kill("SIGKILL");
      process.exit(exit);
    });
  }
}

const CONFLICTS_HEADER = /^\s*(?:#{1,6}\s*)?(?:[-*]\s*)?(?:\*\*|__|`)?Conflicts with the brief/i;
const SECTION_END = /^\s*$|^#{1,6}\s|^(?:\*\*|`)?(?:Status|Verdict)\b/i;

export interface ReportParts {
  status: string;
  conflicts: string[];
  rest: string[];
}

/** Splits a report into its first line, the `Conflicts with the brief` section (to its first blank line) and the rest. */
export function splitReport(report: string): ReportParts {
  const lines = report.trimEnd().split(/\r?\n/);
  const status = lines[0] ?? "";
  const body = lines.slice(1);
  const start = body.findIndex((line) => CONFLICTS_HEADER.test(line));
  if (start === -1) return { status, conflicts: [], rest: trimBlankEdges(body) };
  let end = start + 1;
  while (end < body.length && !SECTION_END.test(body[end] ?? "")) end++;
  return {
    status,
    conflicts: body.slice(start, end),
    rest: trimBlankEdges([...body.slice(0, start), ...body.slice(end)]),
  };
}

function trimBlankEdges(lines: string[]): string[] {
  let from = 0;
  let to = lines.length;
  while (from < to && (lines[from] ?? "").trim() === "") from++;
  while (to > from && (lines[to - 1] ?? "").trim() === "") to--;
  return lines.slice(from, to);
}

/** The screen for a finished job, below its `Job:` line: Status line, conflicts, then the rest (capped unless `full`). */
export function formatReport(id: string, report: string, full: boolean): string[] {
  const parts = splitReport(report);
  const out = [parts.status, ...parts.conflicts];
  // A `Next:` line ends the report of a job that needs attention: it is never cut.
  const rest = [...parts.rest];
  const next = /^Next: /.test(rest[rest.length - 1] ?? "") ? rest.pop() : undefined;
  const shown = full ? rest : trimBlankEdges(rest.slice(0, REPORT_CAP));
  out.push(...shown);
  if (next !== undefined) out.push("", next);
  const cut = full ? 0 : Math.max(0, rest.length - REPORT_CAP);
  if (cut > 0) out.push(`... ${cut} more line${cut === 1 ? "" : "s"} cut. Full report: ${RUNNER_CMD} result ${id}`);
  return out;
}

const STATUS_BY_EXIT: Record<number, string> = { 0: "DONE", 3: "ERROR", 4: "CANCELED", 5: "ATTENTION" };

function statusWord(report: string, exit: number): string {
  return /^Status:\s*(\S+)/i.exec(report)?.[1]?.toUpperCase() ?? STATUS_BY_EXIT[exit] ?? "UNKNOWN";
}

interface RunOptions {
  startArgs: string[];
  waitMs: number;
  waitLabel: string;
  full: boolean;
  json: boolean;
}

function positiveDuration(raw: string): number {
  const ms = parseDurationMs(raw);
  if (ms === null || ms <= 0) {
    throw new CrewCliError(
      "INVALID_TIMEOUT",
      `Invalid timeout duration "${raw}".`,
      "Use a positive duration like 30s, 10m, 1h, or 500ms.",
    );
  }
  return ms;
}

function readOptions(args: string[]): RunOptions | null {
  const usage = `Run: ${RUNNER_CMD} ${RUN_USAGE}`;
  const { flags, help } = parseFlags(args, {
    booleanFlags: ["local", "queue", "full", "json"],
    valueFlags: ["role", "brief", "branch", "timeout", "job-timeout", "no-design", "new-approach", "of", "base", "owner-ok"],
    listFlags: ["paths", "without-skill", "design"],
    maxPositionals: 0,
    usage,
  });
  if (help) return null;

  const jobTimeout = stringFlag(flags, "job-timeout") ?? START_DEFAULT_TIMEOUT;
  const jobTimeoutMs = positiveDuration(jobTimeout);
  const waitLabel = stringFlag(flags, "timeout");
  const waitMs = waitLabel === undefined ? jobTimeoutMs + WAIT_MARGIN_MS : positiveDuration(waitLabel);

  const startArgs = ["start"];
  for (const [flag, startFlag] of [["role", "role"], ["brief", "brief"], ["branch", "branch"], ["job-timeout", "timeout"], ["no-design", "no-design"], ["new-approach", "new-approach"], ["of", "of"], ["base", "base"], ["owner-ok", "owner-ok"]] as const) {
    const value = stringFlag(flags, flag);
    if (value !== undefined) startArgs.push(`--${startFlag}`, value);
  }
  for (const flag of ["paths", "without-skill", "design"]) startArgs.push(...listFlag(flags, flag).flatMap((v) => [`--${flag}`, v]));
  for (const flag of ["local", "queue"]) if (flags.get(flag) === true) startArgs.push(`--${flag}`);
  return {
    startArgs,
    waitMs,
    waitLabel: waitLabel ?? `${jobTimeout} + 1m`,
    full: flags.get("full") === true,
    json: flags.get("json") === true,
  };
}

/** A step that failed for its own reasons (usage, ssh, runner error): pass its message and exit code on. */
function passOn(step: Step): number {
  if (step.stderr) process.stderr.write(step.stderr);
  else if (step.stdout) process.stderr.write(step.stdout);
  return step.code === 0 ? 1 : step.code;
}

function printStillRunning(id: string, o: RunOptions): number {
  const next = `${RUNNER_CMD} wait ${id}`;
  const why = `not finished after ${o.waitLabel}; the job is still running`;
  if (o.json) {
    console.log(JSON.stringify({ id, status: "RUNNING", exit: 2, conflicts: null, report: null, next }));
  } else {
    console.log([`Status: RUNNING (${why})`, `Next: ${next}`].join("\n"));
  }
  return 2;
}

function printFinished(id: string, exit: number, report: string, o: RunOptions): void {
  if (o.json) {
    const conflicts = splitReport(report).conflicts;
    console.log(
      JSON.stringify({
        id,
        status: statusWord(report, exit),
        exit,
        conflicts: conflicts.length > 0 ? conflicts.join("\n") : null,
        report,
      }),
    );
  } else {
    console.log(formatReport(id, report, o.full).join("\n"));
  }
}

export async function cmdRun(args: string[]): Promise<number | "help"> {
  const o = readOptions(args);
  if (!o) return "help";
  stopStepOnSignal();

  const start = await crew(o.startArgs, true); // with --queue it may say that it waits
  const id = /Started job (\S+)/.exec(start.stdout)?.[1];
  if (start.code !== 0 || !id) return passOn(start);
  // Said at once, before the wait: a `run` that is killed has already told its caller which job to wait on.
  // With --json stdout stays one object, so the line goes to stderr.
  const given = (start.stdout.match(/^(?:Skills|Design|Review of|Size): .*\n/gm) ?? []).join("");
  (o.json ? process.stderr : process.stdout).write(`Job: ${id}\n${given}`);

  const wait = await crew(["wait", id, "--timeout", `${o.waitMs}ms`]);
  if (wait.code === 2) return printStillRunning(id, o);
  if (STATUS_BY_EXIT[wait.code] === undefined) return passOn(wait);

  const result = await crew(["result", id]);
  if (result.code !== wait.code) return passOn(result);
  process.stderr.write(/^Warning: .*\n/m.exec(result.stderr)?.[0] ?? "");
  // A failed job's log path is in what `wait` printed; keep it with the report.
  const log = wait.code === 3 ? (/^Log: .+$/m.exec(wait.stdout)?.[0] ?? "") : "";
  const report = [result.stdout.trimEnd(), log].filter(Boolean).join("\n");
  printFinished(id, wait.code, report, o);
  return wait.code;
}
