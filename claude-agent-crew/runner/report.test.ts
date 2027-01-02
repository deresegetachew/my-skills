import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CREW_TS = resolve(import.meta.dir, "crew.ts");
const SHA = "a".repeat(40);
const roots: string[] = [];
setDefaultTimeout(60_000);
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Said {
  text: string;
  /** Said in an earlier run of the same session. */
  before?: boolean;
  /** Said by a subagent of the session. */
  subagent?: boolean;
}

/** Runs one job whose session said all of `said`, the last of them last, and gives what `result` prints first and in all. */
function resultOf(role: string, said: Said[]): { first: string; out: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "crew-report-")));
  roots.push(root);
  const repo = join(root, "repo");
  const home = join(root, "home");
  for (const dir of [repo, join(repo, ".claude"), join(root, "bin"), join(home, ".claude", "projects", "p")]) mkdirSync(dir, { recursive: true });
  const env: Record<string, string | undefined> = { ...process.env, HOME: home, PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`, CLAUDE_CONFIG_DIR: undefined };
  const claude = { worker: "claude", machine: "local" };
  writeFileSync(join(repo, ".claude", "crew.json"), JSON.stringify({ roles: { "reviewer-claude": claude, "design-check": claude, builder: claude } }));
  for (const args of [["init", "-q", "-b", "main"], ["add", "-A"], ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "x"]]) {
    if (Bun.spawnSync(["git", ...args], { cwd: repo, env }).exitCode !== 0) throw new Error(`git ${args.join(" ")}`);
  }
  const lines = said.map((s) =>
    JSON.stringify({ type: "assistant", isSidechain: s.subagent === true, timestamp: s.before ? "2020-01-01T00:00:00.000Z" : "NOW", message: { content: [{ type: "text", text: s.text }] } }));
  writeFileSync(join(root, "transcript"), `${lines.join("\n")}\n`);
  writeFileSync(join(root, "answer"), JSON.stringify({ type: "result", is_error: false, result: said.at(-1)?.text, session_id: "SID" }));
  writeFileSync(join(root, "bin", "claude"), `#!/usr/bin/env bash
cat > /dev/null
while [ $# -gt 0 ]; do [ "$1" = --session-id ] && sid=$2; shift; done
sleep 1.1
sed "s/NOW/$(date -u +%Y-%m-%dT%H:%M:%S.000Z)/" "${root}/transcript" > "$HOME/.claude/projects/p/$sid.jsonl"
sed "s/SID/$sid/" "${root}/answer"
`);
  chmodSync(join(root, "bin", "claude"), 0o755);
  writeFileSync(join(root, "brief.md"), "Look.\n");
  const crew = (args: string[]): string => {
    const p = Bun.spawnSync([process.execPath, CREW_TS, ...args], { cwd: repo, env, stdout: "pipe", stderr: "pipe" });
    if (p.exitCode !== 0) throw new Error(`crew ${args[0]}: ${p.stdout.toString()}${p.stderr.toString()}`);
    return p.stdout.toString();
  };
  const id = /^Job: (\S+)/m.exec(crew(["run", "--role", role, "--brief", join(root, "brief.md")]))?.[1] ?? "";
  const out = crew(["result", id]).trim();
  return { first: out.split("\n", 1)[0] ?? "", out };
}

const PASS = `Verdict: PASS ${SHA}\n\nAll good.`;
const FAIL = `Verdict: FAIL ${SHA}\n\nA button is gone.`;
const WOKEN = "The background command has ended; nothing changes.";

test("a word said after the report does not replace it: the report comes first, the later word below, and it says so", () => {
  for (const role of ["design-check", "reviewer-claude"]) {
    const r = resultOf(role, [{ text: "I look at the screens first." }, { text: PASS }, { text: WOKEN }]);
    expect(r.first).toBe(`Verdict: PASS ${SHA}`);
    expect(r.out).toContain("All good.");
    expect(r.out).toContain("Said after the report");
    expect(r.out.split(WOKEN)).toHaveLength(2); // once
  }
});

test("of two verdicts the newest counts, so a FAIL is not replaced by an older PASS", () => {
  expect(resultOf("design-check", [{ text: PASS }, { text: FAIL }, { text: WOKEN }]).first).toBe(`Verdict: FAIL ${SHA}`);
  expect(resultOf("design-check", [{ text: PASS }, { text: FAIL }]).out).toBe(FAIL);
});

test("a PASS is not put back when the later words take it back; a FAIL is", () => {
  const doubt = "Correction: the last test failed after all.";
  expect(resultOf("reviewer-claude", [{ text: PASS }, { text: "One thing was wrong." }, { text: WOKEN }]).out).toBe(`Status: DONE\n${WOKEN}`);
  expect(resultOf("reviewer-claude", [{ text: PASS }, { text: doubt }]).out).toBe(`Status: DONE\n${doubt}`);
  expect(resultOf("reviewer-claude", [{ text: FAIL }, { text: doubt }]).first).toBe(`Verdict: FAIL ${SHA}`);
});

test("only this run's own words count, and only for the roles a gate reads", () => {
  expect(resultOf("reviewer-claude", [{ text: PASS, before: true }, { text: WOKEN }]).out).toBe(`Status: DONE\n${WOKEN}`);
  expect(resultOf("reviewer-claude", [{ text: PASS, subagent: true }, { text: WOKEN }]).out).toBe(`Status: DONE\n${WOKEN}`);
  expect(resultOf("builder", [{ text: PASS }, { text: "Status: DONE" }]).out).toBe("Status: DONE");
});
