import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";

const HOOK = resolve(import.meta.dir, "hook.ts");

function runHook(stdin: string, extra: Record<string, string> = {}): { exitCode: number; stdout: string } {
  const r = Bun.spawnSync([process.execPath, HOOK], { env: { ...process.env, CREW_READ_ONLY: "", ...extra }, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
  return { exitCode: r.exitCode ?? 1, stdout: r.stdout.toString().trim() };
}

function bash(command: string): string {
  return JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });
}

function decision(stdout: string): string | undefined {
  if (stdout === "{}") return undefined; // it printed nothing: allowed
  const out = JSON.parse(stdout) as {
    hookSpecificOutput?: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string };
  };
  expect(out.hookSpecificOutput?.hookEventName).toBe("PreToolUse");
  expect(out.hookSpecificOutput?.permissionDecisionReason.length ?? 0).toBeGreaterThan(0);
  return out.hookSpecificOutput?.permissionDecision;
}

describe("claude worker guard hook", () => {
  test("refuses what the agy guard refuses, in Claude's hook format", () => {
    for (const cmd of ["git push origin HEAD:main", "sudo id", "git push --force origin feat/x", "gh pr merge 5"]) {
      const r = runHook(bash(cmd));
      expect(r.exitCode).toBe(0);
      expect(decision(r.stdout)).toBe("deny");
    }
  });

  test("prints nothing for an allowed command, so Claude's own rules still decide", () => {
    for (const cmd of ["git status", "bun test", "git push origin feat/x"]) {
      const r = runHook(bash(cmd));
      expect(r.exitCode).toBe(0);
      expect(r.stdout).toBe("");
    }
  });

  test("a role that only reviews may read, run and comment, but not commit, push, approve, label or write through gh api", () => {
    const readOnly = { CREW_READ_ONLY: "1" };
    const refused = [
      "git push origin HEAD:feat/x", "git push", "git commit -am x", "git -C /tmp/w commit -m x", "cd x && git commit --amend",
      "gh pr review 5 --approve", "gh pr review 5 -a -b fine", "gh pr review -ab fine 5", "gh pr edit 5 --add-label review-waived", "gh pr edit 5 --add-label=design-waived", "gh issue edit 5 --add-label x",
      "gh pr create --label x --fill", "gh pr create -l x", "gh api repos/o/r/issues/5/labels -f 'labels[]=review-waived'", "gh api -X POST repos/o/r/pulls/5/reviews -f event=APPROVE", "gh api repos/o/r/pulls/5/reviews --input r.json",
      "gh api -X DELETE repos/o/r/issues/5/labels/x", "gh api graphql -f query='mutation { addLabelsToLabelable(input:{}) { clientMutationId } }'", "bash -c 'git commit -m x'",
    ];
    const allowed = [
      "git status", "git diff main...HEAD", "git log --grep commit", "bun test", "gh pr view 5", "gh pr diff 5", "gh pr comment 5 --body 'Verdict: PASS'", "gh pr review 5 --comment -b 'one finding'", "gh pr review 5 --request-changes -b '--approve is wrong here'",
      "gh api repos/o/r/pulls/5/files --paginate", "gh api -X GET search/issues -f q=x", "gh api graphql -f query='{ viewer { login } }'", "gh label list", "gh pr list --label ready", "echo x > /tmp/note",
    ];
    for (const cmd of refused) {
      expect({ cmd, out: decision(runHook(bash(cmd), readOnly).stdout || "{}") }).toEqual({ cmd, out: "deny" });
      if (!cmd.includes("gh api graphql")) expect({ cmd, out: runHook(bash(cmd)).stdout }).toEqual({ cmd, out: "" }); // a builder may
    }
    for (const cmd of allowed) expect({ cmd, out: runHook(bash(cmd), readOnly).stdout }).toEqual({ cmd, out: "" });
  });

  test("ignores other tools", () => {
    const r = runHook(JSON.stringify({ tool_name: "Read", tool_input: { file_path: "/etc/hosts" } }));
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe("");
  });

  test("refuses a call it cannot read", () => {
    for (const raw of ["", "not json", "[]", JSON.stringify({ tool_name: "Bash" }), JSON.stringify({ tool_name: "Bash", tool_input: { command: 5 } })]) {
      const r = runHook(raw);
      expect(r.exitCode).toBe(0);
      expect(decision(r.stdout)).toBe("deny");
    }
  });
});
