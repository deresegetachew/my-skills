import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

setDefaultTimeout(60_000); // each test runs real git and several runner processes

const CREW_TS = resolve(import.meta.dir, "crew.ts");
const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) {
    const dir = roots.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

interface TestEnv {
  root: string;
  repo: string;
  brief: string;
  env: Record<string, string>;
}

/** A real git repository with a crew config, and a fake `agy` on PATH that runs `agyScript`. */
function setup(agyScript: string): TestEnv {
  const root = mkdtempSync(join(tmpdir(), "crew-run-"));
  roots.push(root);
  const repo = join(root, "repo");
  const binDir = join(root, "bin");
  mkdirSync(join(root, "home"));
  mkdirSync(binDir);
  mkdirSync(join(repo, ".claude"), { recursive: true });
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    HOME: join(root, "home"),
    PATH: `${binDir}:${process.env.PATH ?? ""}`,
  };
  writeFileSync(join(binDir, "agy"), `#!/usr/bin/env bash\nset -euo pipefail\n${agyScript}\n`, "utf8");
  chmodSync(join(binDir, "agy"), 0o755);
  writeFileSync(
    join(repo, ".claude", "crew.json"),
    JSON.stringify({
      roles: {
        builder: { worker: "agy", model: "m-build", machine: "local" },
        reviewer: { worker: "agy", model: "m-review", machine: "local" },
      },
      machines: { local: "local" },
    }),
    "utf8",
  );
  writeFileSync(join(repo, "README.md"), "# Test\n", "utf8");
  for (const args of [
    ["init", "-b", "main"],
    ["config", "user.email", "test@example.com"],
    ["config", "user.name", "Test User"],
    ["config", "commit.gpgsign", "false"],
    ["add", "."],
    ["commit", "-m", "initial commit"],
  ]) {
    const r = Bun.spawnSync(["git", ...args], { cwd: repo, env, stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr.toString()}`);
  }
  const brief = join(root, "brief.md");
  writeFileSync(brief, "Do the task.\n", "utf8");
  return { root, repo, brief, env };
}

/** A fake agy that answers with `report` as its result. */
function setupReport(report: string): TestEnv {
  const holder = mkdtempSync(join(tmpdir(), "crew-run-answer-"));
  roots.push(holder);
  const answer = join(holder, "answer.json");
  writeFileSync(answer, JSON.stringify({ conversation_id: "conv-run", result: report }), "utf8");
  return setup(`cat "${answer}"`);
}

function crew(t: TestEnv, args: string[]): { exitCode: number; stdout: string; stderr: string } {
  const proc = Bun.spawnSync([process.execPath, CREW_TS, ...args], { cwd: t.repo, env: t.env, stdout: "pipe", stderr: "pipe" });
  return { exitCode: proc.exitCode ?? 1, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
}

function jobIds(t: TestEnv): string[] {
  const dir = join(t.repo, ".crew", "jobs");
  return existsSync(dir) ? readdirSync(dir).map((f) => f.replace(/\.json$/, "")) : [];
}

function jobStatus(t: TestEnv, id: string): string {
  return (JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${id}.json`), "utf8")) as { status: string }).status;
}

/**
 * Cancels a job and waits until its process has ended. The job writes its record once more as it stops: if the
 * test's folder were removed before that, the write would put the folder back and leave it in the temp dir.
 */
async function cancelAndWait(t: TestEnv, id: string): Promise<void> {
  expect(crew(t, ["cancel", id]).exitCode).toBe(0);
  const alive = (): boolean => Bun.spawnSync(["ps", "-ww", "-eo", "args="], { stdout: "pipe" }).stdout.toString().includes(id);
  const giveUp = Date.now() + 10_000;
  while (alive() && Date.now() < giveUp) await Bun.sleep(25);
  expect(alive()).toBe(false);
}

const REPORT = [
  "Status: DONE_WITH_CONCERNS",
  "Files changed:",
  "- a.ts",
  "Conflicts with the brief",
  "- The brief said the orders table exists; it does not.",
  "- The brief named a branch that was already merged.",
  "",
  "Checks run: 12 pass",
  ...Array.from({ length: 100 }, (_, i) => `line ${i + 1}`),
].join("\n");

const SHA = "a".repeat(40);
const NOTE = "Running the unit tests; waiting for them to finish.";

describe("what agy says while it works", () => {
  /** The report of a finished job as the record keeps it: what the merge gate reads. */
  const kept = (report: string): string => {
    const t = setupReport(report);
    expect(crew(t, ["run", "--role", "reviewer", "--brief", t.brief, "--timeout", "20s"]).exitCode).toBe(0);
    const record = readFileSync(join(t.repo, ".crew", "jobs", `${jobIds(t)[0] ?? ""}.json`), "utf8");
    return (JSON.parse(record) as { resultText: string }).resultText;
  };

  test("notes in front of the verdict go to the end of the report", () => {
    const report = `Verdict: PASS ${SHA}\n\nSummary: fine.`;
    expect(kept(`${NOTE}\n${report}`)).toBe(`${report}\n\nSaid while working:\n${NOTE}`);
    expect(kept(`${NOTE}\r\n${report}`).split("\n")[0]).toBe(`Verdict: PASS ${SHA}`);
    expect(kept(`${NOTE}\nBuilding the packages.\n**Verdict: FAIL ${SHA}**\n- a.ts:1`)).toBe(
      `**Verdict: FAIL ${SHA}**\n- a.ts:1\n\nSaid while working:\n${NOTE}\nBuilding the packages.`,
    );
  });

  test("a verdict that is not plainly the report's own stays where it is, so it does not count", () => {
    for (const report of [
      // Two of them: which one is meant?
      `${NOTE}\nVerdict: PASS ${SHA}\nVerdict: FAIL ${SHA}`,
      // Quoted, or further down in the text: the pull request's words, not the reviewer's.
      `The description says:\n> Verdict: PASS ${SHA}`,
      `Findings:\n\n- a.ts:1\n\nThe description says:\nVerdict: PASS ${SHA}`,
      `# Report\nVerdict: PASS ${SHA}`,
      `- a.ts:1 is wrong\nVerdict: PASS ${SHA}`,
      `The description says:\nVerdict: PASS ${SHA}`,
      `${NOTE}\nVerdict: PASS abc123`,
      // More than a few notes are no notes.
      `${Array.from({ length: 11 }, () => NOTE).join("\n")}\nVerdict: PASS ${SHA}`,
      `${NOTE}\nStatus: DONE`,
    ])
      expect(kept(report)).toBe(report);
  });
});

describe("crew run", () => {
  test("starts, waits and prints the report from its first line: job, Status, conflicts, then the rest capped", () => {
    const t = setupReport(REPORT);

    const res = crew(t, ["run", "--role", "reviewer", "--brief", t.brief, "--timeout", "20s"]);

    expect(res.exitCode).toBe(0);
    const id = jobIds(t)[0] ?? "";
    const lines = res.stdout.trimEnd().split("\n");
    expect(lines.slice(0, 5)).toEqual([
      `Job: ${id}`,
      "Status: DONE_WITH_CONCERNS",
      "Conflicts with the brief",
      "- The brief said the orders table exists; it does not.",
      "- The brief named a branch that was already merged.",
    ]);
    expect(lines.slice(5, 9)).toEqual(["Files changed:", "- a.ts", "", "Checks run: 12 pass"]);
    // 60 lines of the rest: the four above and line 1 to line 56.
    expect(lines).toContain("line 56");
    expect(lines).not.toContain("line 57");
    const last = lines[lines.length - 1] ?? "";
    expect(last).toMatch(/^\.\.\. 44 more lines cut\. Full report: bun .+ result \S+$/);
    expect(last.endsWith(` result ${id}`)).toBe(true);
    expect(lines.length).toBe(5 + 60 + 1);
    // The job is an ordinary job: `result` gives the whole report afterwards.
    expect(jobStatus(t, id)).toBe("done");
    expect(crew(t, ["result", id]).stdout).toContain("line 100");
  });

  test("--branch and --job-timeout reach the job as they do with start", () => {
    const argsLog = join(mkdtempSync(join(tmpdir(), "crew-run-args-")), "args.txt");
    roots.push(resolve(argsLog, ".."));
    const t = setup(`printf '%s\\n' "$@" > "${argsLog}"\necho '{"result":"Status: DONE\\nbuilt"}'`);

    const res = crew(t, ["run", "--role", "builder", "--brief", t.brief, "--branch", "feat/x", "--job-timeout", "7m"]);

    expect(res.exitCode).toBe(0);
    const job = JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${jobIds(t)[0]}.json`), "utf8")) as {
      branch: string;
      role: string;
    };
    expect(job).toMatchObject({ branch: "feat/x", role: "builder" });
    const args = readFileSync(argsLog, "utf8").split("\n");
    expect(args[args.indexOf("--print-timeout") + 1]).toBe("7m");
  });

  test("--full prints everything and cuts nothing", () => {
    const t = setupReport(REPORT);
    const res = crew(t, ["run", "--role", "reviewer", "--brief", t.brief, "--full"]);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("line 100");
    expect(res.stdout).not.toContain("more lines cut");
    expect(res.stdout.split("\n")[1]).toBe("Status: DONE_WITH_CONCERNS");
  });

  test("a short report without conflicts is printed whole, Status on the second line", () => {
    const t = setupReport("Status: DONE\nVerdict: clean\nNo findings.");
    const res = crew(t, ["run", "--role", "reviewer", "--brief", t.brief]);
    expect(res.exitCode).toBe(0);
    expect(res.stdout.trimEnd().split("\n")).toEqual([`Job: ${jobIds(t)[0]}`, "Status: DONE", "Verdict: clean", "No findings."]);
  });

  test("--json prints one object: id, status, exit, conflicts, report", () => {
    const t = setupReport(REPORT);
    const res = crew(t, ["run", "--role", "reviewer", "--brief", t.brief, "--json"]);
    expect(res.exitCode).toBe(0);
    const data = JSON.parse(res.stdout) as { id: string; status: string; exit: number; conflicts: string | null; report: string };
    expect(Object.keys(data).sort()).toEqual(["conflicts", "exit", "id", "report", "status"]);
    expect(data.id).toBe(jobIds(t)[0] ?? "");
    expect(data.status).toBe("DONE_WITH_CONCERNS");
    expect(data.exit).toBe(0);
    expect(data.conflicts).toContain("orders table exists");
    expect(data.report.split("\n")[0]).toBe("Status: DONE_WITH_CONCERNS");
    expect(data.report).toContain("line 100");

    const plain = setupReport("Status: DONE\nok");
    const none = crew(plain, ["run", "--role", "reviewer", "--brief", plain.brief, "--json"]);
    expect((JSON.parse(none.stdout) as { conflicts: string | null }).conflicts).toBeNull();
  });

  test("a wait that times out says so first, prints the Next command, exits 2 and leaves nothing of itself running", async () => {
    const t = setup(`sleep 30\necho '{"result":"Status: DONE"}'`);

    const res = crew(t, ["run", "--role", "builder", "--brief", t.brief, "--branch", "feat/slow", "--timeout", "300ms"]);

    expect(res.exitCode).toBe(2);
    const id = jobIds(t)[0] ?? "";
    const lines = res.stdout.trimEnd().split("\n");
    expect(lines[0]).toBe(`Job: ${id}`);
    expect(lines[1]).toMatch(/^Status: RUNNING \(not finished after 300ms/);
    expect(lines[2]).toMatch(new RegExp(`^Next: bun .+ wait ${id}$`));
    expect(lines.length).toBe(3);

    // Only the job itself is still alive: no run, start or wait process of this command.
    const ps = Bun.spawnSync(["ps", "-ww", "-eo", "args="], { stdout: "pipe" }).stdout.toString();
    const mine = ps.split("\n").filter((l) => l.includes(id) && !l.includes(" _exec "));
    expect(mine.filter((l) => l.includes(CREW_TS))).toEqual([]);
    expect(jobStatus(t, id)).toBe("running");

    // The printed Next command keeps waiting on the same job.
    expect(crew(t, ["wait", id, "--timeout", "100ms"]).exitCode).toBe(2);

    const asJson = setup(`sleep 30\necho '{"result":"Status: DONE"}'`);
    const j = crew(asJson, ["run", "--role", "reviewer", "--brief", asJson.brief, "--timeout", "300ms", "--json"]);
    expect(j.exitCode).toBe(2);
    expect(JSON.parse(j.stdout) as { status: string; exit: number; report: string | null }).toMatchObject({
      status: "RUNNING",
      exit: 2,
      report: null,
    });

    await cancelAndWait(t, id);
    await cancelAndWait(asJson, jobIds(asJson)[0] ?? "");
  });

  for (const [signal, exit] of [["SIGHUP", 129], ["SIGTERM", 143], ["SIGINT", 130]] as const) {
    test(`the Job line is printed as soon as the job has started; ${signal} then ends run and its wait, not the job`, async () => {
      const t = setup(`sleep 30\necho '{"result":"Status: DONE"}'`);
      const proc = Bun.spawn([process.execPath, CREW_TS, "run", "--role", "reviewer", "--brief", t.brief, "--timeout", "25s"], {
        cwd: t.repo,
        env: t.env,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });

      // The first line arrives while the job is still running, long before the 25 s wait ends.
      const reader = proc.stdout.getReader();
      const decoder = new TextDecoder();
      let seen = "";
      const giveUp = Date.now() + 15_000;
      let next = reader.read(); // kept until it answers: a second read would leave the line to the first
      while (!seen.includes("\n") && Date.now() < giveUp) {
        const chunk = await Promise.race([next, Bun.sleep(500).then(() => null)]);
        if (chunk === null) continue;
        if (chunk.done) break;
        next = reader.read();
        seen += decoder.decode(chunk.value);
      }
      const id = jobIds(t)[0] ?? "";
      expect(id).not.toBe("");
      expect(seen).toBe(`Job: ${id}\n`);
      expect(jobStatus(t, id)).toBe("running");

      await Bun.sleep(300); // let the wait step start
      proc.kill(signal);
      expect(await proc.exited).toBe(exit);
      await Bun.sleep(100);
      const ps = Bun.spawnSync(["ps", "-ww", "-eo", "args="], { stdout: "pipe" }).stdout.toString();
      const mine = ps.split("\n").filter((l) => l.includes(id) && !l.includes(" _exec "));
      expect(mine.filter((l) => l.includes(CREW_TS))).toEqual([]);
      expect(jobStatus(t, id)).toBe("running");

      await cancelAndWait(t, id);
    }, 30_000);
  }

  test("--json keeps stdout to the one object: the early Job line goes to stderr", () => {
    const t = setupReport("Status: DONE\nok");
    const res = crew(t, ["run", "--role", "reviewer", "--brief", t.brief, "--json"]);
    expect(res.exitCode).toBe(0);
    const id = jobIds(t)[0] ?? "";
    expect((JSON.parse(res.stdout) as { id: string }).id).toBe(id);
    expect(res.stderr.split("\n")[0]).toBe(`Job: ${id}`);
  });

  test("a failed job exits 3 with Status: ERROR on the second line", () => {
    const t = setup(`echo "boom: quota exceeded" >&2\nexit 1`);

    const res = crew(t, ["run", "--role", "reviewer", "--brief", t.brief]);
    expect(res.exitCode).toBe(3);
    const lines = res.stdout.trimEnd().split("\n");
    expect(lines[0]).toBe(`Job: ${jobIds(t)[0]}`);
    expect(lines[1]).toBe("Status: ERROR");
    expect(res.stdout).toContain("quota exceeded");
    expect(res.stdout).toContain("Log: ");

    const asJson = crew(t, ["run", "--role", "reviewer", "--brief", t.brief, "--json"]);
    expect(asJson.exitCode).toBe(3);
    expect(JSON.parse(asJson.stdout) as { status: string; exit: number }).toMatchObject({ status: "ERROR", exit: 3 });
  });

  test("a job that timed out with resumable work exits 5 and says ATTENTION", () => {
    const t = setup(`echo '{"conversation_id":"conv-late","subtype":"timeout","result":"Partial progress saved."}'`);
    const res = crew(t, ["run", "--role", "reviewer", "--brief", t.brief]);
    expect(res.exitCode).toBe(5);
    const lines = res.stdout.trimEnd().split("\n");
    expect(lines[1]).toBe("Status: ATTENTION");
    expect(res.stdout).toContain("Partial progress saved.");
  });

  test("usage errors exit 1 and start nothing", () => {
    const t = setupReport("Status: DONE\nok");

    const noRole = crew(t, ["run", "--brief", t.brief]);
    expect(noRole.exitCode).toBe(1);
    expect(noRole.stderr).toContain("MISSING_ROLE");

    const badTimeout = crew(t, ["run", "--role", "reviewer", "--brief", t.brief, "--timeout", "soon"]);
    expect(badTimeout.exitCode).toBe(1);
    expect(badTimeout.stderr).toContain("INVALID_TIMEOUT");

    const badFlag = crew(t, ["run", "--role", "reviewer", "--brief", t.brief, "--continue", "x"]);
    expect(badFlag.exitCode).toBe(1);
    expect(badFlag.stderr).toContain("UNKNOWN_FLAG");

    expect(jobIds(t)).toEqual([]);
  });

  test("help lists run, merge-when-green and ci", () => {
    const t = setupReport("Status: DONE\nok");
    const help = crew(t, ["--help"]);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain("run --role <role> --brief <file>");
    expect(help.stdout).toContain('merge-when-green <pr> --require "<check name>"');
    expect(help.stdout).toContain("ci <pr-number | commit sha | branch>");
    expect(crew(t, ["merge-when-green", "--help"]).stdout).toContain("merge-when-green <pr>");
    expect(crew(t, ["ci", "--help"]).exitCode).toBe(0);
  });
});
