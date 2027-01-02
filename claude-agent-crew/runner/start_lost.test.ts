import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const CREW_TS = resolve(import.meta.dir, "crew.ts");
const roots: string[] = [];
setDefaultTimeout(60_000);
afterEach(() => {
  for (const root of roots.splice(0)) {
    const pid = existsSync(join(root, "worker")) ? Number(readFileSync(join(root, "worker"), "utf8")) : 0;
    if (pid > 1) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
    rmSync(root, { recursive: true, force: true });
  }
});

interface Machines {
  root: string;
  /** What the other machine's runner recorded, by job id. */
  there: () => Record<string, { status: string }>;
  start: () => { code: number; err: { code: string; message: string; fix: string } };
}

/**
 * This machine and another one, each with its own clone; `ssh` runs the command there for real. `onStart` is the shell
 * text that handles a start ("$cmd" is the command), `onCancel` the one that handles the call-off.
 */
function machines(onStart: string, onCancel = 'bash -c "$cmd"'): Machines {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "crew-lost-")));
  roots.push(root);
  const here = join(root, "here");
  const there = join(root, "there");
  const home = join(root, "home");
  for (const dir of [join(here, ".claude"), join(root, "bin"), join(home, ".claude", "skills")]) mkdirSync(dir, { recursive: true });
  symlinkSync(dirname(import.meta.dir), join(home, ".claude", "skills", "claude-agent-crew"));
  const env: Record<string, string | undefined> = { ...process.env, HOME: home, CREW_SSH_TIMEOUT_MS: "1500", PATH: `${join(root, "bin")}:${dirname(process.execPath)}:${process.env.PATH ?? ""}` };
  writeFileSync(join(here, ".claude", "crew.json"), JSON.stringify({ roles: { far: { worker: "agy", machine: "pc" } }, machines: { pc: "ssh u@pc" }, paths: { pc: there } }));
  const git = (args: string[], cwd: string): void => {
    const r = Bun.spawnSync(["git", "-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, env, stderr: "pipe" });
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  };
  git(["init", "-q", "-b", "main"], here);
  git(["add", "-A"], here);
  git(["commit", "-qm", "x"], here);
  git(["clone", "-q", here, there], root);
  writeFileSync(join(root, "bin", "agy"), `#!/usr/bin/env bash\necho $$ > "${root}/worker"\nexec sleep 40\n`);
  writeFileSync(join(root, "bin", "ssh"), `#!/usr/bin/env bash
cmd="\${@: -1}"
case "$cmd" in
*"'start'"*) ${onStart};;
*"'cancel'"*) ${onCancel};;
*) bash -c "$cmd";;
esac
`);
  for (const name of ["agy", "ssh"]) chmodSync(join(root, "bin", name), 0o755);
  writeFileSync(join(root, "brief.md"), "Look.\n");
  const jobs = join(there, ".crew", "jobs");
  return {
    root,
    there: () => Object.fromEntries((existsSync(jobs) ? readdirSync(jobs) : []).filter((f) => f.endsWith(".json")).map((f) => [f.slice(0, -5), JSON.parse(readFileSync(join(jobs, f), "utf8")) as { status: string }])),
    start: () => {
      const p = Bun.spawnSync([process.execPath, CREW_TS, "start", "--role", "far", "--brief", join(root, "brief.md")], { cwd: here, env, stdout: "pipe", stderr: "pipe" });
      return { code: p.exitCode ?? 1, err: JSON.parse(p.stderr.toString().trim() || "{}") as { code: string; message: string; fix: string } };
    },
  };
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("a job that started, whose answer came too late, is stopped there, and the error says so", () => {
  const m = machines('bash -c "$cmd" > /dev/null; exec sleep 6');
  const r = m.start();
  expect([r.code, r.err.code]).toEqual([1, "SSH_START_FAILED"]);
  expect(r.err.message).toContain("timed out");
  expect(r.err.message).toContain("was called off");
  expect(Object.values(m.there()).map((j) => j.status)).toEqual(["canceled"]);
  expect(alive(Number(readFileSync(join(m.root, "worker"), "utf8")))).toBe(false); // it had really started
});

test("a start that only arrives after the call-off starts nothing", async () => {
  const m = machines(`( sleep 7; bash -c "$cmd" > "$(dirname "$0")/../late" 2>&1; echo over >> "$(dirname "$0")/../late" ) > /dev/null 2>&1 & exec sleep 6`);
  expect(m.start().err.message).toContain("was called off");
  const late = join(m.root, "late");
  for (let n = 0; n < 100 && !(existsSync(late) && readFileSync(late, "utf8").includes("over")); n++) await Bun.sleep(200);
  expect(readFileSync(late, "utf8")).toContain("CALLED_OFF");
  expect(m.there()).toEqual({});
  expect(existsSync(join(m.root, "worker"))).toBe(false);
});

test("a lost connection is called off too; when that fails, the error names the job and the command that stops it", () => {
  const m = machines('bash -c "$cmd" > /dev/null; exit 255', "exit 255");
  const r = m.start();
  const [id] = Object.keys(m.there());
  expect(r.err.code).toBe("SSH_START_FAILED");
  expect(r.err.message).toContain(`may be running on "pc" as ${id}`);
  expect(m.there()[id ?? ""]?.status).toBe("running");
  // The command it names really stops the job, once the machine answers.
  const command = r.err.fix.slice(r.err.fix.indexOf("ssh u@pc "));
  writeFileSync(join(m.root, "bin", "ssh"), '#!/usr/bin/env bash\nexec bash -c "${@: -1}"\n');
  const done = Bun.spawnSync(["bash", "-c", command], { env: { ...process.env, HOME: join(m.root, "home"), PATH: `${join(m.root, "bin")}:${dirname(process.execPath)}:${process.env.PATH ?? ""}` }, stderr: "pipe" });
  expect(done.stderr.toString()).toBe("");
  expect(m.there()[id ?? ""]?.status).toBe("canceled");
});
