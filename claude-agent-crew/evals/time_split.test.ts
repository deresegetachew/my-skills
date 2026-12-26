import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const at = (s: number): string => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
const says = (s: number, id: string, part: object): string => JSON.stringify({ type: "assistant", timestamp: at(s), message: { id, content: [part] } });
const call = (s: number, id: string, command: string): string => says(s, `m-${id}`, { type: "tool_use", id, name: "Bash", input: { command } });
const answer = (s: number, id: string): string => JSON.stringify({ type: "user", timestamp: at(s), message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });

test("the minutes of a job by kind, the model's own time with the step it leads to, and the turns", () => {
  const dir = mkdtempSync(join(tmpdir(), "time-split-"));
  try {
    const file = join(dir, "job.jsonl");
    writeFileSync(file, [
      JSON.stringify({ type: "user", timestamp: at(0), message: { content: "the brief" } }),
      says(30, "m-a", { type: "thinking", thinking: "" }),
      call(60, "a", "pnpm install && pnpm build"), answer(180, "a"),
      call(180, "b", "docker run -d postgres"), answer(240, "b"),
      call(300, "c", "node shot.mjs 1280"), answer(360, "c"),
      call(360, "d", "sed -n 1,40p design/board.html"), answer(390, "d"),
      "{ half a line",
      says(450, "m-e", { type: "text", text: "Verdict: PASS" }),
    ].join("\n"));
    const run = Bun.spawnSync([process.execPath, join(import.meta.dir, "time_split.ts"), file], { stdout: "pipe", stderr: "pipe" });
    const out = run.stdout.toString();
    expect(out).toContain("Turns: 5. Minutes: 7.5\n");
    for (const line of ["3.0  install and build", "1.0  start the product", "2.0  measure", "0.5  read", "1.0  write"]) expect(out).toContain(`   ${line}\n`);
    expect(out).toContain("3.0  install and build: Bash pnpm install && pnpm build\n");
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("without a transcript it says how to run it", () => {
  const run = Bun.spawnSync([process.execPath, join(import.meta.dir, "time_split.ts")], { stdout: "pipe", stderr: "pipe" });
  expect(run.exitCode).toBe(1);
  expect((JSON.parse(run.stderr.toString()) as { fix: string }).fix).toContain("time_split.ts <transcript.jsonl>");
});
