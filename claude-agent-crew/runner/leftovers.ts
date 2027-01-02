// What a job leaves running. An agent starts a server in the background to look at a screen, and the job ends
// without it: the server moves to process 1 and holds memory until the machine restarts. Every process a worker
// starts inherits CREW_JOB=<job id> in its environment, so that id, and nothing else, says whose it is.

import { readFileSync, readdirSync } from "node:fs";

const TERM_WAIT_MS = 2000;
const KILL_WAIT_MS = 500;

/** The job id in an environment given as one string per variable, if there is one. */
function jobIn(variables: string[]): string | null {
  return variables.find((v) => v.startsWith("CREW_JOB="))?.slice("CREW_JOB=".length) || null;
}

/** Linux: the environment as the kernel holds it. Another user's process can't be read, so it is never ours. */
function fromProc(): Map<number, string> {
  const found = new Map<number, string>();
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const job = jobIn(readFileSync(`/proc/${name}/environ`, "utf8").split("\0"));
      if (job) found.set(Number(name), job);
    } catch {
      // gone, or not ours to read
    }
  }
  return found;
}

function psCommands(withEnvironment: boolean): Map<number, string> {
  const ps = Bun.spawnSync(["ps", withEnvironment ? "-axwwE" : "-axww", "-o", "pid=,command="], { stdout: "pipe", stderr: "ignore" });
  const commands = new Map<number, string>();
  if (ps.exitCode !== 0) return commands;
  for (const line of ps.stdout.toString().split("\n")) {
    const match = /^\s*(\d+)\s(.*)$/.exec(line);
    if (match) commands.set(Number(match[1]), match[2] ?? "");
  }
  return commands;
}

/**
 * macOS: `ps -E` puts the environment behind the command. The command is taken off first, so a command line that
 * only mentions a job is not taken for one of its processes. macOS hides the environment of its own programs
 * (`/bin/sleep`, `/usr/bin/python3`), so those are not found.
 */
function fromPs(): Map<number, string> {
  const plain = psCommands(false);
  const found = new Map<number, string>();
  for (const [pid, line] of psCommands(true)) {
    const command = plain.get(pid);
    if (command === undefined || !line.startsWith(command)) continue;
    const job = jobIn(line.slice(command.length).split(" "));
    if (job) found.set(pid, job);
  }
  return found;
}

function processesOf(jobIds: ReadonlySet<string>): number[] {
  const all = process.platform === "linux" ? fromProc() : fromPs();
  return [...all].flatMap(([pid, job]) => (jobIds.has(job) && pid !== process.pid ? [pid] : []));
}

function signalAll(pids: number[], signal: NodeJS.Signals): void {
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch {
      // already gone
    }
  }
}

async function waitUntilNone(jobIds: ReadonlySet<string>, ms: number): Promise<number[]> {
  const deadline = Date.now() + ms;
  let left = processesOf(jobIds);
  while (left.length > 0 && Date.now() < deadline) {
    await Bun.sleep(100);
    left = processesOf(jobIds);
  }
  return left;
}

/**
 * Stops, by process id, what these jobs left running: asks first, and after two seconds ends what is still there.
 * Only for jobs that have ended. Returns how many it stopped; it never throws, for a job's result counts more.
 */
export async function stopLeftovers(jobIds: ReadonlySet<string>): Promise<number> {
  if (jobIds.size === 0) return 0;
  try {
    const first = processesOf(jobIds);
    if (first.length === 0) return 0;
    signalAll(first, "SIGTERM");
    const stubborn = await waitUntilNone(jobIds, TERM_WAIT_MS);
    if (stubborn.length === 0) return first.length;
    signalAll(stubborn, "SIGKILL");
    const left = await waitUntilNone(jobIds, KILL_WAIT_MS);
    return Math.max(0, first.length - left.length);
  } catch {
    return 0;
  }
}
