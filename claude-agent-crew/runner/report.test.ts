import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CREW_TS = resolve(import.meta.dir, "crew.ts");
const SHA = "a".repeat(40);
const roots: string[] = [];
setDefaultTimeout(60_000);
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Ran {
  /** The first line `result` prints, which the merge gate reads. */
  first: string;
  out: string;
  status: string;
  costUsd: number | undefined;
  outputTokens: number | undefined;
  /** What the second run was asked, and its arguments; null when there was none. */
  asked: { prompt: string; args: string[] } | null;
  session: string;
}

/** Runs one job whose worker says `last`, and `again` when its session is resumed (null: that run fails). */
function run(role: string, last: string, again: string | null = "", lastFails = false): Ran {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "crew-report-")));
  roots.push(root);
  const repo = join(root, "repo");
  for (const dir of [join(repo, ".claude"), join(root, "bin"), join(root, "home")]) mkdirSync(dir, { recursive: true });
  const env: Record<string, string | undefined> = { ...process.env, HOME: join(root, "home"), PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`, CLAUDE_CONFIG_DIR: undefined };
  const claude = { worker: "claude", machine: "local" };
  writeFileSync(join(repo, ".claude", "crew.json"), JSON.stringify({ roles: { "reviewer-claude": claude, "design-check": claude, builder: claude } }));
  for (const args of [["init", "-q", "-b", "main"], ["add", "-A"], ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "x"]]) {
    if (Bun.spawnSync(["git", ...args], { cwd: repo, env }).exitCode !== 0) throw new Error(`git ${args.join(" ")}`);
  }
  const answer = (text: string | null, fails: boolean, cost: number): string =>
    JSON.stringify({ type: "result", is_error: fails, result: text ?? "no", session_id: "SID", total_cost_usd: cost, usage: { output_tokens: 10 } });
  writeFileSync(join(root, "first"), answer(last, lastFails, 0.5));
  writeFileSync(join(root, "again"), answer(again, again === null, 0.75));
  writeFileSync(join(root, "bin", "claude"), `#!/usr/bin/env bash
n=first
for a in "$@"; do [ "$a" = --resume ] && n=again; done
printf '%s\\0' "$@" > "${root}/args-$n"
cat > "${root}/stdin-$n"
while [ $# -gt 0 ]; do case "$1" in --session-id|--resume) sid=$2;; esac; shift; done
echo "$sid" > "${root}/sid-$n"
sed "s/SID/$sid/" "${root}/$n"
`);
  chmodSync(join(root, "bin", "claude"), 0o755);
  writeFileSync(join(root, "brief.md"), "Look.\n");
  const crew = (args: string[]) => Bun.spawnSync([process.execPath, CREW_TS, ...args], { cwd: repo, env, stdout: "pipe", stderr: "pipe" });
  const ran = crew(["run", "--role", role, "--brief", join(root, "brief.md")]);
  const id = /^Job: (\S+)/m.exec(ran.stdout.toString())?.[1] ?? "";
  if (!id) throw new Error(`crew run: ${ran.stdout.toString()}${ran.stderr.toString()}`);
  const out = crew(["result", id]).stdout.toString().trim();
  const record = JSON.parse(readFileSync(join(repo, ".crew", "jobs", `${id}.json`), "utf8")) as { status: string; costUsd?: number };
  const usage = JSON.parse(readFileSync(join(repo, ".crew", "usage.jsonl"), "utf8").trim()) as { usage: { output_tokens?: number } };
  const asked = existsSync(join(root, "args-again"))
    ? { prompt: readFileSync(join(root, "stdin-again"), "utf8"), args: readFileSync(join(root, "args-again"), "utf8").split("\0") }
    : null;
  return { first: out.split("\n", 1)[0] ?? "", out, status: record.status, costUsd: record.costUsd, outputTokens: usage.usage.output_tokens, asked, session: readFileSync(join(root, "sid-first"), "utf8").trim() };
}

const PASS = `Verdict: PASS ${SHA}\n\nAll good.`;
const FAIL = `Verdict: FAIL ${SHA}\n\nA button is gone.`;
const WOKEN = "The background command has ended; nothing changes.";

test("a review whose last message has no verdict is asked for it once, in its own session, and the answer is its report", () => {
  for (const role of ["design-check", "reviewer-claude"]) {
    const r = run(role, WOKEN, PASS);
    expect(r.first).toBe(`Verdict: PASS ${SHA}`);
    expect(r.out).toContain("All good.");
    expect(r.out).toContain(WOKEN); // what it said before is not lost
    expect(r.status).toBe("done");
    expect(r.costUsd).toBe(0.75); // a resumed session reports its cost as a whole
    expect(r.outputTokens).toBe(20); // but its tokens per run
    expect(r.asked?.args[(r.asked?.args.indexOf("--resume") ?? -1) + 1]).toBe(r.session);
    expect(r.asked?.args).toContain("--disallowedTools"); // still read-only
    expect(r.asked?.prompt).toContain("the verdict you hold now");
  }
});

test("the verdict it holds now counts, whatever it reported before", () => {
  const r = run("reviewer-claude", "The full test run has now finished: 3 tests are red. Do not merge this.", FAIL);
  expect(r.first).toBe(`Verdict: FAIL ${SHA}`);
  expect(r.out).toContain("3 tests are red");
});

test("no verdict the second time: the message stays as it was, and the gate finds no verdict in it", () => {
  const quoted = `The earlier review said this:\nVerdict: PASS ${SHA}\nI could not check it.`;
  for (const again of ["I ran out of time, so I give no verdict.", quoted, "", null]) {
    const r = run("reviewer-claude", WOKEN, again);
    expect(r.out.split("\n").slice(0, 2)).toEqual(["Status: DONE", WOKEN]);
    expect(r.out).toContain("none came");
    expect(r.status).toBe("done");
  }
});

test("a report with its verdict, another role and a failed run are not asked", () => {
  for (const r of [run("design-check", PASS), run("design-check", FAIL), run("builder", "Status: DONE"), run("reviewer-claude", "out of credit", "", true)]) {
    expect(r.asked).toBeNull();
  }
  expect(run("design-check", FAIL).out).toBe(FAIL);
});
