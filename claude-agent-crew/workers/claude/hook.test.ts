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
      "gh pr ready 5", "gh pr ready 5 --undo", "gh pr close 5", "gh pr reopen 5", "gh -R o/r pr close 5 --comment x", "gh pr edit 5 --remove-label stop", "gh issue edit 5 --remove-label=stop", "gh workflow run ci.yml", "gh workflow run ci.yml --ref feat/x",
    ];
    const allowed = [
      "git status", "git diff main...HEAD", "git log --grep commit", "bun test", "gh pr view 5", "gh pr diff 5", "gh pr comment 5 --body 'Verdict: PASS'", "gh pr review 5 --comment -b 'one finding'", "gh pr review 5 --request-changes -b '--approve is wrong here'",
      "gh api repos/o/r/pulls/5/files --paginate", "gh api -X GET search/issues -f q=x", "gh api graphql -f query='{ viewer { login } }'", "gh label list", "gh pr list --label ready", "echo x > /tmp/note",
      "git show HEAD", "git blame src/a.ts", "git grep -n merge", "git fetch origin pull/5/head", "git worktree list", "git stash list", "git log --oneline -5 && git status --short", "git diff --stat origin/main...HEAD | tail -1",
      "bun test src/a.test.ts --timeout 60000", "bun x tsc --noEmit", "pnpm install --frozen-lockfile", "pnpm --filter api test", "npx playwright test", "docker compose up -d", "curl -s http://localhost:3000/health",
      "gh pr checks 5", "gh pr list --state merged", "gh pr view 5 --json title,labels", "gh pr view 5 --comments", "gh issue view 5", "gh run list --branch feat/x", "gh run view 9 --log-failed", "gh workflow view ci.yml", "gh workflow list", "gh pr checkout 5 --detach",
      "gh api repos/o/r/pulls/$N/comments", "gh api \"$URL\"", "gh api graphql -f query='query($n:Int!){ x(n:$n) }' -F n=5", "rg -n 'gh pr ready' docs", "sed -n 1,20p a.ts", "for f in a b; do wc -l $f; done",
      "git worktree add --detach /tmp/w abc", "git worktree remove --force /tmp/w", "git checkout -q --detach abc", "git archive HEAD | tar x -C /tmp/x", "kill $(cat /tmp/x.pid)",
      "(cd apps && STUDIO_PORT=1 nohup pnpm exec vite preview > /tmp/l 2>&1 & echo $! > /tmp/p)", "python3 - <<'EOF'\nprint('git commit')\nEOF", "gh pr comment 5 --body-file /tmp/r.md", "gh pr review 5 -r -b '-a'", "gh api repos/o/r/pulls/5/merge",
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
