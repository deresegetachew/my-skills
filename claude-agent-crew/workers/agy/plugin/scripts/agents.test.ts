import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// agy gives an agent without a `tools:` list only a small hosted set (no terminal, no file edits),
// so every crew agent must name its tools, and the hook must find bun outside a login shell.
const PLUGIN = resolve(import.meta.dir, "..");
const WRITE_ROLES = ["builder", "test-writer", "journey-tester", "designer"];

function tools(name: string): string[] {
  const front = readFileSync(join(PLUGIN, "agents", `${name}.md`), "utf8").split("---")[1] ?? "";
  const lines = front.split("\n");
  const from = lines.indexOf("tools:");
  if (from < 0) return [];
  const rest = lines.slice(from + 1);
  const to = rest.findIndex((l) => /^\S/.test(l)); // the next key; a comment or an odd line inside the list still counts
  return (to < 0 ? rest : rest.slice(0, to)).map((l) => l.replace(/^\s*-?\s*/, "").trim()).filter(Boolean);
}

describe("crew agents", () => {
  test("every agent declares its tools", () => {
    for (const file of readdirSync(join(PLUGIN, "agents")).filter((f) => f.endsWith(".md"))) {
      expect({ agent: file, tools: tools(file.replace(/\.md$/, "")).length > 0 }).toEqual({ agent: file, tools: true });
    }
  });

  test("roles that change code can run commands and edit files", () => {
    for (const role of WRITE_ROLES) {
      expect(tools(role)).toEqual(expect.arrayContaining(["read_file", "edit_file", "write_file", "run_command"]));
    }
  });

  test("review roles run commands and cannot edit files; the guard keeps them from writing", () => {
    for (const role of ["reviewer", "security-reviewer", "architecture-reviewer", "design-check", "auditor"]) {
      const t = tools(role);
      expect(t).toEqual(expect.arrayContaining(["read_file", "run_command"]));
      expect(t).not.toContain("edit_file");
      expect(t).not.toContain("write_file");
    }
    expect(tools("researcher")).not.toContain("run_command");
  });

  test("no agent names a tool that agy does not have", () => {
    const known = ["read_file", "edit_file", "write_file", "run_command", "search_web"];
    for (const file of readdirSync(join(PLUGIN, "agents")).filter((f) => f.endsWith(".md"))) {
      const odd = tools(file.replace(/\.md$/, "")).filter((t) => !known.includes(t));
      expect({ agent: file, odd }).toEqual({ agent: file, odd: [] });
    }
  });

  test("what the merge gate reads from a review stands in its agent's form", () => {
    // As roles/*.md say it: the two the merge gate reads start with the verdict, the two others with their status.
    for (const role of ["security-reviewer", "architecture-reviewer"]) {
      expect(readFileSync(join(PLUGIN, "agents", `${role}.md`), "utf8")).toMatch(/strictly as:\n\nStatus: <[^\n]*>\nConflicts with the brief: [^\n]*\nVerdict: </);
    }
    for (const role of ["reviewer", "security-reviewer", "architecture-reviewer", "design-check"]) {
      expect(readFileSync(join(PLUGIN, "agents", `${role}.md`), "utf8")).toContain("Verdict: <PASS | FAIL> <the full commit sha the brief names>");
    }
  });

  test("the guard sees every command, and every tool that types into one", () => {
    const hooks = JSON.parse(readFileSync(join(PLUGIN, "hooks.json"), "utf8"));
    const matchers = Object.values(hooks).flatMap((h) => (h as { PreToolUse?: { matcher: string }[] }).PreToolUse ?? []).map((m) => m.matcher);
    for (const tool of ["run_command", "manage_task", "send_command_input"]) {
      expect(matchers.some((m) => new RegExp(`^(?:${m})$`).test(tool))).toBe(true);
    }
  });

  test("the guard hook puts bun's default folder on PATH", () => {
    const hooks = readFileSync(join(PLUGIN, "hooks.json"), "utf8");
    expect(hooks).toContain('PATH=\\"$HOME/.bun/bin:$PATH\\" bun ./scripts/guard.ts');
  });
});
