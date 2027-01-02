import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CREW_TS = resolve(import.meta.dir, "crew.ts");
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    // Every server wrote its pid there, so a failed test leaves none running either.
    const pids = join(root, "pids");
    for (const name of readdirSync(pids)) {
      const pid = Number(readFileSync(join(pids, name), "utf8"));
      if (!(pid > 1)) continue; // an empty file reads as 0, and 0 means this test's own group
      try {
        process.kill(pid, "SIGKILL");
      } catch { /* gone */ }
    }
    rmSync(root, { recursive: true, force: true });
  }
});

class Project {
  readonly root = mkdtempSync(join(tmpdir(), "crew-left-"));
  readonly repo = join(this.root, "repo");
  private readonly bin = join(this.root, "bin");
  private readonly env: Record<string, string | undefined> = {
    ...process.env, CREW_JOB: undefined, HOME: join(this.root, "home"), PATH: `${this.bin}:${process.env.PATH}`,
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
  };

  constructor() {
    roots.push(this.root);
    for (const dir of [this.bin, join(this.root, "pids"), join(this.root, "home"), join(this.repo, ".claude")]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(this.repo, ".claude", "crew.json"), JSON.stringify({ machines: {}, roles: { builder: { worker: "agy", machine: "local" } } }));
    writeFileSync(join(this.repo, "brief.md"), "Build it.\n");
    // A server as agents start them: in a group of its own, so it outlives the worker. It ignores TERM when told to.
    writeFileSync(join(this.root, "server.ts"), `if (process.argv[2] === "stubborn") process.on("SIGTERM", () => {});\nsetInterval(() => {}, 1000);\nawait Bun.write(process.argv[3] ?? "", String(process.pid));\n`);
    writeFileSync(join(this.root, "detach.ts"), `import { spawn } from "node:child_process";\nconst pipe = process.argv[4] === "holds-output" ? "inherit" : "ignore";\nspawn(process.execPath, [${JSON.stringify(join(this.root, "server.ts"))}, ...process.argv.slice(2)], { detached: true, stdio: ["ignore", pipe, "ignore"] }).unref();\n`);
    for (const args of [["init", "-q", "-b", "main"], ["add", "."], ["commit", "-qm", "start"]]) this.git(args);
  }

  private git(args: string[]): void {
    const done = Bun.spawnSync(["git", ...args], { cwd: this.repo, env: this.env });
    if (done.exitCode !== 0) throw new Error(done.stderr.toString());
  }

  /** The worker's script; `server` starts one in the background and waits until it runs. */
  worker(script: string): void {
    const path = join(this.bin, "agy");
    writeFileSync(path, `#!/usr/bin/env bash\nset -euo pipefail\n${script}\n`);
    chmodSync(path, 0o755);
  }

  server(name: string, ...how: string[]): string {
    const file = join(this.root, "pids", name);
    return `"${process.execPath}" "${join(this.root, "detach.ts")}" "${how[0] ?? "plain"}" "${file}" "${how[1] ?? ""}"\nwhile [ ! -s "${file}" ]; do sleep 0.05; done`;
  }

  crew(...args: string[]): { code: number; out: string } {
    const done = Bun.spawnSync([process.execPath, CREW_TS, ...args], { cwd: this.repo, env: this.env, stdout: "pipe", stderr: "pipe" });
    return { code: done.exitCode, out: `${done.stdout}${done.stderr}` };
  }

  start(branch: string, insideJob?: string): string {
    this.env.CREW_JOB = insideJob;
    const { out } = this.crew("start", "--role", "builder", "--brief", "brief.md", "--branch", branch);
    const id = /Started job (\S+)/.exec(out)?.[1];
    if (!id) throw new Error(out);
    return id;
  }

  async pid(name: string): Promise<number> {
    const file = join(this.root, "pids", name);
    for (let i = 0; i < 200 && !(existsSync(file) && readFileSync(file, "utf8")); i += 1) await Bun.sleep(50);
    return Number(readFileSync(file, "utf8"));
  }

  /** Starts a server as if a job had left it: outside any job, with that job's id in its environment. */
  leave(name: string, jobId: string): void {
    Bun.spawnSync(["bash", "-c", this.server(name)], { env: { ...this.env, CREW_JOB: jobId } });
  }
}

function runs(pid: number): boolean {
  const state = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)]).stdout.toString().trim();
  return state !== "" && !state.startsWith("Z");
}

const DONE = `echo '{"result":"Status: DONE","conversation_id":"c"}'`;

test("a server the agent left is stopped when its job ends; another job's server runs on", async () => {
  const p = new Project();
  p.leave("other", "builder-20200101-000000-aaaa");
  const other = await p.pid("other");
  p.worker(`${p.server("plain")}\n${p.server("stubborn", "stubborn")}\n${DONE}`);
  const waited = p.crew("wait", p.start("feat/a"), "--timeout", "20s");
  expect(waited.code).toBe(0);
  expect(runs(await p.pid("plain"))).toBe(false);
  expect(runs(await p.pid("stubborn"))).toBe(false); // it ignores the first, polite signal
  expect(runs(other)).toBe(true);
}, 40_000);

test("a server that holds the job's output open doesn't keep the job waiting", async () => {
  const p = new Project();
  p.worker(`${p.server("holds", "plain", "holds-output")}\n${DONE}`);
  expect(p.crew("wait", p.start("feat/b"), "--timeout", "20s").code).toBe(0);
  expect(runs(await p.pid("holds"))).toBe(false);
}, 40_000);

test("cancel stops what the job started in a group of its own", async () => {
  const p = new Project();
  p.worker(`${p.server("own")}\nsleep 60`);
  const id = p.start("feat/c");
  const own = await p.pid("own");
  expect(runs(own)).toBe(true);
  expect(p.crew("cancel", id).code).toBe(0);
  expect(runs(own)).toBe(false);
}, 40_000);

test("cancel keeps what the worker said, also when its server is slow to stop", async () => {
  const p = new Project();
  p.worker(`echo half-way\n${p.server("slow", "stubborn")}\nsleep 60`);
  const id = p.start("feat/f");
  const slow = await p.pid("slow");
  expect(p.crew("cancel", id).code).toBe(0);
  expect(runs(slow)).toBe(false);
  expect(readFileSync(join(p.repo, ".crew", "logs", `${id}.log`), "utf8")).toContain("half-way");
}, 40_000);

test("a job started from inside another job goes on when that one's leftovers are stopped", async () => {
  const p = new Project();
  p.worker(DONE);
  const outer = p.start("feat/g");
  expect(p.crew("wait", outer, "--timeout", "20s").code).toBe(0);
  p.worker(`${p.server("inner")}\nsleep 60`);
  const inner = p.start("feat/h", outer);
  const server = await p.pid("inner");
  p.crew("clean");
  expect(p.crew("status", inner).out).toContain("Status: running");
  expect(runs(server)).toBe(true);
  p.crew("cancel", inner);
}, 40_000);

test("clean stops what ended jobs left and says how many; a running job and a job it doesn't know keep theirs", async () => {
  const p = new Project();
  p.worker(DONE);
  const ended = p.start("feat/d");
  expect(p.crew("wait", ended, "--timeout", "20s").code).toBe(0);
  p.leave("left", ended);
  p.leave("unknown", "builder-20200101-000000-bbbb");
  p.worker(`${p.server("busy")}\nsleep 60`);
  const running = p.start("feat/e");
  const [left, unknown, busy] = [await p.pid("left"), await p.pid("unknown"), await p.pid("busy")];
  // Only the words in this command name the ended job; it is not one of its processes.
  const talker = Bun.spawn([process.execPath, join(p.root, "server.ts"), "plain", join(p.root, "pids", "talk"), `CREW_JOB=${ended}`], { env: { ...process.env, CREW_JOB: undefined } });
  const talk = await p.pid("talk");

  expect(p.crew("clean").out).toContain("Stopped 1 process(es) that finished jobs had left running.");
  expect([left, unknown, busy, talk].map(runs)).toEqual([false, true, true, true]);
  expect(p.crew("clean").out).not.toContain("Stopped");
  talker.kill();
  p.crew("cancel", running);
}, 40_000);
