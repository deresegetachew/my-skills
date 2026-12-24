// Every `gh` call the runner makes goes through one function (`GhFn`), so tests can replace it, and through
// `ghJson`, which never reads a failed or empty answer as "nothing there".

import { envMs } from "./cli.ts";
import { CrewCliError } from "./types.ts";

export interface GhResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type GhFn = (args: string[]) => GhResult;

const GH_TIMEOUT_MS = 60_000;

/** How long one `gh` call may take. 0 is not "no timeout": anything but a positive number gives the default. */
export function ghTimeoutMs(): number {
  const ms = envMs("CREW_GH_TIMEOUT_MS", GH_TIMEOUT_MS);
  return ms > 0 ? ms : GH_TIMEOUT_MS;
}

/** Runs the real `gh` from PATH with a hard timeout (CREW_GH_TIMEOUT_MS, default 60 s). */
export const realGh: GhFn = (args) => {
  try {
    const res = Bun.spawnSync(["gh", ...args], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: ghTimeoutMs(),
      killSignal: "SIGKILL",
    });
    if (res.exitCode === null || res.exitedDueToTimeout === true) {
      return { exitCode: 124, stdout: "", stderr: "gh did not answer in time" };
    }
    return { exitCode: res.exitCode, stdout: res.stdout.toString(), stderr: res.stderr.toString() };
  } catch (err) {
    return { exitCode: 127, stdout: "", stderr: err instanceof Error ? err.message : String(err) };
  }
};

/** The same, without holding up the caller: for a command that asks many things at once. */
export async function ghLater(args: string[]): Promise<GhResult> {
  try {
    const proc = Bun.spawn(["gh", ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: ghTimeoutMs(), killSignal: "SIGKILL" });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return proc.signalCode === null ? { exitCode, stdout, stderr } : { exitCode: 124, stdout: "", stderr: "gh did not answer in time" };
  } catch (err) {
    return { exitCode: 127, stdout: "", stderr: err instanceof Error ? err.message : String(err) };
  }
}

export const GH_ATTEMPTS = 4;

export type Sleep = (ms: number) => Promise<void>;

export function ghFailure(args: string[], what: string, reason: string, attempts: number): CrewCliError {
  return new CrewCliError(
    "GH_FAILED",
    `\`gh ${args.join(" ")}\` failed ${attempts} time(s) while ${what}: ${reason}`,
    "Check `gh auth status` and the network, then run the same command again. Nothing was merged or rerun by this failure.",
    3,
  );
}

function lastLine(text: string): string {
  const lines = text.trim().split(/\r?\n/);
  return (lines[lines.length - 1] ?? "").trim();
}

/** Why one answer cannot be used, or null when `parse` accepted it. */
function readAnswer<T>(res: GhResult, parse: (value: unknown) => T | null): { value: T } | { reason: string } {
  if (res.exitCode !== 0) return { reason: `exit ${res.exitCode}${res.stderr.trim() ? `: ${lastLine(res.stderr)}` : ""}` };
  if (res.stdout.trim() === "") return { reason: "empty answer" };
  let raw: unknown;
  try {
    raw = JSON.parse(res.stdout);
  } catch {
    return { reason: "the answer is not valid JSON" };
  }
  const value = parse(raw);
  return value === null ? { reason: "the answer does not have the expected fields" } : { value };
}

/**
 * Asks `gh` for JSON. A non-zero exit, an empty answer, invalid JSON or an answer `parse` rejects is retried
 * (GH_ATTEMPTS times, CREW_GH_RETRY_MS apart, default 10 s); after that it throws GH_FAILED (exit 3).
 */
export async function ghJson<T>(
  gh: (args: string[]) => GhResult | Promise<GhResult>,
  args: string[],
  parse: (value: unknown) => T | null,
  what: string,
  sleep: Sleep = (ms) => Bun.sleep(ms),
): Promise<T> {
  let reason = "";
  for (let attempt = 1; attempt <= GH_ATTEMPTS; attempt++) {
    const answer = readAnswer(await gh(args), parse);
    if ("value" in answer) return answer.value;
    reason = answer.reason;
    if (attempt < GH_ATTEMPTS) await sleep(envMs("CREW_GH_RETRY_MS", 10_000));
  }
  throw ghFailure(args, what, reason, GH_ATTEMPTS);
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** `--repo owner/name` when given; gh otherwise uses the repository of the current folder. */
export function repoArgs(repo: string | undefined): string[] {
  return repo ? ["--repo", repo] : [];
}

export function assertRepo(repo: string | undefined, usage: string): void {
  if (repo !== undefined && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new CrewCliError("INVALID_REPO", `Invalid --repo "${repo}".`, `Use owner/name. ${usage}`);
  }
}

export function sameCommit(a: string, b: string): boolean {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x.length >= 7 && y.length >= 7 && (x.startsWith(y) || y.startsWith(x));
}
