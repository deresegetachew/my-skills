import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

setDefaultTimeout(60_000); // each test runs real git and several runner processes

const CREW_TS = resolve(import.meta.dir, "crew.ts");
const tempRoots: string[] = [];
const spawnedPids: number[] = [];

afterEach(() => {
  while (spawnedPids.length > 0) {
    const pid = spawnedPids.pop();
    if (pid) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already dead
      }
    }
  }
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

interface TestEnv {
  root: string;
  home: string;
  binDir: string;
  repo: string;
  env: Record<string, string>;
}

function setupRepo(crewJson?: Record<string, unknown>, repoFolderName = "repo"): TestEnv {
  const root = mkdtempSync(join(tmpdir(), "crew-test-"));
  tempRoots.push(root);
  const home = join(root, "home");
  const binDir = join(root, "bin");
  const repo = join(root, repoFolderName);
  mkdirSync(home, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  mkdirSync(join(repo, ".claude"), { recursive: true });

  const env: Record<string, string> = {
    ...process.env,
    HOME: home,
    PATH: `${binDir}:${process.env.PATH ?? ""}`,
  };

  const git = (args: string[], cwd = repo): void => {
    const r = Bun.spawnSync(["git", ...args], { cwd, env, stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${r.stderr.toString()}`);
    }
  };

  git(["init", "-b", "main"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "Test User"]);
  git(["config", "commit.gpgsign", "false"]);
  git(["config", "tag.gpgsign", "false"]);
  writeFileSync(join(repo, "README.md"), "# Test Repo\n", "utf8");

  const defaultConfig = crewJson ?? {
    roles: {
      builder: { worker: "agy", model: "gemini-4-hydrogen-medium", machine: "local" },
      reviewer: { worker: "agy", model: "gemini-4-hydrogen-high", machine: "local" },
      "design-check": { worker: "agy", model: "gemini-3.8-flash-medium", machine: "local" },
      auditor: { worker: "claude", machine: "local" },
      remote: { worker: "agy", model: "gemini-4-hydrogen-medium", machine: "dev-pc" },
    },
    machines: { local: "local", "dev-pc": "ssh factory@dev-pc" },
    paths: { "dev-pc": "/srv/repo" },
  };
  writeFileSync(join(repo, ".claude", "crew.json"), JSON.stringify(defaultConfig, null, 2), "utf8");
  git(["add", "README.md", ".claude/crew.json"]);
  git(["commit", "-m", "initial commit"]);

  return { root, home, binDir, repo, env };
}

function installFakeAgy(binDir: string, scriptBody: string): void {
  const agyPath = join(binDir, "agy");
  writeFileSync(agyPath, `#!/usr/bin/env bash\nset -euo pipefail\n${scriptBody}\n`, "utf8");
  chmodSync(agyPath, 0o755);
}

function installFakeClaude(binDir: string, scriptBody: string): void {
  const path = join(binDir, "claude");
  writeFileSync(path, `#!/usr/bin/env bash\nset -euo pipefail\n${scriptBody}\n`, "utf8");
  chmodSync(path, 0o755);
}

function runCrew(
  t: TestEnv,
  args: string[],
  cwd = t.repo,
): { exitCode: number; stdout: string; stderr: string } {
  const proc = Bun.spawnSync([process.execPath, CREW_TS, ...args], {
    cwd,
    env: t.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: proc.exitCode ?? 1,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

function extractJobId(startStdout: string): string {
  const m = /Started job (\S+)/.exec(startStdout);
  if (!m || !m[1]) throw new Error(`Could not extract job id from:\n${startStdout}`);
  return m[1];
}

function gitIn(t: TestEnv, args: string[], cwd = t.repo): { exitCode: number; stdout: string } {
  const r = Bun.spawnSync(["git", ...args], { cwd, env: t.env, stdout: "pipe", stderr: "pipe" });
  return { exitCode: r.exitCode ?? 1, stdout: r.stdout.toString().trim() };
}

/** Process state from ps; a zombie (not yet reaped orphan) counts as gone, unlike process.kill(pid, 0). */
function isProcessRunning(pid: number): boolean {
  const out = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)], { stdout: "pipe", stderr: "ignore" });
  const state = out.stdout.toString().trim();
  return state !== "" && !state.startsWith("Z");
}

async function waitUntilGone(pid: number, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessRunning(pid)) return true;
    await Bun.sleep(20);
  }
  return !isProcessRunning(pid);
}

function writeJobRecord(t: TestEnv, id: string, overrides: Record<string, unknown>): string {
  mkdirSync(join(t.repo, ".crew", "jobs"), { recursive: true });
  mkdirSync(join(t.repo, ".crew", "logs"), { recursive: true });
  const file = join(t.repo, ".crew", "jobs", `${id}.json`);
  writeFileSync(
    file,
    JSON.stringify(
      {
        id,
        role: "builder",
        worker: "agy",
        model: null,
        machine: "local",
        machineTarget: "local",
        remotePath: null,
        branch: null,
        worktree: t.repo,
        briefFile: join(t.repo, "brief.md"),
        pid: null,
        start: new Date().toISOString(),
        end: null,
        exit: null,
        status: "running",
        conversationId: null,
        continuedFrom: null,
        logFile: join(t.repo, ".crew", "logs", `${id}.log`),
        stdoutFile: join(t.repo, ".crew", "logs", `${id}.stdout.json`),
        resultText: null,
        error: null,
        ...overrides,
      },
      null,
      2,
    ),
    "utf8",
  );
  return file;
}

function readJobRecord(t: TestEnv, id: string): { status: string; pid: number | null; error: { code: string } | null } {
  return JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${id}.json`), "utf8")) as {
    status: string;
    pid: number | null;
    error: { code: string } | null;
  };
}

function errorCode(stderr: string): string {
  return (JSON.parse(stderr.trim().split("\n").pop() ?? "{}") as { code: string }).code;
}

describe("crew job runner", () => {
  test("start -> wait (exit 0) -> result -> usage.jsonl -> .git/info/exclude", () => {
    const t = setupRepo();
    const argsLog = join(t.root, "agy-args.txt");
    installFakeAgy(
      t.binDir,
      `
printf '%s\n' "$@" > "${argsLog}"
cat <<'JSON'
{
  "conversation_id": "conv-123",
  "result": "Status: DONE\\nImplemented feature X.",
  "is_error": false,
  "usage": { "input_tokens": 120, "output_tokens": 45 }
}
JSON
`,
    );

    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Build feature X.\n", "utf8");

    const start = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/x"]);
    expect(start.exitCode).toBe(0);
    const jobId = extractJobId(start.stdout);
    expect(start.stdout).toContain(`wait ${jobId}`);

    const wait = runCrew(t, ["wait", jobId, "--timeout", "10s"]);
    expect(wait.exitCode).toBe(0);
    expect(wait.stdout).toContain(`result ${jobId}`);

    const res = runCrew(t, ["result", jobId]);
    expect(res.exitCode).toBe(0);
    expect(res.stdout.split("\n")[0]).toBe("Status: DONE");
    expect(res.stdout).toContain("Implemented feature X.");

    // Verify agy flags
    const recordedArgs = readFileSync(argsLog, "utf8");
    const argLines = recordedArgs.split("\n");
    const argAfter = (flag: string): string | undefined => argLines[argLines.indexOf(flag) + 1];
    expect(argAfter("--agent")).toBe("builder");
    expect(argAfter("--model")).toBe("gemini-4-hydrogen-medium");
    expect(argAfter("--output-format")).toBe("json");
    expect(argLines).toContain("--add-dir");
    expect(recordedArgs).toContain("--settings");

    // Verify .crew/ state and .git/info/exclude (never .gitignore)
    expect(existsSync(join(t.repo, ".gitignore"))).toBe(false);
    const exclude = readFileSync(join(t.repo, ".git", "info", "exclude"), "utf8");
    expect(exclude).toContain(".crew/");

    const jobJson = JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${jobId}.json`), "utf8")) as {
      role: string;
      worker: string;
      model: string;
      machine: string;
      branch: string;
      conversationId: string;
      exit: number;
    };
    expect(jobJson.role).toBe("builder");
    expect(jobJson.worker).toBe("agy");
    expect(jobJson.model).toBe("gemini-4-hydrogen-medium");
    expect(jobJson.machine).toBe("local");
    expect(jobJson.branch).toBe("feat/x");
    expect(jobJson.conversationId).toBe("conv-123");
    expect(jobJson.exit).toBe(0);

    const usageLines = readFileSync(join(t.repo, ".crew", "usage.jsonl"), "utf8").trim().split("\n");
    expect(usageLines.length).toBe(1);
    const usageRec = JSON.parse(usageLines[0] ?? "{}") as {
      role: string;
      model: string;
      usage: { input_tokens: number; output_tokens: number };
    };
    expect(usageRec.role).toBe("builder");
    expect(usageRec.model).toBe("gemini-4-hydrogen-medium");
    expect(usageRec.usage.input_tokens).toBe(120);
    expect(usageRec.usage.output_tokens).toBe(45);
  });

  test("exit code 1 for invalid commands and an unknown worker", () => {
    const t = setupRepo({ roles: { auditor: { worker: "nope", machine: "local" } }, machines: { local: "local" } });
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Audit repo.\n", "utf8");

    const badCmd = runCrew(t, ["bogus"]);
    expect(badCmd.exitCode).toBe(1);
    const badErr = JSON.parse(badCmd.stderr) as { code: string; message: string; fix: string };
    expect(badErr.code).toBe("UNKNOWN_COMMAND");

    const claudeCmd = runCrew(t, ["start", "--role", "auditor", "--brief", briefPath]);
    expect(claudeCmd.exitCode).toBe(1);
    const claudeErr = JSON.parse(claudeCmd.stderr) as { code: string; message: string; fix: string };
    expect(claudeErr.code).toBe("UNKNOWN_WORKER");
    expect(claudeErr.message).toContain('"nope"');
    expect(claudeErr.fix.length).toBeGreaterThan(0);
  });

  test("exit code 2 when wait times out, and exit code 4 on cancel", async () => {
    const t = setupRepo();
    installFakeAgy(
      t.binDir,
      `
sleep 30
echo '{"result":"Status: DONE"}'
`,
    );
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Long task.\n", "utf8");

    const start = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/slow"]);
    expect(start.exitCode).toBe(0);
    const jobId = extractJobId(start.stdout);

    const waitStillRunning = runCrew(t, ["wait", jobId, "--timeout", "150ms"]);
    expect(waitStillRunning.exitCode).toBe(2);
    expect(waitStillRunning.stdout).toContain("still running");

    const cancel = runCrew(t, ["cancel", jobId]);
    expect(cancel.exitCode).toBe(0);
    expect(cancel.stdout).toContain(`Canceled job ${jobId}`);

    const waitCanceled = runCrew(t, ["wait", jobId, "--timeout", "1s"]);
    expect(waitCanceled.exitCode).toBe(4);

    // Give OS a moment to reap killed process group
    await Bun.sleep(50);
    const status = runCrew(t, ["status", jobId]);
    expect(status.exitCode).toBe(0);
    expect(status.stdout).toContain("Status: canceled");
  });

  test("exit code 3 on worker failure or empty response", () => {
    const t = setupRepo();
    installFakeAgy(
      t.binDir,
      `
echo '{"is_error":true,"result":"boom"}'
exit 1
`,
    );
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Fail task.\n", "utf8");

    const start = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/fail"]);
    expect(start.exitCode).toBe(0);
    const jobId = extractJobId(start.stdout);

    const wait = runCrew(t, ["wait", jobId, "--timeout", "10s"]);
    expect(wait.exitCode).toBe(3);

    // Also test exit 0 with empty response (not "accepted" as done)
    installFakeAgy(t.binDir, `echo '{"result":""}'`);
    const start2 = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/empty"]);
    expect(start2.exitCode).toBe(0);
    const jobId2 = extractJobId(start2.stdout);
    const wait2 = runCrew(t, ["wait", jobId2, "--timeout", "10s"]);
    expect(wait2.exitCode).toBe(3);
  });

  test("exit code 5 (attention) and --continue passes --conversation <id>", () => {
    const t = setupRepo();
    const argsLog = join(t.root, "agy-continue-args.txt");
    installFakeAgy(
      t.binDir,
      `
cat <<'JSON'
{
  "conversation_id": "conv-resumable-99",
  "subtype": "timeout",
  "result": "Partial progress saved."
}
JSON
`,
    );
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Complex task.\n", "utf8");

    const start1 = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/cont"]);
    expect(start1.exitCode).toBe(0);
    const jobId1 = extractJobId(start1.stdout);

    const wait1 = runCrew(t, ["wait", jobId1, "--timeout", "10s"]);
    expect(wait1.exitCode).toBe(5);
    expect(wait1.stdout).toContain(`--continue ${jobId1}`);

    // Now switch fake agy to succeed and record args
    installFakeAgy(
      t.binDir,
      `
printf '%s\n' "$@" > "${argsLog}"
echo '{"conversation_id":"conv-resumable-99","result":"Status: DONE\\nFinished after continue."}'
`,
    );
    const start2 = runCrew(t, [
      "start",
      "--role",
      "builder",
      "--brief",
      briefPath,
      "--continue",
      jobId1,
    ]);
    expect(start2.exitCode).toBe(0);
    const jobId2 = extractJobId(start2.stdout);

    const wait2 = runCrew(t, ["wait", jobId2, "--timeout", "10s"]);
    expect(wait2.exitCode).toBe(0);

    const recordedArgs = readFileSync(argsLog, "utf8");
    expect(recordedArgs).toContain("--conversation");
    expect(recordedArgs).toContain("conv-resumable-99");
  });

  test("worktree create, reuse, dirty-workspace refusal, and clean", () => {
    const t = setupRepo();
    installFakeAgy(t.binDir, `echo '{"conversation_id":"c1","result":"Status: DONE\\nok"}'`);
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");

    // 1. Builder creates branch worktree
    const b1 = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/wt"]);
    expect(b1.exitCode).toBe(0);
    const b1Id = extractJobId(b1.stdout);
    expect(runCrew(t, ["wait", b1Id, "--timeout", "10s"]).exitCode).toBe(0);
    const b1Job = JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${b1Id}.json`), "utf8")) as {
      worktree: string;
    };
    expect(existsSync(b1Job.worktree)).toBe(true);

    // 2. Clean builder worktree can be reused
    const b2 = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/wt"]);
    expect(b2.exitCode).toBe(0);
    const b2Id = extractJobId(b2.stdout);
    expect(runCrew(t, ["wait", b2Id, "--timeout", "10s"]).exitCode).toBe(0);
    const b2Job = JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${b2Id}.json`), "utf8")) as {
      worktree: string;
    };
    expect(b2Job.worktree).toBe(b1Job.worktree);

    // 3. Dirty builder worktree refuses a fresh job
    writeFileSync(join(b1Job.worktree, "uncommitted.txt"), "dirty\n", "utf8");
    const dirty = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/wt"]);
    expect(dirty.exitCode).toBe(1);
    const dirtyErr = JSON.parse(dirty.stderr) as { code: string };
    expect(dirtyErr.code).toBe("DIRTY_WORKSPACE");

    // 4. Reviewer gets a detached worktree
    const rev = runCrew(t, ["start", "--role", "reviewer", "--brief", briefPath, "--branch", "feat/wt"]);
    expect(rev.exitCode).toBe(0);
    const revId = extractJobId(rev.stdout);
    expect(runCrew(t, ["wait", revId, "--timeout", "10s"]).exitCode).toBe(0);
    const revJob = JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${revId}.json`), "utf8")) as {
      worktree: string;
    };
    expect(existsSync(revJob.worktree)).toBe(true);

    // 5. Commit a change on feat/wt so it is unmerged, then run clean:
    // reviewer worktree is removed, unmerged builder worktree is kept
    Bun.spawnSync(["git", "add", "uncommitted.txt"], { cwd: b1Job.worktree, env: t.env });
    Bun.spawnSync(["git", "commit", "-m", "work on feat/wt"], { cwd: b1Job.worktree, env: t.env });

    const clean1 = runCrew(t, ["clean"]);
    expect(clean1.exitCode).toBe(0);
    expect(existsSync(revJob.worktree)).toBe(false);
    expect(existsSync(b1Job.worktree)).toBe(true);

    // 6. Merge feat/wt into main, then clean removes the builder worktree too
    Bun.spawnSync(["git", "merge", "--no-ff", "feat/wt", "-m", "merge feat/wt"], {
      cwd: t.repo,
      env: t.env,
    });
    const clean2 = runCrew(t, ["clean"]);
    expect(clean2.exitCode).toBe(0);
    expect(existsSync(b1Job.worktree)).toBe(false);
  });

  test("clean removes builder worktree when branch is deleted on origin", () => {
    const t = setupRepo();
    const bareOrigin = join(t.root, "origin.git");
    Bun.spawnSync(["git", "init", "--bare", bareOrigin], { env: t.env });
    Bun.spawnSync(["git", "remote", "add", "origin", bareOrigin], { cwd: t.repo, env: t.env });
    Bun.spawnSync(["git", "push", "-u", "origin", "main"], { cwd: t.repo, env: t.env });

    installFakeAgy(t.binDir, `echo '{"conversation_id":"c1","result":"Status: DONE\\nok"}'`);
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");

    const start = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/remote-del"]);
    expect(start.exitCode).toBe(0);
    const jobId = extractJobId(start.stdout);
    expect(runCrew(t, ["wait", jobId, "--timeout", "10s"]).exitCode).toBe(0);
    const job = JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${jobId}.json`), "utf8")) as {
      worktree: string;
    };

    writeFileSync(join(job.worktree, "file.txt"), "hello\n", "utf8");
    Bun.spawnSync(["git", "add", "file.txt"], { cwd: job.worktree, env: t.env });
    Bun.spawnSync(["git", "commit", "-m", "feat commit"], { cwd: job.worktree, env: t.env });
    Bun.spawnSync(["git", "push", "-u", "origin", "feat/remote-del"], { cwd: job.worktree, env: t.env });
    // Delete branch on origin (without pruning local remote-tracking ref)
    Bun.spawnSync(["git", "push", "origin", "--delete", "feat/remote-del"], { cwd: t.repo, env: t.env });

    const clean = runCrew(t, ["clean"]);
    expect(clean.exitCode).toBe(0);
    expect(existsSync(job.worktree)).toBe(false);
  });

  test("remote ssh start -> list -> status -> wait -> result -> cancel via fake ssh on PATH", async () => {
    const t = setupRepo();
    const remoteRepo = join(t.root, "remote repo");
    mkdirSync(join(remoteRepo, ".claude"), { recursive: true });

    const rGit = (args: string[], cwd = remoteRepo): void => {
      const r = Bun.spawnSync(["git", ...args], { cwd, env: t.env, stdout: "pipe", stderr: "pipe" });
      if (r.exitCode !== 0) {
        throw new Error(`remote git ${args.join(" ")} failed: ${r.stderr.toString()}`);
      }
    };

    const remoteConfig = {
      roles: {
        remote: { worker: "agy", model: "gemini-4-hydrogen-medium", machine: "dev-pc" },
      },
      machines: { local: "local", "dev-pc": "ssh -p 2222 factory@dev-pc" },
      paths: { "dev-pc": remoteRepo },
    };
    rGit(["init", "-b", "main"]);
    rGit(["config", "user.email", "test@example.com"]);
    rGit(["config", "user.name", "Test User"]);
    rGit(["config", "commit.gpgsign", "false"]);
    writeFileSync(join(remoteRepo, "README.md"), "# Remote\n", "utf8");
    writeFileSync(join(remoteRepo, "..foo.md"), "Remote dotdot brief.\n", "utf8");
    writeFileSync(join(remoteRepo, ".claude", "crew.json"), JSON.stringify(remoteConfig, null, 2), "utf8");
    rGit(["add", "README.md", "..foo.md", ".claude/crew.json"]);
    rGit(["commit", "-m", "remote init"]);

    // Point local repo's dev-pc path to remoteRepo
    writeFileSync(
      join(t.repo, ".claude", "crew.json"),
      JSON.stringify(
        {
          roles: {
            builder: { worker: "agy", model: "gemini-4-hydrogen-medium", machine: "local" },
            remote: { worker: "agy", model: "gemini-4-hydrogen-medium", machine: "dev-pc" },
          },
          machines: { local: "local", "dev-pc": "ssh -p 2222 factory@dev-pc" },
          paths: { "dev-pc": remoteRepo },
        },
        null,
        2,
      ),
      "utf8",
    );

    const sshLog = join(t.root, "ssh-calls.log");
    const sshBin = join(t.binDir, "ssh");
    writeFileSync(
      sshBin,
      `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "${sshLog}"
remote_cmd="\${@: -1}"
rewritten="\${remote_cmd//claude-agent-crew\\/runner\\/crew.ts/${CREW_TS}}"
bash -c "$rewritten"
`,
      "utf8",
    );
    chmodSync(sshBin, 0o755);

    installFakeAgy(
      t.binDir,
      `echo '{"conversation_id":"remote-conv-1","result":"Status: DONE\\nRemote work done."}'`,
    );

    // Use a brief file named ..foo.md inside repoRoot (must be sent as relative "..foo.md")
    const dotdotBrief = join(t.repo, "..foo.md");
    writeFileSync(dotdotBrief, "Remote dotdot brief.\n", "utf8");

    const start = runCrew(t, [
      "start",
      "--role",
      "remote",
      "--brief",
      dotdotBrief,
      "--branch",
      "feat/ssh",
      "--timeout",
      "15m",
    ]);
    expect(start.exitCode).toBe(0);
    const jobId = extractJobId(start.stdout);
    expect(start.stdout).toContain(`wait ${jobId}`);

    const sshCalls = readFileSync(sshLog, "utf8");
    expect(sshCalls).toContain("-p 2222 factory@dev-pc");
    expect(sshCalls).toContain(`cd '${remoteRepo}' && `);
    expect(sshCalls).toContain("'--brief' '..foo.md'");
    expect(sshCalls).toContain("'--local'");
    expect(sshCalls).toContain("'--branch' 'feat/ssh'");
    expect(sshCalls).toContain("'--timeout' '15m'");

    // Local JobRecord must exist with remotePath set
    const localRecord = JSON.parse(
      readFileSync(join(t.repo, ".crew", "jobs", `${jobId}.json`), "utf8"),
    ) as { remotePath: string | null; machine: string; status: string };
    expect(localRecord.remotePath).toBe(remoteRepo);
    expect(localRecord.machine).toBe("dev-pc");

    // list shows the remote job
    const listRes = runCrew(t, ["list"]);
    expect(listRes.exitCode).toBe(0);
    expect(listRes.stdout).toContain(jobId);

    // wait, status, and result proxy over SSH
    const wait = runCrew(t, ["wait", jobId, "--timeout", "10s"]);
    expect(wait.exitCode).toBe(0);
    expect(wait.stdout).toContain(`Job ${jobId} done.`);

    const status = runCrew(t, ["status", jobId]);
    expect(status.exitCode).toBe(0);
    expect(status.stdout).toContain("Status: done");

    const result = runCrew(t, ["result", jobId]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Status: DONE");
    expect(result.stdout).toContain("Remote work done.");

    // Also test remote cancel
    installFakeAgy(t.binDir, `sleep 30\necho '{"result":"Status: DONE"}'`);
    const startSlow = runCrew(t, [
      "start",
      "--role",
      "remote",
      "--brief",
      dotdotBrief,
      "--branch",
      "feat/ssh-cancel",
    ]);
    expect(startSlow.exitCode).toBe(0);
    const slowId = extractJobId(startSlow.stdout);

    const cancelRes = runCrew(t, ["cancel", slowId]);
    expect(cancelRes.stderr).toBe("");
    expect(cancelRes.exitCode).toBe(0);
    expect(cancelRes.stdout).toContain(`Canceled job ${slowId}`);

    await Bun.sleep(50);
    const slowResult = runCrew(t, ["result", slowId]);
    expect(slowResult.exitCode).toBe(4);
    expect(slowResult.stdout).toContain("Status: CANCELED");
  });

  test("worktree safety: refuses branches checked out in repoRoot or external worktrees, and clean ignores external paths", () => {
    const t = setupRepo();
    const agyMarker = join(t.root, "agy-ran.txt");
    installFakeAgy(
      t.binDir,
      `touch "${agyMarker}"\necho '{"conversation_id":"c1","result":"Status: DONE\\nok"}'`,
    );
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");

    // 1. Refuse --branch main when main is checked out in repoRoot
    const mainStart = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "main"]);
    expect(mainStart.exitCode).toBe(1);
    const mainErr = JSON.parse(mainStart.stderr) as { code: string };
    expect(mainErr.code).toBe("BRANCH_CHECKED_OUT_ELSEWHERE");
    expect(existsSync(agyMarker)).toBe(false);

    // 2. Refuse branch checked out in a human's separate worktree outside .crew/worktrees/
    const humanWt = join(t.root, "human-wt");
    const addWt = Bun.spawnSync(["git", "worktree", "add", "-b", "feat/human", humanWt, "HEAD"], {
      cwd: t.repo,
      env: t.env,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(addWt.exitCode).toBe(0);

    const humanStart = runCrew(t, [
      "start",
      "--role",
      "builder",
      "--brief",
      briefPath,
      "--branch",
      "feat/human",
    ]);
    expect(humanStart.exitCode).toBe(1);
    const humanErr = JSON.parse(humanStart.stderr) as { code: string };
    expect(humanErr.code).toBe("BRANCH_CHECKED_OUT_ELSEWHERE");
    expect(existsSync(agyMarker)).toBe(false);

    // 3. Even if a JobRecord points to humanWt and feat/human is merged, clean never removes humanWt
    mkdirSync(join(t.repo, ".crew", "jobs"), { recursive: true });
    writeFileSync(
      join(t.repo, ".crew", "jobs", "bogus-human-1.json"),
      JSON.stringify(
        {
          id: "bogus-human-1",
          role: "builder",
          worker: "agy",
          model: null,
          machine: "local",
          machineTarget: "local",
          remotePath: null,
          branch: "feat/human",
          worktree: humanWt,
          briefFile: briefPath,
          pid: null,
          start: new Date().toISOString(),
          end: new Date().toISOString(),
          exit: 0,
          status: "done",
          conversationId: null,
          continuedFrom: null,
          logFile: "",
          stdoutFile: "",
          resultText: "ok",
          error: null,
        },
        null,
        2,
      ),
      "utf8",
    );

    const cleanRes = runCrew(t, ["clean"]);
    expect(cleanRes.exitCode).toBe(0);
    expect(existsSync(humanWt)).toBe(true);
    expect(cleanRes.stdout).toContain("outside .crew/worktrees/");
  });

  test("clean never removes dirty 0-commit builder worktrees, dirty reviewer worktrees, or running worktrees; removes locally deleted branches", () => {
    const t = setupRepo();
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");

    // 1. Builder fails before making any commit (0 commits ahead of main), leaving dirty file
    installFakeAgy(
      t.binDir,
      `
echo "important uncommitted work" > uncommitted-builder.txt
echo '{"is_error":true,"result":"failed mid-task"}'
exit 1
`,
    );
    const failStart = runCrew(t, ["start", "--role", "builder", "--brief", briefPath]);
    expect(failStart.exitCode).toBe(0);
    const failId = extractJobId(failStart.stdout);
    expect(runCrew(t, ["wait", failId, "--timeout", "10s"]).exitCode).toBe(3);

    const failJob = JSON.parse(
      readFileSync(join(t.repo, ".crew", "jobs", `${failId}.json`), "utf8"),
    ) as { worktree: string };
    expect(existsSync(join(failJob.worktree, "uncommitted-builder.txt"))).toBe(true);

    // 2. Reviewer creates a detached worktree and leaves it dirty
    installFakeAgy(
      t.binDir,
      `
echo "reviewer scratch" > scratch.txt
echo '{"conversation_id":"rev-1","result":"Status: DONE\\nreviewed"}'
`,
    );
    const revStart = runCrew(t, ["start", "--role", "reviewer", "--brief", briefPath, "--branch", "main"]);
    expect(revStart.exitCode).toBe(0);
    const revId = extractJobId(revStart.stdout);
    expect(runCrew(t, ["wait", revId, "--timeout", "10s"]).exitCode).toBe(0);
    const revJob = JSON.parse(
      readFileSync(join(t.repo, ".crew", "jobs", `${revId}.json`), "utf8"),
    ) as { worktree: string };

    // Verify reviewer worktree is detached
    const symRef = Bun.spawnSync(["git", "symbolic-ref", "-q", "HEAD"], {
      cwd: revJob.worktree,
      env: t.env,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(symRef.exitCode).not.toBe(0);

    // 3. Running job's worktree is kept by clean
    installFakeAgy(t.binDir, `sleep 30\necho '{"result":"Status: DONE"}'`);
    const slowStart = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/running-wt"]);
    expect(slowStart.exitCode).toBe(0);
    const slowId = extractJobId(slowStart.stdout);
    const slowJob = JSON.parse(
      readFileSync(join(t.repo, ".crew", "jobs", `${slowId}.json`), "utf8"),
    ) as { worktree: string };

    const clean1 = runCrew(t, ["clean"]);
    expect(clean1.exitCode).toBe(0);
    expect(existsSync(join(failJob.worktree, "uncommitted-builder.txt"))).toBe(true);
    expect(existsSync(join(revJob.worktree, "scratch.txt"))).toBe(true);
    expect(existsSync(slowJob.worktree)).toBe(true);

    expect(runCrew(t, ["cancel", slowId]).exitCode).toBe(0);

    // 4. Clean removes builder worktree when local branch was deleted
    installFakeAgy(t.binDir, `echo '{"conversation_id":"c-del","result":"Status: DONE\\nok"}'`);
    const delStart = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/local-del"]);
    expect(delStart.exitCode).toBe(0);
    const delId = extractJobId(delStart.stdout);
    expect(runCrew(t, ["wait", delId, "--timeout", "10s"]).exitCode).toBe(0);
    const delJob = JSON.parse(
      readFileSync(join(t.repo, ".crew", "jobs", `${delId}.json`), "utf8"),
    ) as { worktree: string };

    writeFileSync(join(delJob.worktree, "committed.txt"), "hi\n", "utf8");
    Bun.spawnSync(["git", "add", "committed.txt"], { cwd: delJob.worktree, env: t.env });
    Bun.spawnSync(["git", "commit", "-m", "temp commit"], { cwd: delJob.worktree, env: t.env });
    // Detach the worktree and delete the local branch ref
    Bun.spawnSync(["git", "checkout", "--detach"], { cwd: delJob.worktree, env: t.env });
    Bun.spawnSync(["git", "branch", "-D", "feat/local-del"], { cwd: t.repo, env: t.env });

    // The commit is now reachable from no ref: clean must keep the worktree and say why.
    const clean2 = runCrew(t, ["clean"]);
    expect(clean2.exitCode).toBe(0);
    expect(existsSync(delJob.worktree)).toBe(true);
    expect(existsSync(join(delJob.worktree, "committed.txt"))).toBe(true);
    expect(clean2.stdout).toContain(`- kept: ${delJob.worktree}`);
    expect(clean2.stdout).toContain("no branch or tag contains");

    // Once a branch holds that commit again, nothing can be lost and clean removes the worktree.
    expect(gitIn(t, ["branch", "rescued", "HEAD"], delJob.worktree).exitCode).toBe(0);
    const clean3 = runCrew(t, ["clean"]);
    expect(clean3.exitCode).toBe(0);
    expect(existsSync(delJob.worktree)).toBe(false);
    expect(gitIn(t, ["log", "-1", "--format=%s", "rescued"]).stdout).toBe("temp commit");
  });

  test("concurrent builder start on the same branch/worktree is rejected with WORKTREE_IN_USE", () => {
    const t = setupRepo();
    installFakeAgy(t.binDir, `sleep 30\necho '{"result":"Status: DONE"}'`);
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");

    const s1 = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/shared"]);
    expect(s1.exitCode).toBe(0);
    const id1 = extractJobId(s1.stdout);

    // Worktree is still clean (sleep 30 wrote no files), yet second start must be refused
    const s2 = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/shared"]);
    expect(s2.exitCode).toBe(1);
    const err2 = JSON.parse(s2.stderr) as { code: string };
    expect(err2.code).toBe("WORKTREE_IN_USE");

    expect(runCrew(t, ["cancel", id1]).exitCode).toBe(0);
  });

  test("cancel right after start always ends the job as canceled, never as a worker error, and leaves only job records", () => {
    // On Linux the supervisor often sees its worker die of the cancel's signal before its own signal handler has
    // run. It then recorded WORKER_FAILED (exit 143) and `cancel` exited 1. The race is in timing, so repeat it.
    const t = setupRepo();
    installFakeAgy(t.binDir, `sleep 30\necho '{"result":"Status: DONE"}'`);
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");

    for (let n = 0; n < 8; n++) {
      const start = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", `feat/cancel-${n}`]);
      expect(start.exitCode).toBe(0);
      const id = extractJobId(start.stdout);

      const cancel = runCrew(t, ["cancel", id]);
      expect(cancel.stderr).toBe("");
      expect(cancel.exitCode).toBe(0);
      expect(cancel.stdout).toContain(`Canceled job ${id}`);

      const record = JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${id}.json`), "utf8")) as {
        status: string;
        error: unknown;
      };
      expect(record.status).toBe("canceled");
      expect(record.error).toBeNull();
      expect(runCrew(t, ["wait", id, "--timeout", "1s"]).exitCode).toBe(4);
    }
    expect(readdirSync(join(t.repo, ".crew", "jobs")).filter((name) => !name.endsWith(".json"))).toEqual([]);
  }, 30_000);

  test("cancel kills grandchild processes in the process group even if worker ignores SIGTERM, and refuses finished jobs", async () => {
    const t = setupRepo();
    const grandchildPidFile = join(t.root, "grandchild.pid");
    installFakeAgy(
      t.binDir,
      `
trap '' TERM
sleep 60 &
echo "$!" > "${grandchildPidFile}"
wait
`,
    );
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Ignore SIGTERM.\n", "utf8");

    const start = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/sigkill"]);
    expect(start.exitCode).toBe(0);
    const jobId = extractJobId(start.stdout);

    // Wait for grandchild PID file to appear
    const deadline = Date.now() + 3000;
    let grandchildPid = 0;
    while (Date.now() < deadline) {
      if (existsSync(grandchildPidFile)) {
        const raw = readFileSync(grandchildPidFile, "utf8").trim();
        if (raw && Number(raw) > 0) {
          grandchildPid = Number(raw);
          break;
        }
      }
      await Bun.sleep(25);
    }
    expect(grandchildPid).toBeGreaterThan(0);

    const cancel = runCrew(t, ["cancel", jobId]);
    expect(cancel.exitCode).toBe(0);

    // Grandchild process in the group must be dead (a zombie awaiting reaping counts as dead)
    expect(await waitUntilGone(grandchildPid)).toBe(true);

    // Canceling an already-finished "done" job must not overwrite "done"
    installFakeAgy(t.binDir, `echo '{"conversation_id":"c-done","result":"Status: DONE\\nok"}'`);
    const startDone = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/already-done"]);
    expect(startDone.exitCode).toBe(0);
    const doneId = extractJobId(startDone.stdout);
    expect(runCrew(t, ["wait", doneId, "--timeout", "10s"]).exitCode).toBe(0);

    const cancelDone = runCrew(t, ["cancel", doneId]);
    expect(cancelDone.exitCode).toBe(1);
    const cancelErr = JSON.parse(cancelDone.stderr) as { code: string };
    expect(cancelErr.code).toBe("JOB_NOT_RUNNING");

    const doneRecord = JSON.parse(
      readFileSync(join(t.repo, ".crew", "jobs", `${doneId}.json`), "utf8"),
    ) as { status: string };
    expect(doneRecord.status).toBe("done");
  });

  test("timeout without conversationId enters error (exit 3), and continue command shell-quotes brief path with spaces", () => {
    const t = setupRepo(undefined, "repo with spaces");
    const briefPath = join(t.repo, "my brief.md");
    writeFileSync(briefPath, "Task with spaces.\n", "utf8");

    // 1. Timeout without conversationId (stderr-matched, non-JSON) -> error (exit 3), no --continue
    installFakeAgy(
      t.binDir,
      `
echo "Operation timed out waiting for model" >&2
exit 1
`,
    );
    const startNoConv = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/no-conv"]);
    expect(startNoConv.exitCode).toBe(0);
    const noConvId = extractJobId(startNoConv.stdout);

    const waitNoConv = runCrew(t, ["wait", noConvId, "--timeout", "10s"]);
    expect(waitNoConv.exitCode).toBe(3);
    expect(waitNoConv.stdout).not.toContain("--continue");

    const resNoConv = runCrew(t, ["result", noConvId]);
    expect(resNoConv.exitCode).toBe(3);
    expect(resNoConv.stdout).not.toContain("--continue");

    // 2. Resumable timeout with conversationId in repo path containing spaces -> shell-quoted Next command works
    installFakeAgy(
      t.binDir,
      `echo '{"conversation_id":"conv-spaces-1","subtype":"timeout","result":"Paused."}'`,
    );
    const startSpaces = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/spaces"]);
    expect(startSpaces.exitCode).toBe(0);
    const spacesId = extractJobId(startSpaces.stdout);

    const waitSpaces = runCrew(t, ["wait", spacesId, "--timeout", "10s"]);
    expect(waitSpaces.exitCode).toBe(5);
    const resSpaces = runCrew(t, ["result", spacesId]);
    expect(resSpaces.exitCode).toBe(5);

    const nextLine = resSpaces.stdout.split("\n").find((l) => l.startsWith("Next: "));
    expect(nextLine).toBeDefined();
    const nextCmd = (nextLine ?? "").slice("Next: ".length);
    expect(nextCmd).toContain(`'${briefPath}'`);

    // Actually execute the printed Next command through bash to prove quoting works
    installFakeAgy(
      t.binDir,
      `echo '{"conversation_id":"conv-spaces-1","result":"Status: DONE\\nResumed ok."}'`,
    );
    const rewrittenCmd = nextCmd.replace("bun claude-agent-crew/runner/crew.ts", `bun ${CREW_TS}`);
    const resumed = Bun.spawnSync(["bash", "-c", rewrittenCmd], {
      cwd: t.repo,
      env: t.env,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(resumed.exitCode).toBe(0);
    const resumedId = extractJobId(resumed.stdout.toString());
    expect(runCrew(t, ["wait", resumedId, "--timeout", "10s"]).exitCode).toBe(0);
  });

  test("list, no-arg status, result exit codes (2, 4, 5), syncJobLiveness crash recovery, and missing agy log", async () => {
    const t = setupRepo();
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");

    // Empty list and no-arg status
    const emptyList = runCrew(t, ["list"]);
    expect(emptyList.exitCode).toBe(0);
    expect(emptyList.stdout).toContain("No crew jobs recorded.");

    const emptyStatus = runCrew(t, ["status"]);
    expect(emptyStatus.exitCode).toBe(0);
    expect(emptyStatus.stdout).toContain("No crew jobs recorded.");

    // result exit code 2 while running, 4 when canceled
    installFakeAgy(t.binDir, `sleep 30\necho '{"result":"Status: DONE"}'`);
    const sRun = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/res-codes"]);
    expect(sRun.exitCode).toBe(0);
    const runId = extractJobId(sRun.stdout);

    const resRunning = runCrew(t, ["result", runId]);
    expect(resRunning.exitCode).toBe(2);
    const runningErr = JSON.parse(resRunning.stderr) as { code: string };
    expect(runningErr.code).toBe("JOB_STILL_RUNNING");

    // list and no-arg status show the running job
    const listOut = runCrew(t, ["list"]);
    expect(listOut.exitCode).toBe(0);
    expect(listOut.stdout).toContain(runId);
    const statusNoArg = runCrew(t, ["status"]);
    expect(statusNoArg.exitCode).toBe(0);
    expect(statusNoArg.stdout).toContain(runId);

    expect(runCrew(t, ["cancel", runId]).exitCode).toBe(0);
    await Bun.sleep(50);
    const resCanceled = runCrew(t, ["result", runId]);
    expect(resCanceled.exitCode).toBe(4);
    expect(resCanceled.stdout).toContain("Status: CANCELED");

    // syncJobLiveness crash recovery: dead PID AND recycled unrelated PID
    const jobPath = join(t.repo, ".crew", "jobs", `${runId}.json`);
    const baseRec = JSON.parse(readFileSync(jobPath, "utf8")) as Record<string, unknown>;
    writeFileSync(
      jobPath,
      JSON.stringify({ ...baseRec, status: "running", end: null, exit: null, pid: 9999999 }, null, 2),
      "utf8",
    );
    const crashedDead = runCrew(t, ["wait", runId, "--timeout", "1s"]);
    expect(crashedDead.exitCode).toBe(3);

    // Now test recycled PID (an unrelated running sleep process)
    const sleepProc = Bun.spawn(["sleep", "30"], { stdout: "ignore", stderr: "ignore" });
    spawnedPids.push(sleepProc.pid);
    writeFileSync(
      jobPath,
      JSON.stringify({ ...baseRec, status: "running", end: null, exit: null, pid: sleepProc.pid }, null, 2),
      "utf8",
    );
    const crashedRecycled = runCrew(t, ["result", runId]);
    expect(crashedRecycled.exitCode).toBe(3);
    expect(crashedRecycled.stdout).toContain("Status: ERROR");

    // Missing agy on PATH writes log file and error status instead of missing log
    const noAgyBin = join(t.root, "no-agy-bin");
    mkdirSync(noAgyBin, { recursive: true });
    for (const tool of ["git", "ps"]) {
      const bin = Bun.which(tool);
      if (bin) symlinkSync(bin, join(noAgyBin, tool));
    }
    const noAgyEnv: TestEnv = {
      ...t,
      env: { ...t.env, PATH: noAgyBin },
    };
    const noAgyStart = runCrew(noAgyEnv, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/no-agy"]);
    expect(noAgyStart.exitCode).toBe(0);
    const noAgyId = extractJobId(noAgyStart.stdout);
    const noAgyWait = runCrew(noAgyEnv, ["wait", noAgyId, "--timeout", "5s"]);
    expect(noAgyWait.exitCode).toBe(3);
    const logFile = join(t.repo, ".crew", "logs", `${noAgyId}.log`);
    expect(existsSync(logFile)).toBe(true);
    expect(readFileSync(logFile, "utf8").length).toBeGreaterThan(0);
  });

  test("CLI validation, --help flags, _exec error payload, and parseAgyOutput fallback ignoring trailing primitives", () => {
    const t = setupRepo();
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");

    // --help works on root and subcommands
    expect(runCrew(t, ["--help"]).exitCode).toBe(0);
    expect(runCrew(t, ["start", "--help"]).exitCode).toBe(0);
    expect(runCrew(t, ["list", "--help"]).exitCode).toBe(0);

    // start input validation errors
    const missingRole = runCrew(t, ["start", "--brief", briefPath]);
    expect(missingRole.exitCode).toBe(1);
    expect((JSON.parse(missingRole.stderr) as { code: string }).code).toBe("MISSING_ROLE");

    const missingBrief = runCrew(t, ["start", "--role", "builder"]);
    expect(missingBrief.exitCode).toBe(1);
    expect((JSON.parse(missingBrief.stderr) as { code: string }).code).toBe("MISSING_BRIEF");

    const badBrief = runCrew(t, ["start", "--role", "builder", "--brief", join(t.repo, "nope.md")]);
    expect(badBrief.exitCode).toBe(1);
    expect((JSON.parse(badBrief.stderr) as { code: string }).code).toBe("BRIEF_NOT_FOUND");

    const badRole = runCrew(t, ["start", "--role", "wizard", "--brief", briefPath]);
    expect(badRole.exitCode).toBe(1);
    expect((JSON.parse(badRole.stderr) as { code: string }).code).toBe("UNKNOWN_ROLE");

    const badTimeout = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--timeout", "bogus"]);
    expect(badTimeout.exitCode).toBe(1);
    expect((JSON.parse(badTimeout.stderr) as { code: string }).code).toBe("INVALID_TIMEOUT");

    const zeroTimeout = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--timeout", "0s"]);
    expect(zeroTimeout.exitCode).toBe(1);
    expect((JSON.parse(zeroTimeout.stderr) as { code: string }).code).toBe("INVALID_TIMEOUT");

    const unknownFlag = runCrew(t, ["start", "--bogus", "1"]);
    expect(unknownFlag.exitCode).toBe(1);
    expect((JSON.parse(unknownFlag.stderr) as { code: string }).code).toBe("UNKNOWN_FLAG");

    const extraArg = runCrew(t, ["list", "extra"]);
    expect(extraArg.exitCode).toBe(1);
    expect((JSON.parse(extraArg.stderr) as { code: string }).code).toBe("UNEXPECTED_ARGUMENT");

    // _exec with missing job-id emits structured JSON error
    const execNoId = runCrew(t, ["_exec"]);
    expect(execNoId.exitCode).toBe(1);
    expect((JSON.parse(execNoId.stderr) as { code: string }).code).toBe("MISSING_JOB_ID");

    // parseAgyOutput fallback skips trailing JSON primitives like 0 or "ok"
    installFakeAgy(
      t.binDir,
      `
echo "Diagnostic log line"
echo '{"conversation_id":"c-fb","result":"Status: DONE\\nFound object."}'
echo '0'
echo '"ok"'
`,
    );
    const fbStart = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/fallback"]);
    expect(fbStart.exitCode).toBe(0);
    const fbId = extractJobId(fbStart.stdout);
    expect(runCrew(t, ["wait", fbId, "--timeout", "10s"]).exitCode).toBe(0);
    const fbRes = runCrew(t, ["result", fbId]);
    expect(fbRes.exitCode).toBe(0);
    expect(fbRes.stdout.split("\n")[0]).toBe("Status: DONE");
    expect(fbRes.stdout).toContain("Found object.");
    expect(fbRes.stdout).not.toContain("Diagnostic log line");
    expect(fbRes.stdout).not.toContain("{");
    const fbJob = JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${fbId}.json`), "utf8")) as {
      conversationId: string | null;
    };
    expect(fbJob.conversationId).toBe("c-fb");
  });

  test("COLUMNS=80 does not truncate ps args and cancel kills orphaned PGID children after _exec death", async () => {
    const t = setupRepo();
    const childPidFile = join(t.root, "orphan-child.pid");
    installFakeAgy(
      t.binDir,
      `
sleep 60 &
echo "$!" > "${childPidFile}"
wait
`,
    );
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");

    const narrowEnv: TestEnv = {
      ...t,
      env: { ...t.env, COLUMNS: "80" },
    };

    const start = runCrew(narrowEnv, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/col80"]);
    expect(start.exitCode).toBe(0);
    const jobId = extractJobId(start.stdout);

    // status under COLUMNS=80 must still see the live job as running (not WORKER_CRASHED)
    const status = runCrew(narrowEnv, ["status", jobId]);
    expect(status.exitCode).toBe(0);
    expect(status.stdout).toContain("Status: running");

    // Wait for child PID to appear, then SIGKILL _exec so only PGID children remain
    const deadline = Date.now() + 3000;
    let childPid = 0;
    while (Date.now() < deadline) {
      if (existsSync(childPidFile)) {
        const raw = readFileSync(childPidFile, "utf8").trim();
        if (raw && Number(raw) > 0) {
          childPid = Number(raw);
          break;
        }
      }
      await Bun.sleep(25);
    }
    expect(childPid).toBeGreaterThan(0);

    const jobRecord = JSON.parse(
      readFileSync(join(t.repo, ".crew", "jobs", `${jobId}.json`), "utf8"),
    ) as { pid: number };
    process.kill(jobRecord.pid, "SIGKILL");
    // Wait until _exec is really gone (zombies count as gone) instead of a fixed sleep
    expect(await waitUntilGone(jobRecord.pid)).toBe(true);

    // cancel must still find and kill the surviving PGID child under COLUMNS=80
    const cancel = runCrew(narrowEnv, ["cancel", jobId]);
    expect(cancel.exitCode).toBe(0);
    expect(cancel.stdout).toContain(`Canceled job ${jobId}`);

    expect(await waitUntilGone(childPid)).toBe(true);
  });

  test("worktree safety rejects symlinked .crew/worktrees pointing outside repoRoot", () => {
    const t = setupRepo();
    installFakeAgy(t.binDir, `echo '{"conversation_id":"c1","result":"Status: DONE\\nok"}'`);
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");

    const outsideDir = join(t.root, "outside-worktrees");
    mkdirSync(outsideDir, { recursive: true });
    mkdirSync(join(t.repo, ".crew"), { recursive: true });
    symlinkSync(outsideDir, join(t.repo, ".crew", "worktrees"));

    // Create a fake job record pointing through the symlinked .crew/worktrees
    const escapedWt = join(outsideDir, "escaped-wt");
    const addWt = Bun.spawnSync(["git", "worktree", "add", "-b", "feat/sym", escapedWt, "HEAD"], {
      cwd: t.repo,
      env: t.env,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(addWt.exitCode).toBe(0);

    mkdirSync(join(t.repo, ".crew", "jobs"), { recursive: true });
    writeFileSync(
      join(t.repo, ".crew", "jobs", "sym-job-1.json"),
      JSON.stringify(
        {
          id: "sym-job-1",
          role: "builder",
          worker: "agy",
          model: null,
          machine: "local",
          machineTarget: "local",
          remotePath: null,
          branch: "feat/sym",
          worktree: join(t.repo, ".crew", "worktrees", "escaped-wt"),
          briefFile: briefPath,
          pid: null,
          start: new Date().toISOString(),
          end: new Date().toISOString(),
          exit: 0,
          status: "done",
          conversationId: null,
          continuedFrom: null,
          logFile: "",
          stdoutFile: "",
          resultText: "ok",
          error: null,
        },
        null,
        2,
      ),
      "utf8",
    );

    const clean = runCrew(t, ["clean"]);
    expect(clean.exitCode).toBe(0);
    expect(existsSync(escapedWt)).toBe(true);
    expect(clean.stdout).toContain("outside .crew/worktrees/");
  });

  test("crew start (builder and reviewer) refuses with WORKTREE_OUTSIDE_CREW and creates nothing when .crew/worktrees is symlinked outside repoRoot", () => {
    const t = setupRepo();
    const agyMarker = join(t.root, "agy-ran-symlink.txt");
    installFakeAgy(
      t.binDir,
      `touch "${agyMarker}"\necho '{"conversation_id":"c1","result":"Status: DONE\\nok"}'`,
    );
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");

    const outsideDir = join(t.root, "outside-worktrees-start");
    mkdirSync(outsideDir, { recursive: true });
    mkdirSync(join(t.repo, ".crew"), { recursive: true });
    symlinkSync(outsideDir, join(t.repo, ".crew", "worktrees"));

    const builderStart = runCrew(t, [
      "start",
      "--role",
      "builder",
      "--brief",
      briefPath,
      "--branch",
      "feat/sym-builder",
    ]);
    expect(builderStart.exitCode).toBe(1);
    expect((JSON.parse(builderStart.stderr) as { code: string }).code).toBe("WORKTREE_OUTSIDE_CREW");
    expect(readdirSync(outsideDir)).toEqual([]);
    expect(existsSync(agyMarker)).toBe(false);

    const reviewerStart = runCrew(t, [
      "start",
      "--role",
      "reviewer",
      "--brief",
      briefPath,
      "--branch",
      "main",
    ]);
    expect(reviewerStart.exitCode).toBe(1);
    expect((JSON.parse(reviewerStart.stderr) as { code: string }).code).toBe("WORKTREE_OUTSIDE_CREW");
    expect(readdirSync(outsideDir)).toEqual([]);
    expect(existsSync(agyMarker)).toBe(false);
    expect(readdirSync(join(t.repo, ".crew", "jobs"))).toEqual([]);
  });

  test("dangling .crew/worktrees symlink, symlinked .crew, internal worktrees symlink, and empty --branch are refused cleanly", () => {
    const t = setupRepo();
    const agyMarker = join(t.root, "agy-ran-dangling.txt");
    installFakeAgy(
      t.binDir,
      `touch "${agyMarker}"\necho '{"conversation_id":"c1","result":"Status: DONE\\nok"}'`,
    );
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");

    // 1. Empty --branch "" is rejected with INVALID_BRANCH
    const emptyBranch = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", ""]);
    expect(emptyBranch.exitCode).toBe(1);
    expect((JSON.parse(emptyBranch.stderr) as { code: string }).code).toBe("INVALID_BRANCH");
    expect(existsSync(agyMarker)).toBe(false);

    // 2. Dangling .crew/worktrees symlink refuses with WORKTREE_OUTSIDE_CREW (not EEXIST INTERNAL_ERROR)
    mkdirSync(join(t.repo, ".crew"), { recursive: true });
    symlinkSync(join(t.root, "nonexistent-outside"), join(t.repo, ".crew", "worktrees"));
    const danglingBuilder = runCrew(t, [
      "start",
      "--role",
      "builder",
      "--brief",
      briefPath,
      "--branch",
      "feat/dangling",
    ]);
    expect(danglingBuilder.exitCode).toBe(1);
    expect((JSON.parse(danglingBuilder.stderr) as { code: string }).code).toBe("WORKTREE_OUTSIDE_CREW");
    const danglingReviewer = runCrew(t, [
      "start",
      "--role",
      "reviewer",
      "--brief",
      briefPath,
      "--branch",
      "main",
    ]);
    expect(danglingReviewer.exitCode).toBe(1);
    expect((JSON.parse(danglingReviewer.stderr) as { code: string }).code).toBe("WORKTREE_OUTSIDE_CREW");
    expect(existsSync(agyMarker)).toBe(false);

    // 3. .crew/worktrees symlinked to another directory inside repoRoot is also refused
    rmSync(join(t.repo, ".crew", "worktrees"));
    const insideOther = join(t.repo, "other-dir");
    mkdirSync(insideOther, { recursive: true });
    symlinkSync(insideOther, join(t.repo, ".crew", "worktrees"));
    const insideLink = runCrew(t, [
      "start",
      "--role",
      "builder",
      "--brief",
      briefPath,
      "--branch",
      "feat/inside-sym",
    ]);
    expect(insideLink.exitCode).toBe(1);
    expect((JSON.parse(insideLink.stderr) as { code: string }).code).toBe("WORKTREE_OUTSIDE_CREW");
    expect(readdirSync(insideOther)).toEqual([]);

    // 4. .crew itself symlinked outside repoRoot writes nothing (no jobs/, logs/, worktrees/, start.lock)
    rmSync(join(t.repo, ".crew"), { recursive: true, force: true });
    const outsideCrew = join(t.root, "outside-crew");
    mkdirSync(outsideCrew, { recursive: true });
    symlinkSync(outsideCrew, join(t.repo, ".crew"));
    const crewSym = runCrew(t, [
      "start",
      "--role",
      "builder",
      "--brief",
      briefPath,
      "--branch",
      "feat/crew-sym",
    ]);
    expect(crewSym.exitCode).toBe(1);
    expect((JSON.parse(crewSym.stderr) as { code: string }).code).toBe("WORKTREE_OUTSIDE_CREW");
    expect(readdirSync(outsideCrew)).toEqual([]);
    expect(existsSync(agyMarker)).toBe(false);

    // 5. clean deduplicates kept worktrees when multiple finished jobs share the same worktree
    rmSync(join(t.repo, ".crew"), { recursive: true, force: true });
    installFakeAgy(t.binDir, `echo '{"conversation_id":"c-dup","result":"Status: DONE\\nok"}'`);
    const s1 = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/dup-keep"]);
    expect(s1.exitCode).toBe(0);
    const id1 = extractJobId(s1.stdout);
    expect(runCrew(t, ["wait", id1, "--timeout", "10s"]).exitCode).toBe(0);
    const s2 = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/dup-keep"]);
    expect(s2.exitCode).toBe(0);
    const id2 = extractJobId(s2.stdout);
    expect(runCrew(t, ["wait", id2, "--timeout", "10s"]).exitCode).toBe(0);

    const job1 = JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${id1}.json`), "utf8")) as {
      worktree: string;
    };
    writeFileSync(join(job1.worktree, "keep-dirty.txt"), "dirty\n", "utf8");
    const cleanDup = runCrew(t, ["clean"]);
    expect(cleanDup.exitCode).toBe(0);
    expect(cleanDup.stdout).toContain("Removed 0 worktree(s); kept 1.");

    // 6. clean keeps and does not follow a dangling .crew/worktrees symlink
    rmSync(join(t.repo, ".crew", "worktrees"), { recursive: true, force: true });
    symlinkSync(join(t.root, "nonexistent-clean-target"), join(t.repo, ".crew", "worktrees"));
    const cleanDangling = runCrew(t, ["clean"]);
    expect(cleanDangling.exitCode).toBe(0);
  });

  test("syncJobLiveness treats surviving PGID children as alive after _exec death", async () => {
    const t = setupRepo();
    const childPidFile = join(t.root, "pgid-alive-child.pid");
    installFakeAgy(
      t.binDir,
      `
sleep 60 &
echo "$!" > "${childPidFile}"
wait
`,
    );
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");

    const start = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/pgid-alive"]);
    expect(start.exitCode).toBe(0);
    const jobId = extractJobId(start.stdout);

    const deadline = Date.now() + 3000;
    let childPid = 0;
    while (Date.now() < deadline) {
      if (existsSync(childPidFile)) {
        const raw = readFileSync(childPidFile, "utf8").trim();
        if (raw && Number(raw) > 0) {
          childPid = Number(raw);
          break;
        }
      }
      await Bun.sleep(25);
    }
    expect(childPid).toBeGreaterThan(0);

    const jobRecord = JSON.parse(
      readFileSync(join(t.repo, ".crew", "jobs", `${jobId}.json`), "utf8"),
    ) as { pid: number; worktree: string };
    process.kill(jobRecord.pid, "SIGKILL");
    expect(await waitUntilGone(jobRecord.pid)).toBe(true);

    // status, list, start, and clean must still treat the job as running
    const status = runCrew(t, ["status", jobId]);
    expect(status.exitCode).toBe(0);
    expect(status.stdout).toContain("Status: running");

    const listRes = runCrew(t, ["list"]);
    expect(listRes.exitCode).toBe(0);
    expect(listRes.stdout).toContain(`${jobId}\trunning`);

    const secondStart = runCrew(t, [
      "start",
      "--role",
      "builder",
      "--brief",
      briefPath,
      "--branch",
      "feat/pgid-alive",
    ]);
    expect(secondStart.exitCode).toBe(1);
    expect((JSON.parse(secondStart.stderr) as { code: string }).code).toBe("WORKTREE_IN_USE");

    const cleanRes = runCrew(t, ["clean"]);
    expect(cleanRes.exitCode).toBe(0);
    expect(existsSync(jobRecord.worktree)).toBe(true);

    // cancel must still succeed and kill the surviving PGID child
    const cancel = runCrew(t, ["cancel", jobId]);
    expect(cancel.exitCode).toBe(0);
    expect(cancel.stdout).toContain(`Canceled job ${jobId}`);

    expect(await waitUntilGone(childPid)).toBe(true);
  });

  test("_exec aborts when job status is not running, and a SIGTERM right after the pid write ends canceled (post-spawn path)", async () => {
    const t = setupRepo();
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");
    const agyMarker = join(t.root, "exec-abort-agy.txt");

    installFakeAgy(
      t.binDir,
      `touch "${agyMarker}"\necho '{"conversation_id":"c1","result":"Status: DONE\\nok"}'`,
    );

    const start = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/exec-abort"]);
    expect(start.exitCode).toBe(0);
    const jobId = extractJobId(start.stdout);
    expect(runCrew(t, ["wait", jobId, "--timeout", "10s"]).exitCode).toBe(0);
    rmSync(agyMarker, { force: true });

    // Mark job as error and re-run _exec: must abort without running agy or overwriting status
    const jobFile = join(t.repo, ".crew", "jobs", `${jobId}.json`);
    const finished = JSON.parse(readFileSync(jobFile, "utf8")) as Record<string, unknown>;
    writeFileSync(
      jobFile,
      JSON.stringify({ ...finished, status: "error", pid: null, exit: 1 }, null, 2),
      "utf8",
    );
    const reExec = runCrew(t, ["_exec", jobId]);
    expect(reExec.exitCode).toBe(3);
    expect(existsSync(agyMarker)).toBe(false);
    const afterAbort = JSON.parse(readFileSync(jobFile, "utf8")) as { status: string; pid: number | null };
    expect(afterAbort.status).toBe("error");
    expect(afterAbort.pid).toBeNull();

    // Immediate SIGTERM as soon as _exec writes pid -> canceled (never WORKER_CRASHED)
    installFakeAgy(t.binDir, `sleep 5\necho '{"result":"Status: DONE"}'`);
    const raceId = "builder-race-sigterm-1";
    const raceWt = join(t.repo, ".crew", "worktrees", "feat-race-sigterm");
    Bun.spawnSync(["git", "worktree", "add", "-b", "feat/race-sigterm", "--", raceWt, "HEAD"], {
      cwd: t.repo,
      env: t.env,
      stdout: "pipe",
      stderr: "pipe",
    });
    const raceJobFile = join(t.repo, ".crew", "jobs", `${raceId}.json`);
    writeFileSync(
      raceJobFile,
      JSON.stringify(
        {
          id: raceId,
          role: "builder",
          worker: "agy",
          model: null,
          machine: "local",
          machineTarget: "local",
          remotePath: null,
          branch: "feat/race-sigterm",
          worktree: raceWt,
          briefFile: briefPath,
          pid: null,
          start: new Date().toISOString(),
          end: null,
          exit: null,
          status: "running",
          conversationId: null,
          continuedFrom: null,
          logFile: join(t.repo, ".crew", "logs", `${raceId}.log`),
          stdoutFile: join(t.repo, ".crew", "logs", `${raceId}.stdout.json`),
          resultText: null,
          error: null,
        },
        null,
        2,
      ),
      "utf8",
    );

    const execProc = Bun.spawn([process.execPath, CREW_TS, "_exec", raceId, "--timeout", "10s"], {
      cwd: t.repo,
      env: t.env,
      stdout: "ignore",
      stderr: "ignore",
    });
    spawnedPids.push(execProc.pid);

    let signaled = false;
    const pollDeadline = Date.now() + 3000;
    while (Date.now() < pollDeadline) {
      const rec = JSON.parse(readFileSync(raceJobFile, "utf8")) as { pid: number | null };
      if (rec.pid !== null) {
        process.kill(rec.pid, "SIGTERM");
        signaled = true;
        break;
      }
      await Bun.sleep(1);
    }
    expect(signaled).toBe(true);

    const execCode = await execProc.exited;
    expect(execCode).toBe(4);
    const finalRace = JSON.parse(readFileSync(raceJobFile, "utf8")) as { status: string; error: unknown };
    expect(finalRace.status).toBe("canceled");
    expect(finalRace.error).toBeNull();
  });

  test("remote attention Next command works across differing repo paths, and --continue rejects role/branch mismatches", () => {
    const t = setupRepo();
    const remoteRepo = join(t.root, "remote repo");
    mkdirSync(join(remoteRepo, ".claude"), { recursive: true });
    const rGit = (args: string[]): void => {
      const r = Bun.spawnSync(["git", ...args], { cwd: remoteRepo, env: t.env, stdout: "pipe", stderr: "pipe" });
      if (r.exitCode !== 0) throw new Error(r.stderr.toString());
    };
    const remoteConfig = {
      roles: {
        remote: { worker: "agy", model: "gemini-4-hydrogen-medium", machine: "dev-pc" },
      },
      machines: { local: "local", "dev-pc": "ssh factory@dev-pc" },
      paths: { "dev-pc": remoteRepo },
    };
    rGit(["init", "-b", "main"]);
    rGit(["config", "user.email", "test@example.com"]);
    rGit(["config", "user.name", "Test User"]);
    rGit(["config", "commit.gpgsign", "false"]);
    writeFileSync(join(remoteRepo, "README.md"), "# Remote\n", "utf8");
    writeFileSync(join(remoteRepo, "brief.md"), "Remote brief.\n", "utf8");
    writeFileSync(join(remoteRepo, ".claude", "crew.json"), JSON.stringify(remoteConfig, null, 2), "utf8");
    rGit(["add", "README.md", "brief.md", ".claude/crew.json"]);
    rGit(["commit", "-m", "remote init"]);

    writeFileSync(
      join(t.repo, ".claude", "crew.json"),
      JSON.stringify(
        {
          roles: {
            builder: { worker: "agy", model: "gemini-4-hydrogen-medium", machine: "local" },
            reviewer: { worker: "agy", model: "gemini-4-hydrogen-high", machine: "local" },
            remote: { worker: "agy", model: "gemini-4-hydrogen-medium", machine: "dev-pc" },
          },
          machines: { local: "local", "dev-pc": "ssh factory@dev-pc" },
          paths: { "dev-pc": remoteRepo },
        },
        null,
        2,
      ),
      "utf8",
    );

    const sshBin = join(t.binDir, "ssh");
    writeFileSync(
      sshBin,
      `#!/usr/bin/env bash
set -euo pipefail
remote_cmd="\${@: -1}"
rewritten="\${remote_cmd//claude-agent-crew\\/runner\\/crew.ts/${CREW_TS}}"
bash -c "$rewritten"
`,
      "utf8",
    );
    chmodSync(sshBin, 0o755);

    const localBrief = join(t.repo, "brief.md");
    writeFileSync(localBrief, "Local copy of brief.\n", "utf8");

    // 1. Remote job times out with conversationId -> attention Next command prints remote path
    installFakeAgy(
      t.binDir,
      `echo '{"conversation_id":"remote-attn-1","subtype":"timeout","result":"Paused on remote."}'`,
    );
    const rStart = runCrew(t, ["start", "--role", "remote", "--brief", localBrief, "--branch", "feat/remote-attn"]);
    expect(rStart.exitCode).toBe(0);
    const rId = extractJobId(rStart.stdout);
    const rWait = runCrew(t, ["wait", rId, "--timeout", "10s"]);
    expect(rWait.exitCode).toBe(5);

    const nextLine = rWait.stdout.split("\n").find((l) => l.startsWith("Next: "));
    expect(nextLine).toBeDefined();
    const nextCmd = (nextLine ?? "").slice("Next: ".length);
    expect(nextCmd).toContain(remoteRepo);

    // Running that exact Next command on the local orchestrator (where remoteRepo/brief.md is not local repo) succeeds
    const argsLog = join(t.root, "remote-cont-args.txt");
    installFakeAgy(
      t.binDir,
      `printf '%s\n' "$@" > "${argsLog}"\necho '{"conversation_id":"remote-attn-1","result":"Status: DONE\\nResumed ok."}'`,
    );
    const resumed = Bun.spawnSync(["bash", "-c", nextCmd.replace("bun claude-agent-crew/runner/crew.ts", `bun ${CREW_TS}`)], {
      cwd: t.repo,
      env: t.env,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(resumed.exitCode).toBe(0);
    const resumedId = extractJobId(resumed.stdout.toString());
    expect(runCrew(t, ["wait", resumedId, "--timeout", "10s"]).exitCode).toBe(0);
    expect(readFileSync(argsLog, "utf8")).toContain("remote-attn-1");

    // 2. Local --continue rejects read-only/builder role mismatches and conflicting --branch
    installFakeAgy(
      t.binDir,
      `echo '{"conversation_id":"rev-conv-1","subtype":"timeout","result":"Paused review."}'`,
    );
    const revStart = runCrew(t, ["start", "--role", "reviewer", "--brief", localBrief]);
    expect(revStart.exitCode).toBe(0);
    const revId = extractJobId(revStart.stdout);
    expect(runCrew(t, ["wait", revId, "--timeout", "10s"]).exitCode).toBe(5);

    const revToBuilder = runCrew(t, ["start", "--role", "builder", "--brief", localBrief, "--continue", revId]);
    expect(revToBuilder.exitCode).toBe(1);
    expect((JSON.parse(revToBuilder.stderr) as { code: string }).code).toBe("CONTINUE_ROLE_MISMATCH");

    const revBadBranch = runCrew(t, [
      "start",
      "--role",
      "reviewer",
      "--brief",
      localBrief,
      "--branch",
      "main",
      "--continue",
      revId,
    ]);
    expect(revBadBranch.exitCode).toBe(1);
    expect((JSON.parse(revBadBranch.stderr) as { code: string }).code).toBe("CONTINUE_BRANCH_MISMATCH");

    installFakeAgy(
      t.binDir,
      `echo '{"conversation_id":"bld-conv-1","subtype":"timeout","result":"Paused build."}'`,
    );
    const bldStart = runCrew(t, ["start", "--role", "builder", "--brief", localBrief, "--branch", "feat/bld-cont"]);
    expect(bldStart.exitCode).toBe(0);
    const bldId = extractJobId(bldStart.stdout);
    expect(runCrew(t, ["wait", bldId, "--timeout", "10s"]).exitCode).toBe(5);

    const bldToRev = runCrew(t, ["start", "--role", "reviewer", "--brief", localBrief, "--continue", bldId]);
    expect(bldToRev.exitCode).toBe(1);
    expect((JSON.parse(bldToRev.stderr) as { code: string }).code).toBe("CONTINUE_ROLE_MISMATCH");

    const bldBadBranch = runCrew(t, [
      "start",
      "--role",
      "builder",
      "--brief",
      localBrief,
      "--branch",
      "feat/other-branch",
      "--continue",
      bldId,
    ]);
    expect(bldBadBranch.exitCode).toBe(1);
    expect((JSON.parse(bldBadBranch.stderr) as { code: string }).code).toBe("CONTINUE_BRANCH_MISMATCH");

    // Passing matching --branch with --continue succeeds
    installFakeAgy(t.binDir, `echo '{"conversation_id":"bld-conv-1","result":"Status: DONE\\nOk."}'`);
    const bldMatchBranch = runCrew(t, [
      "start",
      "--role",
      "builder",
      "--brief",
      localBrief,
      "--branch",
      "feat/bld-cont",
      "--continue",
      bldId,
    ]);
    expect(bldMatchBranch.exitCode).toBe(0);
    expect(runCrew(t, ["wait", extractJobId(bldMatchBranch.stdout), "--timeout", "10s"]).exitCode).toBe(0);
  });

  test("clean checks current worktree branch (wtInfo.branch), parseAgyOutput extracts multi-line JSON, and branch validation/slug disambiguation", () => {
    const t = setupRepo();
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");

    // 1. parseAgyOutput handles diagnostic lines (including unmatched '{') around pretty-printed multi-line JSON
    installFakeAgy(
      t.binDir,
      `
cat <<'OUT'
[agy] starting {unclosed diagnostic
{
  "conversation_id": "c-multiline-1",
  "result": "Status: DONE\\nMulti-line JSON extracted.",
  "nested":
  {"ignored": true},
  "usage": {
    "input_tokens": 55,
    "output_tokens": 12
  }
}
[agy] trailing log line
OUT
`,
    );
    const mlStart = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/merged-src"]);
    expect(mlStart.exitCode).toBe(0);
    const mlId = extractJobId(mlStart.stdout);
    expect(runCrew(t, ["wait", mlId, "--timeout", "10s"]).exitCode).toBe(0);
    const mlRes = runCrew(t, ["result", mlId]);
    expect(mlRes.exitCode).toBe(0);
    expect(mlRes.stdout.split("\n")[0]).toBe("Status: DONE");
    expect(mlRes.stdout).toContain("Multi-line JSON extracted.");
    expect(mlRes.stdout).not.toContain("diagnostic");
    expect(mlRes.stdout).not.toContain("{");

    const mlJob = JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${mlId}.json`), "utf8")) as {
      conversationId: string | null;
      worktree: string;
    };
    expect(mlJob.conversationId).toBe("c-multiline-1");
    const usageLine = readFileSync(join(t.repo, ".crew", "usage.jsonl"), "utf8").trim().split("\n")[0] ?? "{}";
    expect((JSON.parse(usageLine) as { usage: { input_tokens: number } }).usage.input_tokens).toBe(55);

    // 2. clean keeps worktree when job.branch is merged but checkout was switched to an unmerged branch
    writeFileSync(join(mlJob.worktree, "src.txt"), "merged work\n", "utf8");
    Bun.spawnSync(["git", "add", "src.txt"], { cwd: mlJob.worktree, env: t.env });
    Bun.spawnSync(["git", "commit", "-m", "commit on merged-src"], { cwd: mlJob.worktree, env: t.env });
    Bun.spawnSync(["git", "merge", "--no-ff", "feat/merged-src", "-m", "merge src"], { cwd: t.repo, env: t.env });

    Bun.spawnSync(["git", "checkout", "-b", "feat/switched-unmerged"], { cwd: mlJob.worktree, env: t.env });
    writeFileSync(join(mlJob.worktree, "important.txt"), "unmerged work\n", "utf8");
    Bun.spawnSync(["git", "add", "important.txt"], { cwd: mlJob.worktree, env: t.env });
    Bun.spawnSync(["git", "commit", "-m", "unmerged commit"], { cwd: mlJob.worktree, env: t.env });

    const cleanRes = runCrew(t, ["clean"]);
    expect(cleanRes.exitCode).toBe(0);
    expect(existsSync(mlJob.worktree)).toBe(true);
    expect(existsSync(join(mlJob.worktree, "important.txt"))).toBe(true);
    expect(cleanRes.stdout).toContain("feat/switched-unmerged");

    // 3. Branch validation rejects '-' prefix and invalid git branch names
    const dashBuilder = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "-foo"]);
    expect(dashBuilder.exitCode).toBe(1);
    expect((JSON.parse(dashBuilder.stderr) as { code: string }).code).toBe("INVALID_BRANCH");

    const dashReviewer = runCrew(t, ["start", "--role", "reviewer", "--brief", briefPath, "--branch", "-foo"]);
    expect(dashReviewer.exitCode).toBe(1);
    expect((JSON.parse(dashReviewer.stderr) as { code: string }).code).toBe("INVALID_BRANCH");

    const badRef = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat..bad"]);
    expect(badRef.exitCode).toBe(1);
    expect((JSON.parse(badRef.stderr) as { code: string }).code).toBe("INVALID_BRANCH");

    // 4. Slug disambiguation: feat/slug, feat@slug, and feat-slug get distinct worktree directories
    installFakeAgy(t.binDir, `echo '{"conversation_id":"c-slug","result":"Status: DONE\\nok"}'`);
    const slugPaths = new Set<string>();
    for (const branch of ["feat/slug", "feat@slug", "feat-slug"]) {
      const s = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", branch]);
      expect(s.exitCode).toBe(0);
      const id = extractJobId(s.stdout);
      expect(runCrew(t, ["wait", id, "--timeout", "10s"]).exitCode).toBe(0);
      const j = JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${id}.json`), "utf8")) as {
        worktree: string;
      };
      slugPaths.add(j.worktree);
    }
    expect(slugPaths.size).toBe(3);
  });

  test("stale start.lock serializes concurrent starts cleanly and remote cancel syncs finished job status", async () => {
    const t = setupRepo();
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");

    // 1. Stale start.lock (>10s old) with two concurrent crew start invocations
    mkdirSync(join(t.repo, ".crew", "start.lock"), { recursive: true });
    const past = new Date(Date.now() - 20_000);
    utimesSync(join(t.repo, ".crew", "start.lock"), past, past);

    installFakeAgy(t.binDir, `sleep 1\necho '{"conversation_id":"c-lock","result":"Status: DONE\\nok"}'`);
    const spawnStart = (branch: string) => {
      const p = Bun.spawn([process.execPath, CREW_TS, "start", "--role", "builder", "--brief", briefPath, "--branch", branch], {
        cwd: t.repo,
        env: t.env,
        stdout: "pipe",
        stderr: "pipe",
      });
      return Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
    };

    const [r1, r2] = await Promise.all([spawnStart("feat/stale-1"), spawnStart("feat/stale-2")]);
    expect(r1[0]).toBe(0);
    expect(r2[0]).toBe(0);
    const id1 = extractJobId(r1[1]);
    const id2 = extractJobId(r2[1]);
    expect(runCrew(t, ["cancel", id1]).exitCode).toBe(0);
    expect(runCrew(t, ["cancel", id2]).exitCode).toBe(0);

    // Also test stale lock with two concurrent starts on the SAME branch: one wins, one gets WORKTREE_IN_USE
    mkdirSync(join(t.repo, ".crew", "start.lock"), { recursive: true });
    utimesSync(join(t.repo, ".crew", "start.lock"), past, past);
    const [same1, same2] = await Promise.all([spawnStart("feat/stale-same"), spawnStart("feat/stale-same")]);
    const exits = [same1[0], same2[0]].sort();
    expect(exits).toEqual([0, 1]);
    const loserErr = same1[0] === 1 ? same1[2] : same2[2];
    expect((JSON.parse(loserErr) as { code: string }).code).toBe("WORKTREE_IN_USE");
    const winnerId = extractJobId(same1[0] === 0 ? same1[1] : same2[1]);
    expect(runCrew(t, ["cancel", winnerId]).exitCode).toBe(0);

    // 2. Remote cancel on an already-finished remote job syncs local JobRecord out of "running"
    const remoteRepo = join(t.root, "remote-cancel-sync");
    mkdirSync(join(remoteRepo, ".claude"), { recursive: true });
    const rGit = (args: string[]): void => {
      const r = Bun.spawnSync(["git", ...args], { cwd: remoteRepo, env: t.env, stdout: "pipe", stderr: "pipe" });
      if (r.exitCode !== 0) throw new Error(r.stderr.toString());
    };
    rGit(["init", "-b", "main"]);
    rGit(["config", "user.email", "test@example.com"]);
    rGit(["config", "user.name", "Test User"]);
    rGit(["config", "commit.gpgsign", "false"]);
    writeFileSync(join(remoteRepo, "README.md"), "# Remote\n", "utf8");
    writeFileSync(join(remoteRepo, "brief.md"), "Remote.\n", "utf8");
    writeFileSync(
      join(remoteRepo, ".claude", "crew.json"),
      JSON.stringify(
        {
          roles: { remote: { worker: "agy", machine: "dev-pc" } },
          machines: { local: "local", "dev-pc": "ssh factory@dev-pc" },
          paths: { "dev-pc": remoteRepo },
        },
        null,
        2,
      ),
      "utf8",
    );
    rGit(["add", "README.md", "brief.md", ".claude/crew.json"]);
    rGit(["commit", "-m", "init"]);

    writeFileSync(
      join(t.repo, ".claude", "crew.json"),
      JSON.stringify(
        {
          roles: { remote: { worker: "agy", machine: "dev-pc" } },
          machines: { local: "local", "dev-pc": "ssh factory@dev-pc" },
          paths: { "dev-pc": remoteRepo },
        },
        null,
        2,
      ),
      "utf8",
    );
    const sshBin = join(t.binDir, "ssh");
    writeFileSync(
      sshBin,
      `#!/usr/bin/env bash
set -euo pipefail
remote_cmd="\${@: -1}"
rewritten="\${remote_cmd//claude-agent-crew\\/runner\\/crew.ts/${CREW_TS}}"
bash -c "$rewritten"
`,
      "utf8",
    );
    chmodSync(sshBin, 0o755);

    installFakeAgy(t.binDir, `echo '{"conversation_id":"c-fast","result":"Status: DONE\\nFast."}'`);
    const remoteFast = runCrew(t, ["start", "--role", "remote", "--brief", briefPath, "--branch", "feat/fast-remote"]);
    expect(remoteFast.exitCode).toBe(0);
    const fastId = extractJobId(remoteFast.stdout);

    // Wait briefly for the remote _exec to finish on remoteRepo without calling local wait/status
    const remoteJobPath = join(remoteRepo, ".crew", "jobs", `${fastId}.json`);
    const doneDeadline = Date.now() + 3000;
    while (Date.now() < doneDeadline) {
      if (existsSync(remoteJobPath)) {
        const rj = JSON.parse(readFileSync(remoteJobPath, "utf8")) as { status: string };
        if (rj.status === "done") break;
      }
      await Bun.sleep(25);
    }

    const cancelFinished = runCrew(t, ["cancel", fastId]);
    expect(cancelFinished.exitCode).toBe(1);
    const localAfter = JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${fastId}.json`), "utf8")) as {
      status: string;
    };
    expect(localAfter.status).toBe("done");
    const listAfter = runCrew(t, ["list"]);
    expect(listAfter.stdout).toContain(`${fastId}\tdone`);
  });

  test("cmdStart >2s _exec startup timeout kills child PGID and records EXEC_START_FAILED", async () => {
    const t = setupRepo();
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");
    const agyMarker = join(t.root, "timeout-kill-agy.txt");
    installFakeAgy(
      t.binDir,
      `touch "${agyMarker}"\necho '{"conversation_id":"c1","result":"Status: DONE\\nok"}'`,
    );

    const realGit = Bun.which("git") ?? "/usr/bin/git";
    const stalledPidsFile = join(t.root, "stalled-pids.txt");
    const gitShim = join(t.binDir, "git");
    writeFileSync(
      gitShim,
      `#!/usr/bin/env bash
parent_args="$(ps -ww -o args= -p "$PPID" 2>/dev/null || true)"
if [[ "$parent_args" == *" _exec "* ]]; then
  printf '%s %s\\n' "$$" "$PPID" > "${stalledPidsFile}"
  exec sleep 30
fi
exec "${realGit}" "$@"
`,
      "utf8",
    );
    chmodSync(gitShim, 0o755);

    const stalledStart = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/stall"]);
    expect(stalledStart.exitCode).toBe(1);
    const err = JSON.parse(stalledStart.stderr) as { code: string };
    expect(err.code).toBe("EXEC_START_FAILED");
    expect(existsSync(agyMarker)).toBe(false);

    // Ensure both the _exec supervisor and its stalled git child were killed
    expect(existsSync(stalledPidsFile)).toBe(true);
    const [shimPidStr, execPidStr] = readFileSync(stalledPidsFile, "utf8").trim().split(/\s+/);
    const shimPid = Number(shimPidStr);
    const execPid = Number(execPidStr);
    spawnedPids.push(shimPid, execPid);

    await Bun.sleep(50);
    for (const pid of [shimPid, execPid]) {
      let alive = true;
      try {
        process.kill(pid, 0);
      } catch {
        alive = false;
      }
      expect(alive).toBe(false);
    }

    const jobFiles = readdirSync(join(t.repo, ".crew", "jobs")).filter((f) => f.endsWith(".json"));
    expect(jobFiles.length).toBe(1);
    const recorded = JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", jobFiles[0]!), "utf8")) as {
      status: string;
      error: { code: string } | null;
    };
    expect(recorded.status).toBe("error");
    expect(recorded.error?.code).toBe("EXEC_START_FAILED");
  });

  test("round-2 hardening: >500 log braces + trailing telemetry JSON, detached builder clean guard, leading-space branch, nested remotePath", () => {
    const t = setupRepo();
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");

    // 1. >550 '{' diagnostic lines before real JSON AND trailing telemetry JSON object after it
    const manyLogs = Array.from({ length: 550 }, (_, idx) => `echo '[diag ${idx}] {"step":${idx}}'`).join("\n");
    installFakeAgy(
      t.binDir,
      `
${manyLogs}
echo '{"conversation_id":"c-hardened","result":"Status: DONE\\nSurvived noisy logs."}'
echo '[telemetry] {"duration_ms":42}'
`,
    );
    const noisyStart = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/noisy"]);
    expect(noisyStart.exitCode).toBe(0);
    const noisyId = extractJobId(noisyStart.stdout);
    expect(runCrew(t, ["wait", noisyId, "--timeout", "10s"]).exitCode).toBe(0);
    const noisyRes = runCrew(t, ["result", noisyId]);
    expect(noisyRes.exitCode).toBe(0);
    expect(noisyRes.stdout.split("\n")[0]).toBe("Status: DONE");
    expect(noisyRes.stdout).toContain("Survived noisy logs.");

    const noisyJob = JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${noisyId}.json`), "utf8")) as {
      conversationId: string | null;
      worktree: string;
    };
    expect(noisyJob.conversationId).toBe("c-hardened");

    // 2. Detached HEAD builder worktree is NOT removed by clean even when job.branch is merged
    writeFileSync(join(noisyJob.worktree, "merged.txt"), "merged\n", "utf8");
    Bun.spawnSync(["git", "add", "merged.txt"], { cwd: noisyJob.worktree, env: t.env });
    Bun.spawnSync(["git", "commit", "-m", "merged commit"], { cwd: noisyJob.worktree, env: t.env });
    Bun.spawnSync(["git", "merge", "--no-ff", "feat/noisy", "-m", "merge noisy"], { cwd: t.repo, env: t.env });
    Bun.spawnSync(["git", "checkout", "--detach", "HEAD"], { cwd: noisyJob.worktree, env: t.env });

    const cleanDetached = runCrew(t, ["clean"]);
    expect(cleanDetached.exitCode).toBe(0);
    expect(existsSync(noisyJob.worktree)).toBe(true);
    expect(cleanDetached.stdout).toContain("detached HEAD");

    // 3. Leading-space '-' branch is rejected with INVALID_BRANCH for reviewer as well
    const spaceDash = runCrew(t, ["start", "--role", "reviewer", "--brief", briefPath, "--branch", " -foo"]);
    expect(spaceDash.exitCode).toBe(1);
    expect((JSON.parse(spaceDash.stderr) as { code: string }).code).toBe("INVALID_BRANCH");

    // 4. Nested remotePath under local repoRoot preserves remote-relative brief path
    const nestedRemote = join(t.repo, "nested-remote");
    mkdirSync(join(nestedRemote, ".claude"), { recursive: true });
    const nGit = (args: string[]): void => {
      const r = Bun.spawnSync(["git", ...args], { cwd: nestedRemote, env: t.env, stdout: "pipe", stderr: "pipe" });
      if (r.exitCode !== 0) throw new Error(r.stderr.toString());
    };
    nGit(["init", "-b", "main"]);
    nGit(["config", "user.email", "test@example.com"]);
    nGit(["config", "user.name", "Test User"]);
    nGit(["config", "commit.gpgsign", "false"]);
    writeFileSync(join(nestedRemote, "README.md"), "# Nested\n", "utf8");
    writeFileSync(join(nestedRemote, "brief.md"), "Nested remote brief.\n", "utf8");
    writeFileSync(
      join(nestedRemote, ".claude", "crew.json"),
      JSON.stringify(
        {
          roles: { remote: { worker: "agy", machine: "dev-pc" } },
          machines: { local: "local", "dev-pc": "ssh factory@dev-pc" },
          paths: { "dev-pc": nestedRemote },
        },
        null,
        2,
      ),
      "utf8",
    );
    nGit(["add", "README.md", "brief.md", ".claude/crew.json"]);
    nGit(["commit", "-m", "nested init"]);

    writeFileSync(
      join(t.repo, ".claude", "crew.json"),
      JSON.stringify(
        {
          roles: { remote: { worker: "agy", machine: "dev-pc" } },
          machines: { local: "local", "dev-pc": "ssh factory@dev-pc" },
          paths: { "dev-pc": nestedRemote },
        },
        null,
        2,
      ),
      "utf8",
    );
    const sshBin = join(t.binDir, "ssh");
    writeFileSync(
      sshBin,
      `#!/usr/bin/env bash
set -euo pipefail
remote_cmd="\${@: -1}"
rewritten="\${remote_cmd//claude-agent-crew\\/runner\\/crew.ts/${CREW_TS}}"
bash -c "$rewritten"
`,
      "utf8",
    );
    chmodSync(sshBin, 0o755);

    installFakeAgy(
      t.binDir,
      `echo '{"conversation_id":"nested-attn-1","subtype":"timeout","result":"Paused nested."}'`,
    );
    const nStart = runCrew(t, ["start", "--role", "remote", "--brief", briefPath, "--branch", "feat/nested"]);
    expect(nStart.exitCode).toBe(0);
    const nId = extractJobId(nStart.stdout);
    const nWait = runCrew(t, ["wait", nId, "--timeout", "10s"]);
    expect(nWait.exitCode).toBe(5);
    const nextCmd = nWait.stdout.split("\n").find((l) => l.startsWith("Next: "))?.slice("Next: ".length) ?? "";
    expect(nextCmd).toContain(nestedRemote);

    installFakeAgy(t.binDir, `echo '{"conversation_id":"nested-attn-1","result":"Status: DONE\\nNested resumed."}'`);
    const nResumed = Bun.spawnSync(["bash", "-c", nextCmd.replace("bun claude-agent-crew/runner/crew.ts", `bun ${CREW_TS}`)], {
      cwd: t.repo,
      env: t.env,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(nResumed.exitCode).toBe(0);
    const nResumedId = extractJobId(nResumed.stdout.toString());
    expect(runCrew(t, ["wait", nResumedId, "--timeout", "10s"]).exitCode).toBe(0);
  });
  // ---- Fix round 3 ----

  test("clean keeps a worktree holding ignored files (.env, build output) and removes it once they are gone", () => {
    const t = setupRepo();
    writeFileSync(join(t.repo, ".gitignore"), ".env\n", "utf8");
    gitIn(t, ["add", ".gitignore"]);
    expect(gitIn(t, ["commit", "-m", "ignore env"]).exitCode).toBe(0);
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");
    installFakeAgy(
      t.binDir,
      `echo "SECRET=1" > .env\necho '{"conversation_id":"c-ign","result":"Status: DONE\\\\nok"}'`,
    );
    const start = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/ignored"]);
    expect(start.exitCode).toBe(0);
    const id = extractJobId(start.stdout);
    expect(runCrew(t, ["wait", id, "--timeout", "10s"]).exitCode).toBe(0);
    const wt = (JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${id}.json`), "utf8")) as { worktree: string })
      .worktree;
    expect(existsSync(join(wt, ".env"))).toBe(true);
    expect(gitIn(t, ["status", "--porcelain"], wt).stdout).toBe("");

    const clean1 = runCrew(t, ["clean"]);
    expect(clean1.exitCode).toBe(0);
    expect(existsSync(join(wt, ".env"))).toBe(true);
    expect(clean1.stdout).toContain(`- kept: ${wt}`);
    expect(clean1.stdout).toContain("ignored");

    rmSync(join(wt, ".env"));
    const clean2 = runCrew(t, ["clean"]);
    expect(clean2.exitCode).toBe(0);
    expect(existsSync(wt)).toBe(false);
  }, 60_000);

  test("clean removes a finished copy that holds only installed packages and build output, and names what keeps another", () => {
    const t = setupRepo({
      roles: { reviewer: { worker: "agy", model: "m", machine: "local" } },
      machines: { local: "local" },
      rebuilt: ["packages/ui/src/generated"],
    });
    writeFileSync(join(t.repo, ".gitignore"), "node_modules/\ndist/\ngenerated/\n*.log\n", "utf8");
    gitIn(t, ["add", ".gitignore"]);
    expect(gitIn(t, ["commit", "-m", "ignore output"]).exitCode).toBe(0);
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Look.\n", "utf8");
    const copyAfter = (writes: string): string => {
      installFakeAgy(t.binDir, `${writes}\necho '{"conversation_id":"c","result":"Status: DONE\\\\nok"}'`);
      const start = runCrew(t, ["start", "--role", "reviewer", "--brief", briefPath, "--branch", "main"]);
      expect(start.exitCode).toBe(0);
      const id = extractJobId(start.stdout);
      expect(runCrew(t, ["wait", id, "--timeout", "10s"]).exitCode).toBe(0);
      return (JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${id}.json`), "utf8")) as { worktree: string }).worktree;
    };
    const built = "mkdir -p node_modules/a 'apps/my app/dist' packages/ui/src/generated; echo x | tee node_modules/a/i.js 'apps/my app/dist/i.js' packages/ui/src/generated/i.ts >/dev/null";
    const onlyBuilt = copyAfter(built);
    const withNotes = copyAfter(`${built}; echo found > notes.log`);
    const elsewhere = copyAfter("mkdir -p other/generated; echo x > other/generated/i.ts");

    const clean = runCrew(t, ["clean"]);

    expect(clean.exitCode).toBe(0);
    expect(existsSync(onlyBuilt)).toBe(false);
    expect(existsSync(join(withNotes, "notes.log"))).toBe(true);
    expect(clean.stdout).toContain("would delete: notes.log)");
    expect(existsSync(join(elsewhere, "other", "generated", "i.ts"))).toBe(true);
  }, 60_000);

  test("clean keeps what is ignored in a source folder with the name of build output, and a file with such a name", () => {
    const t = setupRepo({
      roles: { reviewer: { worker: "agy", model: "m", machine: "local" } },
      machines: { local: "local" },
      rebuilt: ["made"],
    });
    for (const folder of ["src/coverage", "made"]) {
      mkdirSync(join(t.repo, folder), { recursive: true });
      writeFileSync(join(t.repo, folder, "code.ts"), "export {};\n", "utf8");
    }
    writeFileSync(join(t.repo, ".gitignore"), ".env\n/dist\n", "utf8");
    gitIn(t, ["add", "."]);
    expect(gitIn(t, ["commit", "-m", "source"]).exitCode).toBe(0);
    // Git refuses to list ignored files with this setting unless it is asked for untracked ones too.
    gitIn(t, ["config", "status.showUntrackedFiles", "no"]);
    const briefPath = join(t.root, "brief.md");
    writeFileSync(briefPath, "Look.\n", "utf8");
    installFakeAgy(t.binDir, `echo A=1 | tee src/coverage/.env made/.env > dist\necho '{"conversation_id":"c","result":"Status: DONE\\\\nok"}'`);
    const id = extractJobId(runCrew(t, ["start", "--role", "reviewer", "--brief", briefPath, "--branch", "main"]).stdout);
    expect(runCrew(t, ["wait", id, "--timeout", "10s"]).exitCode).toBe(0);
    const wt = (JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${id}.json`), "utf8")) as { worktree: string }).worktree;

    const clean = runCrew(t, ["clean"]);

    expect(clean.exitCode).toBe(0);
    for (const file of ["src/coverage/.env", "made/.env", "dist"]) {
      expect(clean.stdout).toContain(file);
      expect(existsSync(join(wt, file))).toBe(true);
    }
  }, 60_000);

  test("a `rebuilt` path outside the repository, the whole of it or a wildcard is refused", () => {
    for (const path of ["../x", "/tmp", "*", "packages/*/dist", ".", ""]) {
      const t = setupRepo({ roles: { reviewer: { worker: "agy" } }, rebuilt: [path] });
      const clean = runCrew(t, ["clean"]);
      expect(clean.exitCode).toBe(1);
      expect(errorCode(clean.stderr)).toBe("CONFIG_INVALID");
    }
  }, 60_000);

  test("start lock: a live owner is never stolen (start and clean time out), a dead owner is reclaimed at once", () => {
    const t = setupRepo();
    t.env.CREW_LOCK_WAIT_MS = "400";
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");
    const lockDir = join(t.repo, ".crew", "start.lock");

    // Live owner (this test process) with a lock directory far older than the old 10 s staleness window.
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(join(lockDir, "owner"), `${process.pid}-livetoken`, "utf8");
    const longAgo = new Date(Date.now() - 3_600_000);
    utimesSync(lockDir, longAgo, longAgo);

    const blockedStart = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/lock-live"]);
    expect(blockedStart.exitCode).toBe(1);
    expect(errorCode(blockedStart.stderr)).toBe("LOCK_TIMEOUT");
    const blockedClean = runCrew(t, ["clean"]);
    expect(blockedClean.exitCode).toBe(1);
    expect(errorCode(blockedClean.stderr)).toBe("LOCK_TIMEOUT");
    expect(readFileSync(join(lockDir, "owner"), "utf8")).toBe(`${process.pid}-livetoken`);
    expect(readdirSync(join(t.repo, ".crew", "jobs"))).toEqual([]);

    // Dead owner: lock is fresh (just written) but its pid is gone, so start reclaims it immediately.
    const dead = Bun.spawnSync(["true"]);
    writeFileSync(join(lockDir, "owner"), `${dead.pid}-deadtoken`, "utf8");
    utimesSync(lockDir, new Date(), new Date());
    installFakeAgy(t.binDir, `sleep 30\necho '{"result":"Status: DONE"}'`);
    t.env.CREW_LOCK_WAIT_MS = "5000";
    const start = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/lock-dead"]);
    expect(start.exitCode).toBe(0);
    expect(existsSync(lockDir)).toBe(false);
    expect(runCrew(t, ["cancel", extractJobId(start.stdout)]).exitCode).toBe(0);
  }, 60_000);

  test("_exec does not start agy when SIGTERM arrives before the spawn (signal pending while the brief is being read)", async () => {
    const t = setupRepo();
    const marker = join(t.root, "agy-started.txt");
    installFakeAgy(t.binDir, `touch "${marker}"\nsleep 5\necho '{"result":"Status: DONE"}'`);
    // The brief is a FIFO: _exec blocks synchronously reading it, so the signal cannot be handled
    // until the event loop turns again, i.e. exactly the window the pre-spawn guard has to cover.
    const fifo = join(t.root, "brief.fifo");
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
    const wt = join(t.repo, ".crew", "worktrees", "feat-fifo");
    mkdirSync(join(t.repo, ".crew", "worktrees"), { recursive: true });
    expect(gitIn(t, ["worktree", "add", "-b", "feat/fifo", "--", wt, "HEAD"]).exitCode).toBe(0);
    const id = "builder-fifo-1";
    writeJobRecord(t, id, { branch: "feat/fifo", worktree: wt, briefFile: fifo });

    const exec = Bun.spawn([process.execPath, CREW_TS, "_exec", id, "--timeout", "10s"], {
      cwd: t.repo,
      env: t.env,
      stdout: "ignore",
      stderr: "ignore",
    });
    spawnedPids.push(exec.pid);
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && readJobRecord(t, id).pid === null) await Bun.sleep(5);
    expect(readJobRecord(t, id).pid).toBe(exec.pid);

    process.kill(exec.pid, "SIGTERM");
    await Bun.sleep(300);
    expect(Bun.spawnSync(["bash", "-c", `echo "Task." > '${fifo}'`]).exitCode).toBe(0);

    expect(await exec.exited).toBe(4);
    expect(existsSync(marker)).toBe(false);
    // agy was never spawned, so _exec never wrote its output files (a spawned worker always leaves them)
    expect(existsSync(join(t.repo, ".crew", "logs", `${id}.stdout.json`))).toBe(false);
    expect(existsSync(join(t.repo, ".crew", "logs", `${id}.log`))).toBe(false);
    const rec = readJobRecord(t, id);
    expect(rec.status).toBe("canceled");
    expect(rec.error).toBeNull();
  }, 60_000);

  test("a running job whose supervisor never recorded a pid is marked failed after the grace period and releases its worktree; cancel can end a fresh one", async () => {
    const t = setupRepo();
    t.env.CREW_PID_GRACE_MS = "1500";
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");
    installFakeAgy(t.binDir, `echo '{"conversation_id":"c-stuck","result":"Status: DONE\\\\nok"}'`);
    const wt = join(t.repo, ".crew", "worktrees", "feat-stuck");
    mkdirSync(join(t.repo, ".crew", "worktrees"), { recursive: true });
    expect(gitIn(t, ["worktree", "add", "-b", "feat/stuck", "--", wt, "HEAD"]).exitCode).toBe(0);

    // Old record (start long past the grace): wait must not hang, status/start must see it as failed.
    writeJobRecord(t, "builder-stuck-1", {
      branch: "feat/stuck",
      worktree: wt,
      start: new Date(Date.now() - 120_000).toISOString(),
    });
    const waited = runCrew(t, ["wait", "builder-stuck-1", "--timeout", "10s"]);
    expect(waited.exitCode).toBe(3);
    expect(waited.stdout).toContain("never recorded a pid");
    expect(readJobRecord(t, "builder-stuck-1").error?.code).toBe("EXEC_START_FAILED");

    // Its branch/worktree is no longer held, so a new start on the same branch is accepted.
    writeJobRecord(t, "builder-stuck-2", {
      branch: "feat/stuck",
      worktree: wt,
      start: new Date(Date.now() - 120_000).toISOString(),
    });
    const restart = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/stuck"]);
    expect(restart.exitCode).toBe(0);
    expect(readJobRecord(t, "builder-stuck-2").status).toBe("error");
    expect(runCrew(t, ["wait", extractJobId(restart.stdout), "--timeout", "10s"]).exitCode).toBe(0);

    // A fresh pid-less job (inside the grace period) can be canceled instead of being stuck forever.
    writeJobRecord(t, "builder-stuck-3", { branch: "feat/other", worktree: wt });
    const canceled = runCrew(t, ["cancel", "builder-stuck-3"]);
    expect(canceled.exitCode).toBe(0);
    expect(canceled.stdout).toContain("Canceled job builder-stuck-3");
    expect(readJobRecord(t, "builder-stuck-3").status).toBe("canceled");
  }, 60_000);

  test("a running reviewer on a branch does not block a builder start on that branch", () => {
    const t = setupRepo();
    expect(gitIn(t, ["branch", "feat/shared-ro"]).exitCode).toBe(0);
    installFakeAgy(t.binDir, `sleep 30\necho '{"result":"Status: DONE"}'`);
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");

    const rev = runCrew(t, ["start", "--role", "reviewer", "--brief", briefPath, "--branch", "feat/shared-ro"]);
    expect(rev.exitCode).toBe(0);
    const build = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/shared-ro"]);
    expect(build.stderr).toBe("");
    expect(build.exitCode).toBe(0);
    // ...but a second builder on the same branch is still refused
    const second = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/shared-ro"]);
    expect(second.exitCode).toBe(1);
    expect(errorCode(second.stderr)).toBe("WORKTREE_IN_USE");

    expect(runCrew(t, ["cancel", extractJobId(rev.stdout)]).exitCode).toBe(0);
    expect(runCrew(t, ["cancel", extractJobId(build.stdout)]).exitCode).toBe(0);
  }, 60_000);

  test("stderr noise like 'timed out, retrying' on a successful non-JSON run is not a timeout", () => {
    const t = setupRepo();
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");
    installFakeAgy(t.binDir, `echo "request timed out, retrying" >&2\necho "plain text answer, all good"`);
    const start = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/noise"]);
    expect(start.exitCode).toBe(0);
    const id = extractJobId(start.stdout);
    expect(runCrew(t, ["wait", id, "--timeout", "10s"]).exitCode).toBe(0);
    const res = runCrew(t, ["result", id]);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("plain text answer, all good");
    expect(readJobRecord(t, id).status).toBe("done");

    // With a failing exit the same stderr still means timeout (no conversation id -> error, exit 3)
    installFakeAgy(t.binDir, `echo "request timed out" >&2\nexit 1`);
    const start2 = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/noise-fail"]);
    const id2 = extractJobId(start2.stdout);
    expect(runCrew(t, ["wait", id2, "--timeout", "10s"]).exitCode).toBe(3);
    expect(readJobRecord(t, id2).error?.code).toBe("WORKER_TIMEOUT");
  }, 60_000);

  test("--continue refuses a worktree whose branch was switched, and a recorded worktree outside .crew/worktrees", () => {
    const t = setupRepo();
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");
    const marker = join(t.root, "agy-ran.txt");
    installFakeAgy(t.binDir, `echo ran >> "${marker}"\necho '{"conversation_id":"conv-bc","result":"Status: DONE\\\\nok"}'`);
    const start = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--branch", "feat/cont-bc"]);
    expect(start.exitCode).toBe(0);
    const id = extractJobId(start.stdout);
    expect(runCrew(t, ["wait", id, "--timeout", "10s"]).exitCode).toBe(0);
    const wt = (JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${id}.json`), "utf8")) as { worktree: string })
      .worktree;
    rmSync(marker);

    expect(gitIn(t, ["switch", "-c", "someone-else"], wt).exitCode).toBe(0);
    const wrong = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--continue", id]);
    expect(wrong.exitCode).toBe(1);
    expect(errorCode(wrong.stderr)).toBe("CONTINUE_BRANCH_CHANGED");
    expect(existsSync(marker)).toBe(false);

    expect(gitIn(t, ["switch", "feat/cont-bc"], wt).exitCode).toBe(0);
    const ok = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--continue", id]);
    expect(ok.exitCode).toBe(0);
    expect(runCrew(t, ["wait", extractJobId(ok.stdout), "--timeout", "10s"]).exitCode).toBe(0);
    rmSync(marker);

    // A job record whose worktree lives outside .crew/worktrees (hijack attempt) is never reused.
    const outside = join(t.root, "outside-wt");
    expect(gitIn(t, ["worktree", "add", "-b", "feat/outside", "--", outside, "HEAD"]).exitCode).toBe(0);
    writeJobRecord(t, "builder-outside-1", {
      status: "done",
      branch: "feat/outside",
      worktree: outside,
      conversationId: "conv-out",
      end: new Date().toISOString(),
      exit: 0,
    });
    const hijack = runCrew(t, ["start", "--role", "builder", "--brief", briefPath, "--continue", "builder-outside-1"]);
    expect(hijack.exitCode).toBe(1);
    expect(errorCode(hijack.stderr)).toBe("WORKTREE_OUTSIDE_CREW");
    expect(existsSync(marker)).toBe(false);
  }, 60_000);

  test("remote start: brief outside the repo is copied over, invalid remote job id is rejected, hung ssh times out, list refreshes remote status", () => {
    const t = setupRepo();
    const sshLog = join(t.root, "ssh-calls.log");
    const sshBin = join(t.binDir, "ssh");
    const writeSsh = (body: string): void => {
      writeFileSync(sshBin, `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${sshLog}"\nremote_cmd="\${@: -1}"\n${body}\n`, "utf8");
      chmodSync(sshBin, 0o755);
    };
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Task.\n", "utf8");

    // 1. Brief outside both repos: its contents are copied to .crew/briefs on the remote, then started from there
    const copied = join(t.root, "copied-brief.md");
    writeSsh(`if [[ "$remote_cmd" == *"cat > "* ]]; then cat > "${copied}"; exit 0; fi
echo "Started job remote-20260101-000000-abcd"`);
    const outsideBrief = join(t.root, "outside-brief.md");
    writeFileSync(outsideBrief, "Outside task.\n", "utf8");
    const outside = runCrew(t, ["start", "--role", "remote", "--brief", outsideBrief]);
    expect(outside.exitCode).toBe(0);
    expect(readFileSync(copied, "utf8")).toBe("Outside task.\n");
    const calls = readFileSync(sshLog, "utf8").trim().split("\n");
    const copyPath = /cat > '?(\.crew\/briefs\/brief-[0-9a-f-]+\.md)/.exec(calls[0] ?? "")?.[1];
    expect(copyPath).toBeDefined();
    expect(calls[1]).toContain(`'--brief' '${copyPath}'`);
    // ssh shells are non-interactive: the remote command puts bun's and agy's default folders on PATH itself.
    expect(calls[1]).toContain('export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"');
    rmSync(sshLog);
    rmSync(join(t.repo, ".crew", "jobs"), { recursive: true, force: true });

    // 2. A remote returning a path-like job id must not make the runner write outside .crew/jobs
    writeSsh(`echo "Started job ../../escape"`);
    const evil = runCrew(t, ["start", "--role", "remote", "--brief", briefPath]);
    expect(evil.exitCode).toBe(1);
    expect(errorCode(evil.stderr)).toBe("SSH_START_FAILED");
    expect(existsSync(join(t.repo, "escape.json"))).toBe(false);
    expect(existsSync(join(t.root, "escape.json"))).toBe(false);

    // 3. Hung ssh: bounded by CREW_SSH_TIMEOUT_MS
    writeSsh(`sleep 20`);
    t.env.CREW_SSH_TIMEOUT_MS = "600";
    const began = Date.now();
    const hung = runCrew(t, ["start", "--role", "remote", "--brief", briefPath]);
    expect(Date.now() - began).toBeLessThan(10_000);
    expect(hung.exitCode).toBe(1);
    expect(errorCode(hung.stderr)).toBe("SSH_START_FAILED");
    expect(hung.stderr).toContain("timed out");
    t.env.CREW_SSH_TIMEOUT_MS = "10000";

    // 4. list (and status without id) refresh a running remote job from the remote's own status
    writeSsh(
      `case "$remote_cmd" in\n*"'status'"*) printf 'Status: done\\nConversation: rc-1\\n';;\n*) echo "Started job remote-20260101-000000-abcd (role: remote, machine: dev-pc)";;\nesac`,
    );
    const start = runCrew(t, ["start", "--role", "remote", "--brief", briefPath]);
    expect(start.exitCode).toBe(0);
    expect(extractJobId(start.stdout)).toBe("remote-20260101-000000-abcd");
    expect(readJobRecord(t, "remote-20260101-000000-abcd").status).toBe("running");
    const list = runCrew(t, ["list"]);
    expect(list.exitCode).toBe(0);
    expect(list.stdout).toContain("remote-20260101-000000-abcd\tdone\tremote\tdev-pc");
    expect(readJobRecord(t, "remote-20260101-000000-abcd").status).toBe("done");
  }, 60_000);

  test("job ids are validated: path-like ids are rejected by every command that takes one", () => {
    const t = setupRepo();
    writeFileSync(join(t.root, "x.json"), "{}", "utf8");
    for (const cmd of ["status", "result", "cancel", "wait"]) {
      const res = runCrew(t, [cmd, "../../x"]);
      expect(res.exitCode).toBe(1);
      expect(errorCode(res.stderr)).toBe("INVALID_JOB_ID");
    }
    const exec = runCrew(t, ["_exec", "a/b"]);
    expect(exec.exitCode).toBe(1);
    expect(errorCode(exec.stderr)).toBe("INVALID_JOB_ID");
    writeFileSync(join(t.repo, "brief.md"), "Task.\n", "utf8");
    const cont = runCrew(t, ["start", "--role", "builder", "--brief", "brief.md", "--continue", "../x"]);
    expect(cont.exitCode).toBe(1);
    expect(errorCode(cont.stderr)).toBe("INVALID_JOB_ID");
  }, 60_000);


  test("claude worker: brief on stdin, crew rules and guard settings passed, result and usage recorded", () => {
    const t = setupRepo();
    const argsLog = join(t.root, "claude-args.txt");
    const stdinLog = join(t.root, "claude-stdin.txt");
    const envLog = join(t.root, "claude-env.txt");
    installFakeClaude(
      t.binDir,
      `
printf '%s\\0' "$@" > "${argsLog}"
cat > "${stdinLog}"
printf '%s' "$CREW_ROOT" > "${envLog}"
printf '%s' "\${CLAUDE_CODE_OAUTH_TOKEN:-}" > "${envLog}.token"
echo '{"type":"result","subtype":"success","is_error":false,"result":"Verdict: PASS\\nNo findings.","session_id":"sess-from-claude","total_cost_usd":0.42,"usage":{"input_tokens":300,"output_tokens":20,"cache_read_input_tokens":1000}}'
`,
    );
    mkdirSync(join(t.home, ".config", "crew"), { recursive: true });
    writeFileSync(join(t.home, ".config", "crew", "claude-oauth-token"), "sk-ant-oat01-test-token\n", { mode: 0o600 });
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "--not-a-flag: audit the repo.\n", "utf8");

    const start = runCrew(t, ["start", "--role", "auditor", "--brief", briefPath]);
    expect(start.exitCode).toBe(0);
    const jobId = extractJobId(start.stdout);
    expect(runCrew(t, ["wait", jobId, "--timeout", "10s"]).exitCode).toBe(0);

    const res = runCrew(t, ["result", jobId]);
    expect(res.stdout.split("\n")[0]).toBe("Verdict: PASS");

    expect(readFileSync(stdinLog, "utf8")).toBe("--not-a-flag: audit the repo.\n");
    const argLines = readFileSync(argsLog, "utf8").split("\0");
    const argAfter = (flag: string): string | undefined => argLines[argLines.indexOf(flag) + 1];
    expect(argLines[0]).toBe("-p");
    expect(argLines).not.toContain("--not-a-flag: audit the repo.");
    expect(argAfter("--output-format")).toBe("json");
    expect(argAfter("--append-system-prompt")).toContain("Never push directly to `main`");
    const settings = JSON.parse(argAfter("--settings") ?? "{}") as {
      permissions: { deny: string[] };
      hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] };
    };
    expect(settings.permissions.deny).toContain("Bash(sudo:*)");
    expect(settings.hooks.PreToolUse[0]?.matcher).toBe("Bash");
    expect(settings.hooks.PreToolUse[0]?.hooks[0]?.command).toContain("workers/claude/hook.ts");
    expect(settings.hooks.PreToolUse[0]?.hooks[0]?.command).toContain("CREW_BUN");
    expect(argAfter("--session-id")).toMatch(/^[0-9a-f-]{36}$/);
    expect(argLines).not.toContain("--resume");
    expect(existsSync(join(readFileSync(envLog, "utf8"), "workers", "claude", "hook.ts"))).toBe(true);
    // The token saved by `claude setup-token` reaches the job (trimmed), and nothing prints it.
    expect(readFileSync(`${envLog}.token`, "utf8")).toBe("sk-ant-oat01-test-token");
    expect(start.stdout + start.stderr).not.toContain("sk-ant-oat01-test-token");

    const job = JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${jobId}.json`), "utf8")) as {
      worker: string;
      conversationId: string;
      status: string;
    };
    expect(job.worker).toBe("claude");
    expect(job.status).toBe("done");
    expect(job.conversationId).toBe("sess-from-claude");
    const usage = JSON.parse(readFileSync(join(t.repo, ".crew", "usage.jsonl"), "utf8").trim()) as {
      worker: string;
      usage: { input_tokens: number; total_cost_usd: number; cache_read_input_tokens: number };
    };
    expect(usage.worker).toBe("claude");
    expect(usage.usage.input_tokens).toBe(300);
    expect(usage.usage.cache_read_input_tokens).toBe(1000);
    expect(usage.usage.total_cost_usd).toBe(0.42);
    // No caps on the role: neither flag is passed.
    expect(argLines).not.toContain("--max-turns");
    expect(argLines).not.toContain("--max-budget-usd");
  });

  test("claude worker: a role's maxTurns and maxBudgetUsd cap the job; bad values are refused", () => {
    const t = setupRepo({
      roles: {
        auditor: { worker: "claude", machine: "local", maxTurns: 40, maxBudgetUsd: 1.5 },
        broken: { worker: "claude", machine: "local", maxTurns: -3 },
      },
      machines: { local: "local" },
    });
    const argsLog = join(t.root, "claude-args.txt");
    installFakeClaude(
      t.binDir,
      `
printf '%s\\0' "$@" > "${argsLog}"
cat > /dev/null
echo '{"type":"result","subtype":"success","is_error":false,"result":"Verdict: PASS","session_id":"s1","total_cost_usd":0.01,"usage":{"input_tokens":1,"output_tokens":1}}'
`,
    );
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Audit.\n", "utf8");

    const bad = runCrew(t, ["start", "--role", "auditor", "--brief", briefPath]);
    expect(bad.exitCode).toBe(1);
    const err = JSON.parse(bad.stderr) as { code: string; message: string; fix: string };
    expect(err.code).toBe("CONFIG_INVALID");
    expect(err.message).toContain("maxTurns");
    expect(err.fix).toContain("broken");

    writeFileSync(
      join(t.repo, ".claude", "crew.json"),
      JSON.stringify({
        roles: { auditor: { worker: "claude", machine: "local", maxTurns: 40, maxBudgetUsd: 1.5 } },
        machines: { local: "local" },
      }),
      "utf8",
    );
    const start = runCrew(t, ["start", "--role", "auditor", "--brief", briefPath]);
    expect(start.exitCode).toBe(0);
    const jobId = extractJobId(start.stdout);
    expect(runCrew(t, ["wait", jobId, "--timeout", "10s"]).exitCode).toBe(0);
    const argLines = readFileSync(argsLog, "utf8").split("\0");
    const argAfter = (flag: string): string | undefined => argLines[argLines.indexOf(flag) + 1];
    expect(argAfter("--max-turns")).toBe("40");
    expect(argAfter("--max-budget-usd")).toBe("1.5");
  });

  test("claude worker: read-only roles cannot edit; a timed-out run needs attention and --continue resumes it", async () => {
    const t = setupRepo({
      roles: { reviewer: { worker: "claude", model: "claude-sonnet-5-5", machine: "local" } },
      machines: { local: "local" },
    });
    const argsLog = join(t.root, "claude-args.txt");
    const sleepPid = join(t.root, "sleep.pid");
    installFakeClaude(
      t.binDir,
      `
printf '%s\\n' "$@" >> "${argsLog}"
printf -- '--\\n' >> "${argsLog}"
cat > /dev/null
if printf '%s\\n' "$@" | grep -qx -- '--resume'; then
  echo '{"type":"result","subtype":"success","is_error":false,"result":"Verdict: PASS","session_id":"ignored"}'
else
  bash -c 'sleep 30 & echo $! > "${sleepPid}"; wait'
fi
`,
    );
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Review.\n", "utf8");

    const start = runCrew(t, ["start", "--role", "reviewer", "--brief", briefPath, "--timeout", "1s"]);
    expect(start.exitCode).toBe(0);
    const jobId = extractJobId(start.stdout);
    expect(runCrew(t, ["wait", jobId, "--timeout", "15s"]).exitCode).toBe(5);

    const first = readFileSync(argsLog, "utf8").split("--\n")[0]?.split("\n") ?? [];
    const sessionId = first[first.indexOf("--session-id") + 1] ?? "";
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(first).toContain("--disallowedTools");
    expect(first).toEqual(expect.arrayContaining(["Edit", "Write", "NotebookEdit"]));
    // The grandchild (a tool command's child) was stopped too.
    expect(await waitUntilGone(Number(readFileSync(sleepPid, "utf8").trim()))).toBe(true);
    expect(first[first.indexOf("--model") + 1]).toBe("claude-sonnet-5-5");
    const stuck = JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${jobId}.json`), "utf8")) as {
      status: string;
      conversationId: string;
    };
    expect(stuck.status).toBe("attention");
    expect(stuck.conversationId).toBe(sessionId);

    const again = runCrew(t, ["start", "--role", "reviewer", "--brief", briefPath, "--continue", jobId]);
    expect(again.exitCode).toBe(0);
    const nextId = extractJobId(again.stdout);
    expect(runCrew(t, ["wait", nextId, "--timeout", "10s"]).exitCode).toBe(0);
    const second = readFileSync(argsLog, "utf8").split("--\n")[1]?.split("\n") ?? [];
    expect(second[second.indexOf("--resume") + 1]).toBe(sessionId);
    expect(second).not.toContain("--session-id");
   }, 60_000);

  // The role as named in crew.json, and the agent it runs when that is not its name.
  const reviewers: Array<[string, string?]> = [
    ["reviewer"], ["reviewer-claude-2", "reviewer"], ["security-reviewer"], ["security-reviewer-claude", "security-reviewer"], ["security-reviewer-claude-2", "security-reviewer"],
    ["security-reviewer-agy-claude"], ["architecture-reviewer-2"], ["design-check-2"], ["screens", "design-check"], ["second-look", "security-reviewer"], ["design-check-far", "journey-tester"],
    ["brief-check-2"], ["auditor-claude", "auditor"], ["deep-dive", "researcher"],
  ];
  for (const [role, agent] of reviewers) {
    test(`a ${role}${agent ? ` (agent ${agent})` : ""} cannot edit, and has a detached copy of the exact commit beside the branch's builder`, () => {
      const here = { worker: "claude", machine: "local" };
      const t = setupRepo({ roles: { [role]: { ...here, agent }, builder: here }, machines: { local: "local" }, maxJobs: { local: 3 } });
      const log = join(t.root, "started.txt");
      installFakeClaude(t.binDir, `cat > /dev/null
{ echo "denied: $(printf '%s\\n' "$@" | grep -xE 'Edit|Write|NotebookEdit' | xargs)"; git rev-parse HEAD; echo "branch: $(git branch --show-current)"; } >> "${log}.$CREW_JOB"
[[ "$CREW_JOB" == builder* ]] || sleep 30
echo '{"type":"result","result":"Status: DONE"}'`);
      writeFileSync(join(t.repo, "brief.md"), "Look at it.\n");
      gitIn(t, ["checkout", "-qb", "feat/cart"]);
      writeFileSync(join(t.repo, "cart.ts"), "1\n");
      gitIn(t, ["add", "cart.ts"]);
      gitIn(t, ["commit", "-qm", "cart"]);
      const sha = gitIn(t, ["rev-parse", "HEAD"]).stdout;
      gitIn(t, ["checkout", "-q", "main"]);
      const args = (as: string, branch: string): string[] => ["start", "--role", as, "--brief", join(t.repo, "brief.md"), "--branch", branch];

      const ids = [sha, "feat/cart"].map((given) => extractJobId(runCrew(t, args(role, given)).stdout));
      for (const id of ids) {
        for (let n = 0; n < 200 && !(existsSync(`${log}.${id}`) && readFileSync(`${log}.${id}`, "utf8").includes("branch:")); n++) Bun.sleepSync(50);
        expect(readFileSync(`${log}.${id}`, "utf8")).toBe(`denied: Edit Write NotebookEdit\n${sha}\nbranch: \n`);
      }
      expect(gitIn(t, ["branch", "--format=%(refname:short)"]).stdout.split("\n")).toEqual(["feat/cart", "main"]);
      const builder = runCrew(t, args("builder", "feat/cart"));
      expect({ code: builder.exitCode, err: builder.stderr }).toEqual({ code: 0, err: "" });
      expect(runCrew(t, ["wait", extractJobId(builder.stdout)]).exitCode).toBe(0);
      expect(readFileSync(`${log}.${extractJobId(builder.stdout)}`, "utf8")).toBe(`denied: \n${sha}\nbranch: feat/cart\n`);
      for (const id of ids) expect(runCrew(t, ["cancel", id]).exitCode).toBe(0);
    });
  }

  test("the guard knows a review job from a builder, on both workers", () => {
    for (const worker of ["claude", "agy"]) {
      const roles = Object.fromEntries([["builder", "builder"], ["second-look", "security-reviewer"], ["reviewer", "reviewer"]].map(([role = "", agent]) => [role, { worker, agent, machine: "local" }]));
      const t = setupRepo({ roles, machines: { local: "local" } });
      const hook = resolve(import.meta.dir, "..", "workers", ...(worker === "claude" ? ["claude", "hook.ts"] : ["agy", "plugin", "scripts", "guard.ts"]));
      const call = { tool_name: "Bash", tool_input: { command: "git commit -m x" }, toolCall: { args: { CommandLine: "git commit -m x" } } };
      writeFileSync(join(t.root, "call.json"), JSON.stringify(call));
      (worker === "claude" ? installFakeClaude : installFakeAgy)(t.binDir, `"${process.execPath}" "${hook}" < "${t.root}/call.json" > "${t.root}/said.$CREW_JOB"\necho '{"type":"result","result":"Status: DONE"}'`);
      writeFileSync(join(t.repo, "brief.md"), "Look.\n");
      t.env.CREW_READ_ONLY = "1"; // of the job that started this one: it must not stick
      for (const role of Object.keys(roles)) {
        const id = extractJobId(runCrew(t, ["start", "--role", role, "--brief", join(t.repo, "brief.md")]).stdout);
        expect(runCrew(t, ["wait", id]).exitCode).toBe(0);
        expect({ worker, role, refused: readFileSync(join(t.root, `said.${id}`), "utf8").includes('"deny"') }).toEqual({ worker, role, refused: role !== "builder" });
      }
    }
  });

  test("a role whose name and agent disagree about editing is refused, and an auditor is one wherever the word stands", () => {
    const here = { worker: "claude", machine: "local" };
    const t = setupRepo({ roles: { "type-check-fixer": { ...here, agent: "builder" }, "reviewer-2": { ...here, agent: "test-writer" }, "builder-strict": { ...here, agent: "reviewer" }, "design-check": { ...here, agent: "journey-tester" }, "security-auditor": here }, machines: { local: "local" } });
    installFakeClaude(t.binDir, `cat > /dev/null\nprintf '%s\\n' "$@" > "${t.root}/args.$CREW_JOB"\necho '{"type":"result","result":"Status: DONE"}'`);
    writeFileSync(join(t.repo, "brief.md"), "Look.\n");
    const start = (role: string): ReturnType<typeof runCrew> => runCrew(t, ["start", "--role", role, "--brief", join(t.repo, "brief.md")]);
    for (const [role, agent] of [["type-check-fixer", "builder"], ["reviewer-2", "test-writer"], ["builder-strict", "reviewer"]] as const) {
      const r = start(role);
      expect({ role, exit: r.exitCode, code: errorCode(r.stderr) }).toEqual({ role, exit: 1, code: "ROLE_UNCLEAR" });
      for (const word of [role, agent]) expect(r.stderr).toContain(word);
    }
    for (const role of ["design-check", "security-auditor"]) {
      const id = extractJobId(start(role).stdout);
      expect(runCrew(t, ["wait", id]).exitCode).toBe(0);
      expect(readFileSync(join(t.root, `args.${id}`), "utf8").split("\n")).toContain("Edit");
    }
  });

  test("a job is done only when its usage is written down: who waited for it finds the line", async () => {
    const t = setupRepo();
    installFakeAgy(t.binDir, `echo '{"result":"Status: DONE","usage":{"input_tokens":1}}'\ntouch "${t.root}/answered"`);
    writeFileSync(join(t.repo, "brief.md"), "Task.\n");
    mkdirSync(join(t.repo, ".crew"));
    const usage = join(t.repo, ".crew", "usage.jsonl");
    expect(Bun.spawnSync(["mkfifo", usage]).exitCode).toBe(0); // writing to it takes until somebody reads
    const id = extractJobId(runCrew(t, ["start", "--role", "builder", "--brief", join(t.repo, "brief.md")]).stdout);
    for (let n = 0; n < 200 && !existsSync(join(t.root, "answered")); n++) await Bun.sleep(25);
    await Bun.sleep(700);
    expect(readJobRecord(t, id).status).toBe("running");
    const line = await new Response(Bun.spawn(["cat", usage], { stdout: "pipe" }).stdout).text();
    expect(line).toContain(id);
    expect(runCrew(t, ["wait", id, "--timeout", "10s"]).exitCode).toBe(0);
    // A line that cannot be written does not cost the result.
    unlinkSync(usage);
    mkdirSync(usage);
    const next = extractJobId(runCrew(t, ["start", "--role", "builder", "--brief", join(t.repo, "brief.md")]).stdout);
    expect(runCrew(t, ["wait", next, "--timeout", "10s"]).exitCode).toBe(0);
    expect(readFileSync(join(t.repo, ".crew", "logs", `${next}.log`), "utf8")).toContain(`[job ${next}] its line in usage.jsonl could not be written: `);
  });

  test("claude worker: a bad --timeout is refused before anything starts", () => {
    const t = setupRepo();
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Audit.\n", "utf8");
    const r = runCrew(t, ["start", "--role", "auditor", "--brief", briefPath, "--timeout", "soon"]);
    expect(r.exitCode).toBe(1);
    expect(errorCode(r.stderr)).toBe("INVALID_TIMEOUT");
    expect(existsSync(join(t.repo, ".crew", "jobs")) ? readdirSync(join(t.repo, ".crew", "jobs")) : []).toEqual([]);
  });

  test("a project without the runner in its repo uses the installed skill, locally and over ssh", () => {
    const t = setupRepo();
    // The remote user has its own HOME with its own copy of the skill, at a different path from this runner.
    const remoteHome = join(t.root, "remote-home");
    const remoteSkill = join(remoteHome, ".claude", "skills", "claude-agent-crew");
    mkdirSync(join(remoteSkill, "workers"), { recursive: true });
    cpSync(resolve(import.meta.dir), join(remoteSkill, "runner"), { recursive: true });
    cpSync(resolve(import.meta.dir, "..", "workers", "agy"), join(remoteSkill, "workers", "agy"), { recursive: true });
    const remoteRepo = join(t.root, "remote-repo");
    mkdirSync(join(remoteRepo, ".claude"), { recursive: true });
    const rGit = (args: string[]): void => {
      const r = Bun.spawnSync(["git", ...args], { cwd: remoteRepo, env: t.env, stdout: "pipe", stderr: "pipe" });
      if (r.exitCode !== 0) throw new Error(`remote git ${args.join(" ")} failed: ${r.stderr.toString()}`);
    };
    const config = {
      roles: { remote: { worker: "agy", model: "gemini-3.8-flash-medium", machine: "dev-pc" } },
      machines: { local: "local", "dev-pc": "ssh factory@dev-pc" },
      paths: { "dev-pc": remoteRepo },
    };
    rGit(["init", "-b", "main"]);
    rGit(["config", "user.email", "test@example.com"]);
    rGit(["config", "user.name", "Test User"]);
    rGit(["config", "commit.gpgsign", "false"]);
    writeFileSync(join(remoteRepo, "brief.md"), "Remote brief.\n", "utf8");
    writeFileSync(join(remoteRepo, ".claude", "crew.json"), JSON.stringify(config), "utf8");
    rGit(["add", "brief.md", ".claude/crew.json"]);
    rGit(["commit", "-m", "remote init"]);
    writeFileSync(join(t.repo, ".claude", "crew.json"), JSON.stringify(config), "utf8");
    writeFileSync(join(t.repo, "brief.md"), "Remote brief.\n", "utf8");

    // A fake ssh that runs the remote command as given: no rewriting of the runner path.
    const sshBin = join(t.binDir, "ssh");
    const sshLog = join(t.root, "ssh.log");
    writeFileSync(
      sshBin,
      `#!/usr/bin/env bash\nset -euo pipefail\nprintf '%s\\n' "\${@: -1}" >> "${sshLog}"\nHOME="${remoteHome}" bash -c "\${@: -1}"\n`,
      "utf8",
    );
    chmodSync(sshBin, 0o755);
    installFakeAgy(t.binDir, `echo '{"conversation_id":"c-installed","result":"Status: DONE\\nok"}'`);

    const start = runCrew(t, ["start", "--role", "remote", "--brief", join(t.repo, "brief.md")]);
    expect(start.exitCode).toBe(0);
    const jobId = extractJobId(start.stdout);
    // The remote ran its own installed copy...
    expect(readFileSync(sshLog, "utf8")).toContain("$HOME/.claude/skills/claude-agent-crew/runner/crew.ts");
    expect(existsSync(join(remoteRepo, ".crew", "jobs", `${jobId}.json`))).toBe(true);
    // ...but the printed next step names this machine's runner, not the remote path, and works as printed.
    const nextLine = start.stdout.split("\n").find((l) => l.startsWith("Next: ")) ?? "";
    expect(nextLine).toContain(CREW_TS);
    expect(nextLine).not.toContain(remoteHome);
    const wait = Bun.spawnSync(["bash", "-c", `${nextLine.slice("Next: ".length)} --timeout 10s`], {
      cwd: t.repo,
      env: t.env,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(wait.exitCode).toBe(0);
    const result = runCrew(t, ["result", jobId]);
    expect(result.stdout).toContain("ok");
    expect(result.stdout).not.toContain(remoteHome);

    // A missing brief for a remote role is refused plainly, before any ssh call.
    rmSync(sshLog);
    const missing = runCrew(t, ["start", "--role", "remote", "--brief", join(t.root, "nope.md")]);
    expect(missing.exitCode).toBe(1);
    expect(errorCode(missing.stderr)).toBe("BRIEF_NOT_FOUND");
    expect(existsSync(sshLog)).toBe(false);
  });

  test("a role can name the agent definition it uses (agent defaults to the role name)", () => {
    const t = setupRepo({
      roles: {
        "builder-strong": { worker: "agy", model: "claude-sonnet-5-5-medium", machine: "local", agent: "builder" },
        builder: { worker: "agy", model: "gemini-3.8-flash-medium", machine: "local" },
      },
      machines: { local: "local" },
    });
    const argsLog = join(t.root, "agy-args.txt");
    installFakeAgy(
      t.binDir,
      `printf '%s\\n' "$@" >> "${argsLog}"; printf -- '--\\n' >> "${argsLog}"
echo '{"conversation_id":"c-agent","result":"Status: DONE\\nok"}'`,
    );
    const briefPath = join(t.repo, "brief.md");
    writeFileSync(briefPath, "Build.\n", "utf8");

    for (const [role, branch] of [["builder-strong", "feat/strong"], ["builder", "feat/plain"]] as const) {
      const start = runCrew(t, ["start", "--role", role, "--brief", briefPath, "--branch", branch]);
      expect(start.exitCode).toBe(0);
      expect(runCrew(t, ["wait", extractJobId(start.stdout), "--timeout", "10s"]).exitCode).toBe(0);
    }
    const [strong, plain] = readFileSync(argsLog, "utf8").split("--\n").map((b) => b.split("\n"));
    expect(strong?.[(strong?.indexOf("--agent") ?? -2) + 1]).toBe("builder");
    expect(strong?.[(strong?.indexOf("--model") ?? -2) + 1]).toBe("claude-sonnet-5-5-medium");
    expect(plain?.[(plain?.indexOf("--agent") ?? -2) + 1]).toBe("builder");
    expect(plain?.[(plain?.indexOf("--model") ?? -2) + 1]).toBe("gemini-3.8-flash-medium");
  });
});

describe("where a job branch starts (#698)", () => {
  /** A bare origin with main, and the runner's checkout left behind it by a commit pushed from another clone. */
  function setupBehindRemote(): { t: TestEnv; push: (branch: string, file: string) => string } {
    const t = setupRepo();
    const bare = join(t.root, "origin.git");
    const other = join(t.root, "other");
    const ok = (args: string[], cwd: string): string => {
      const r = Bun.spawnSync(["git", ...args], { cwd, env: t.env, stdout: "pipe", stderr: "pipe" });
      if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr.toString()}`);
      return r.stdout.toString().trim();
    };
    ok(["init", "-q", "--bare", "-b", "main", bare], t.root);
    ok(["remote", "add", "origin", bare], t.repo);
    ok(["push", "-q", "-u", "origin", "main"], t.repo);
    ok(["clone", "-q", bare, other], t.root);
    ok(["config", "user.email", "test@example.com"], other);
    ok(["config", "user.name", "Test User"], other);
    ok(["config", "commit.gpgsign", "false"], other);
    const push = (branch: string, file: string): string => {
      const exists = Bun.spawnSync(["git", "show-ref", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: other, env: t.env }).exitCode === 0;
      ok(exists ? ["checkout", "-q", branch] : ["checkout", "-q", "-b", branch, "origin/main"], other);
      writeFileSync(join(other, file), `${file}\n`, "utf8");
      ok(["add", file], other);
      ok(["commit", "-q", "-m", `add ${file}`], other);
      ok(["push", "-q", "origin", branch], other);
      return ok(["rev-parse", "HEAD"], other);
    };
    ok(["checkout", "-q", "main"], other);
    push("main", "newer-on-main.txt");
    installFakeAgy(t.binDir, `echo '{"conversation_id":"c1","result":"Status: DONE\\nok"}'`);
    writeFileSync(join(t.repo, "brief.md"), "Task.\n", "utf8");
    return { t, push };
  }

  function startBuilder(t: TestEnv, branch: string): { exitCode: number; stdout: string; stderr: string; worktree: string } {
    const res = runCrew(t, ["start", "--role", "builder", "--brief", join(t.repo, "brief.md"), "--branch", branch]);
    if (res.exitCode !== 0) return { ...res, worktree: "" };
    const jobId = extractJobId(res.stdout);
    runCrew(t, ["wait", jobId, "--timeout", "10s"]);
    const job = JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${jobId}.json`), "utf8")) as { worktree: string };
    return { ...res, worktree: job.worktree };
  }

  /** Makes a local branch at `from` with one commit that is not on the remote; returns that commit. */
  function commitLocally(t: TestEnv, branch: string, from: string, file: string): string {
    gitIn(t, ["branch", branch, from]);
    const scratch = join(t.root, `scratch-${file}`);
    expect(gitIn(t, ["worktree", "add", "-q", scratch, branch]).exitCode).toBe(0);
    writeFileSync(join(scratch, file), `${file}\n`, "utf8");
    gitIn(t, ["add", file], scratch);
    gitIn(t, ["commit", "-q", "-m", "local only"], scratch);
    const tip = gitIn(t, ["rev-parse", "HEAD"], scratch).stdout;
    gitIn(t, ["worktree", "remove", scratch]);
    return tip;
  }

  test("a new job branch starts from the remote's current main, not the runner's stale HEAD", () => {
    const { t } = setupBehindRemote();
    const remoteMain = gitIn(t, ["ls-remote", "origin", "refs/heads/main"]).stdout.split(/\s/)[0];
    const staleHead = gitIn(t, ["rev-parse", "HEAD"]).stdout;
    expect(remoteMain).not.toBe(staleHead);
    // A local branch named like the remote one must not be taken as the base.
    expect(gitIn(t, ["branch", "origin/main", staleHead]).exitCode).toBe(0);

    const job = startBuilder(t, "feat/fresh");
    expect(job.exitCode).toBe(0);
    expect(gitIn(t, ["rev-parse", "HEAD"], job.worktree).stdout).toBe(remoteMain);
    expect(existsSync(join(job.worktree, "newer-on-main.txt"))).toBe(true);
    // The runner's own checkout is left where it was.
    expect(gitIn(t, ["rev-parse", "HEAD"]).stdout).toBe(staleHead);
  });

  test("a review of a commit this machine does not have is fetched first, and measured; one that is nowhere is refused", () => {
    const { t, push } = setupBehindRemote();
    push("feat/other", "a.ts");
    const review = (branch: string): ReturnType<typeof runCrew> => runCrew(t, ["start", "--role", "reviewer", "--brief", join(t.repo, "brief.md"), "--branch", branch]);
    const sha = push("feat/other", "b.ts");
    expect(gitIn(t, ["cat-file", "-e", sha]).exitCode).not.toBe(0);
    for (const given of [sha, "feat/other"]) {
      const r = review(given);
      expect({ given, code: r.exitCode, size: r.stdout.includes("Size: 2 changed lines") }).toEqual({ given, code: 0, size: true });
      const job = JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${extractJobId(r.stdout)}.json`), "utf8")) as { head: string };
      expect(job.head).toBe(sha);
      runCrew(t, ["wait", extractJobId(r.stdout), "--timeout", "10s"]);
    }
    expect(errorCode(review("f".repeat(40)).stderr)).toBe("WORKTREE_CREATE_FAILED");
    // As the runner on another machine: the one that asked has measured it.
    const there = setupBehindRemote();
    const far = there.push("feat/far", "far.ts");
    const r = runCrew({ ...there.t, env: { ...there.t.env, CREW_ROUNDS_COUNTED: "1" } }, ["start", "--role", "reviewer", "--brief", join(there.t.repo, "brief.md"), "--local", "--branch", far]);
    expect({ code: r.exitCode, head: r.stdout.includes(`Head: ${far}`) }).toEqual({ code: 0, head: true });
    runCrew(there.t, ["wait", extractJobId(r.stdout), "--timeout", "10s"]);
  });

  test("a --branch that git would read as an instruction to write a branch is refused, and no branch changes", () => {
    const { t, push } = setupBehindRemote();
    push("feat/small", "small.ts");
    commitLocally(t, "feat/mine", "main", "mine.ts");
    const refs = (): string => gitIn(t, ["for-each-ref", "--format=%(refname) %(objectname)"]).stdout;
    const before = refs();
    for (const given of ["+feat/small:refs/heads/feat/mine", "refs/heads/*:refs/heads/*", "feat/small:feat/mine", "+feat/small"]) {
      const flags: Array<[string, string[]]> = [["--branch", ["--branch", given]], ["--base", ["--branch", "feat/mine", "--base", given]], ["--of", ["--branch", "feat/mine", "--of", given]]];
      for (const [flag, args] of flags) {
        const r = runCrew(t, ["start", "--role", "reviewer", "--brief", join(t.repo, "brief.md"), ...args]);
        expect({ given, flag, refused: r.exitCode !== 0, same: refs() === before }).toEqual({ given, flag, refused: true, same: true });
      }
      expect(errorCode(runCrew(t, ["start", "--role", "reviewer", "--brief", join(t.repo, "brief.md"), "--branch", given]).stderr)).toBe("INVALID_BRANCH");
    }
    expect(existsSync(join(t.repo, ".crew", "jobs")) ? readdirSync(join(t.repo, ".crew", "jobs")) : []).toEqual([]);
  });

  test("the remote's default branch is used when it is not main", () => {
    const { t, push } = setupBehindRemote();
    const trunk = push("trunk", "on-trunk.txt");
    expect(gitIn(t, ["symbolic-ref", "HEAD", "refs/heads/trunk"], join(t.root, "origin.git")).exitCode).toBe(0);
    const job = startBuilder(t, "feat/from-trunk");
    expect(job.exitCode).toBe(0);
    expect(gitIn(t, ["rev-parse", "HEAD"], job.worktree).stdout).toBe(trunk);
  });

  test("a failed fetch refuses with a fix instead of using the stale HEAD", () => {
    const { t } = setupBehindRemote();
    expect(gitIn(t, ["remote", "set-url", "origin", join(t.root, "missing.git")]).exitCode).toBe(0);
    const res = startBuilder(t, "feat/offline");
    expect(res.exitCode).not.toBe(0);
    const err = JSON.parse(res.stderr.trim().split("\n").pop() ?? "{}") as { code: string; message: string; fix: string };
    expect(err.code).toBe("FETCH_FAILED");
    expect(err.message).toContain("stale base");
    expect(err.fix).toContain("fetch origin");
    expect(gitIn(t, ["show-ref", "--verify", "--quiet", "refs/heads/feat/offline"]).exitCode).not.toBe(0);
    expect(existsSync(join(t.repo, ".crew", "worktrees", "feat-offline"))).toBe(false);
  });

  test("a branch that exists only on the remote (an open PR) is checked out at its remote head", () => {
    const { t, push } = setupBehindRemote();
    const prHead = push("feat/open-pr", "pr-work.txt");
    const job = startBuilder(t, "feat/open-pr");
    expect(job.exitCode).toBe(0);
    expect(gitIn(t, ["rev-parse", "HEAD"], job.worktree).stdout).toBe(prHead);
    expect(gitIn(t, ["rev-parse", "--abbrev-ref", "@{upstream}"], job.worktree).stdout).toBe("origin/feat/open-pr");
  });

  test("a local branch behind the remote is moved up to it, and says so", () => {
    const { t, push } = setupBehindRemote();
    const first = push("feat/behind", "one.txt");
    gitIn(t, ["fetch", "-q", "origin"]);
    gitIn(t, ["branch", "feat/behind", first]);
    const second = push("feat/behind", "two.txt");
    const job = startBuilder(t, "feat/behind");
    expect(job.exitCode).toBe(0);
    expect(gitIn(t, ["rev-parse", "HEAD"], job.worktree).stdout).toBe(second);
    expect(job.stdout).toContain(`moved it up to ${second.slice(0, 12)}`);
  });

  test("a local branch ahead of the remote keeps its unpushed commits", () => {
    const { t, push } = setupBehindRemote();
    const pushed = push("feat/ahead", "pushed.txt");
    gitIn(t, ["fetch", "-q", "origin"]);
    const local = commitLocally(t, "feat/ahead", pushed, "local.txt");
    const job = startBuilder(t, "feat/ahead");
    expect(job.exitCode).toBe(0);
    expect(gitIn(t, ["rev-parse", "HEAD"], job.worktree).stdout).toBe(local);
    expect(job.stdout).not.toContain("moved it up");
  });

  test("a local branch that diverged starts from the remote head, and its old tip is kept", () => {
    const { t, push } = setupBehindRemote();
    const base = push("feat/split", "base.txt");
    gitIn(t, ["fetch", "-q", "origin"]);
    const localTip = commitLocally(t, "feat/split", base, "mine.txt");
    const remoteTip = push("feat/split", "theirs.txt");

    const job = startBuilder(t, "feat/split");
    expect(job.exitCode).toBe(0);
    expect(gitIn(t, ["rev-parse", "HEAD"], job.worktree).stdout).toBe(remoteTip);
    const backup = `crew-backup/feat/split/${localTip.slice(0, 12)}`;
    expect(gitIn(t, ["rev-parse", backup]).stdout).toBe(localTip);
    expect(job.stdout).toContain("had diverged");
    expect(job.stdout).toContain(backup);
  });
});
