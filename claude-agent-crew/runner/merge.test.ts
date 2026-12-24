import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type FakeGh, makeFakeGh } from "./gh_fake.ts";

const HEAD = "1111111111111111111111111111111111111111";
const OTHER = "2222222222222222222222222222222222222222";

const fakes: FakeGh[] = [];
afterEach(() => {
  while (fakes.length > 0) fakes.pop()?.remove();
});

function fake(): FakeGh {
  const gh = makeFakeGh();
  fakes.push(gh);
  // Every merge needs a passed code review of its head: these tests are about the checks, so both heads have one.
  Bun.spawnSync(["git", "init", "-q", gh.dir]);
  mkdirSync(join(gh.dir, ".crew", "jobs"), { recursive: true });
  for (const head of [HEAD, OTHER]) {
    const id = `reviewer-${head.slice(0, 8)}`;
    const job = { id, role: "reviewer", remotePath: null, head, headProblem: null, start: "2026-12-20T09:00:00Z", status: "done", resultText: `Verdict: PASS ${head}` };
    writeFileSync(join(gh.dir, ".crew", "jobs", `${id}.json`), JSON.stringify(job));
  }
  return gh;
}

interface CheckOpts {
  workflow?: string;
  startedAt?: string;
  completedAt?: string;
}

function check(name: string, status: string, conclusion = "", opts: CheckOpts = {}): Record<string, string> {
  return {
    __typename: "CheckRun",
    name,
    workflowName: opts.workflow ?? "check",
    status,
    conclusion,
    startedAt: opts.startedAt ?? "2026-12-20T10:00:00Z",
    completedAt: opts.completedAt ?? (status === "COMPLETED" ? "2026-12-20T10:05:00Z" : ""),
    detailsUrl: `https://example.test/${name}`,
  };
}

const passed = (name: string, opts: CheckOpts = {}): Record<string, string> => check(name, "COMPLETED", "SUCCESS", opts);
const failed = (name: string, opts: CheckOpts = {}): Record<string, string> => check(name, "COMPLETED", "FAILURE", opts);
const pending = (name: string): Record<string, string> => check(name, "IN_PROGRESS");

function view(checks: Record<string, string>[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { number: 12, state: "OPEN", isDraft: false, headRefOid: HEAD, statusCheckRollup: checks, ...extra };
}

function errorOf(stderr: string): { code: string; message: string; fix: string } {
  const line = stderr.trim().split("\n").pop() ?? "{}";
  return JSON.parse(line) as { code: string; message: string; fix: string };
}

const merges = (gh: FakeGh): string[] => gh.calls().filter((c) => c.startsWith("pr merge"));
const reruns = (gh: FakeGh): string[] => gh.calls().filter((c) => c.startsWith("run rerun"));

describe("crew merge-when-green", () => {
  test("merges once every required check passed, pinned to the head it checked, and never with --admin", () => {
    const gh = fake();
    gh.reply("pr view", view([passed("build"), passed("lint")]));
    gh.reply("pr merge", "");

    const res = gh.run(["merge-when-green", "12", "--require", "build", "--require", "lint"]);

    expect(res.exitCode).toBe(0);
    expect(res.stdout.trim()).toBe(`Merged #12 (squash) at ${HEAD}`);
    expect(merges(gh)).toEqual([`pr merge 12 --squash --match-head-commit ${HEAD}`]);
    expect(gh.calls().join("\n")).not.toContain("--admin");
  });

  test("waits while a check is pending, then merges", () => {
    const gh = fake();
    gh.reply("pr view", view([pending("build")]), { nth: 1 });
    gh.reply("pr view", view([pending("build")]), { nth: 2 });
    gh.reply("pr view", view([passed("build")]));
    gh.reply("pr merge", "");

    const res = gh.run(["merge-when-green", "12", "--require", "build", "--rebase", "--repo", "acme/shop"]);

    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain(`Merged #12 (rebase) at ${HEAD}`);
    expect(merges(gh)).toEqual([`pr merge 12 --rebase --match-head-commit ${HEAD} --repo acme/shop`]);
    expect(gh.calls().filter((c) => c.startsWith("pr view")).length).toBeGreaterThanOrEqual(3);
    expect(gh.calls().every((c) => c.includes("--repo acme/shop"))).toBe(true);
  });

  test("a failed, empty or invalid gh answer is retried, never read as nothing pending", () => {
    const gh = fake();
    gh.reply("pr view", "", { nth: 1, exit: 1, stderr: "error connecting to api.github.com" });
    gh.reply("pr view", "", { nth: 2 });
    gh.reply("pr view", "<html>bad gateway</html>", { nth: 3 });
    gh.reply("pr view", view([pending("build")]), { nth: 4 });
    gh.reply("pr view", {}, { nth: 5 });
    gh.reply("pr view", view([passed("build")]));
    gh.reply("pr merge", "");

    const res = gh.run(["merge-when-green", "12", "--require", "build"]);

    expect(res.exitCode).toBe(0);
    expect(merges(gh).length).toBe(1);
    // The merge came only after the first usable all-green answer (call 6), not after any broken one.
    const calls = gh.calls();
    expect(calls.indexOf(merges(gh)[0] ?? "")).toBe(6);
  });

  test("gh failing again and again ends with exit 3 and says what failed; nothing is merged", () => {
    const gh = fake();
    gh.reply("pr view", view([pending("build")]), { nth: 1 });
    gh.reply("pr view", "", { exit: 1, stderr: "error connecting to api.github.com" });

    const res = gh.run(["merge-when-green", "12", "--require", "build"]);

    expect(res.exitCode).toBe(3);
    const err = errorOf(res.stderr);
    expect(err.code).toBe("GH_FAILED");
    expect(err.message).toContain("gh pr view 12");
    expect(err.message).toContain("error connecting to api.github.com");
    expect(err.fix).toContain("gh auth status");
    expect(merges(gh)).toEqual([]);
  });

  test("an empty answer every time ends with exit 3, not a merge", () => {
    const gh = fake();
    gh.reply("pr view", "");

    const res = gh.run(["merge-when-green", "12", "--require", "build"]);

    expect(res.exitCode).toBe(3);
    expect(errorOf(res.stderr).message).toContain("empty answer");
    expect(merges(gh)).toEqual([]);
  });

  test("a required check missing from the list blocks the merge and is named", () => {
    const gh = fake();
    // A newer, smaller run replaced the check list: only lint is left, and it passed.
    gh.reply("pr view", view([passed("lint")]));

    const res = gh.run(["merge-when-green", "12", "--require", "build", "--require", "lint"]);

    expect(res.exitCode).toBe(3);
    const err = errorOf(res.stderr);
    expect(err.code).toBe("REQUIRED_CHECK_MISSING");
    expect(err.message).toContain('"build"');
    expect(err.message).not.toContain('"lint"');
    expect(merges(gh)).toEqual([]);
  });

  test("an empty check list is not green", () => {
    const gh = fake();
    gh.reply("pr view", view([]));

    const res = gh.run(["merge-when-green", "12", "--require", "build"]);

    expect(res.exitCode).toBe(3);
    expect(errorOf(res.stderr).code).toBe("REQUIRED_CHECK_MISSING");
    expect(merges(gh)).toEqual([]);
  });

  test("a required check that has not shown up yet is waited for during the grace period", () => {
    const gh = fake();
    gh.reply("pr view", view([]), { nth: 1 });
    gh.reply("pr view", view([]), { nth: 2 });
    gh.reply("pr view", view([passed("build")]));
    gh.reply("pr merge", "");

    const res = gh.run(["merge-when-green", "12", "--require", "build"], { CREW_MISSING_GRACE_MS: "60000" });

    expect(res.exitCode).toBe(0);
    expect(merges(gh).length).toBe(1);
  });

  test("a required check that was skipped did not pass: no merge", () => {
    const gh = fake();
    gh.reply("pr view", view([check("build", "COMPLETED", "SKIPPED"), passed("lint")]));

    const res = gh.run(["merge-when-green", "12", "--require", "build"]);

    expect(res.exitCode).toBe(3);
    const err = errorOf(res.stderr);
    expect(err.code).toBe("REQUIRED_CHECK_NOT_PASSED");
    expect(err.message).toContain("build");
    expect(merges(gh)).toEqual([]);
  });

  test("any failed check blocks the merge, required or not; without --rerun-once nothing is rerun", () => {
    const gh = fake();
    gh.reply("pr view", view([passed("build"), failed("e2e")]));

    const res = gh.run(["merge-when-green", "12", "--require", "build"]);

    expect(res.exitCode).toBe(3);
    const err = errorOf(res.stderr);
    expect(err.code).toBe("CHECKS_FAILED");
    expect(err.message).toContain("e2e");
    expect(err.fix).toContain("ci 12");
    expect(reruns(gh)).toEqual([]);
    expect(merges(gh)).toEqual([]);
  });

  test("only the latest run of a check counts: an older failure of the same check does not block", () => {
    const gh = fake();
    gh.reply(
      "pr view",
      view([
        failed("build", { startedAt: "2026-12-20T09:00:00Z" }),
        passed("build", { startedAt: "2026-12-20T10:00:00Z" }),
      ]),
    );
    gh.reply("pr merge", "");

    const res = gh.run(["merge-when-green", "12", "--require", "build"]);

    expect(res.exitCode).toBe(0);
    expect(merges(gh).length).toBe(1);
  });

  test("--rerun-once reruns the failed jobs of the failed runs for the head once, waits, then merges", () => {
    const gh = fake();
    const firstFailure = failed("build", { completedAt: "2026-12-20T10:05:00Z" });
    gh.reply("pr view", view([firstFailure, passed("lint")]), { nth: 1 });
    // Right after the rerun GitHub still shows the old failure: that is not a second failure.
    gh.reply("pr view", view([firstFailure, passed("lint")]), { nth: 2 });
    gh.reply("pr view", view([pending("build"), passed("lint")]), { nth: 3 });
    gh.reply("pr view", view([passed("build"), passed("lint")]));
    gh.reply("run list", [
      { databaseId: 501, status: "completed", conclusion: "failure", workflowName: "check" },
      { databaseId: 502, status: "completed", conclusion: "success", workflowName: "deploy" },
    ]);
    gh.reply("run rerun", "");
    gh.reply("pr merge", "");

    const res = gh.run(["merge-when-green", "12", "--require", "build", "--rerun-once"]);

    expect(res.exitCode).toBe(0);
    expect(reruns(gh)).toEqual(["run rerun 501 --failed"]);
    expect(gh.calls().find((c) => c.startsWith("run list"))).toContain(`--commit ${HEAD}`);
    expect(res.stdout).toContain("501");
    expect(res.stdout.trim().split("\n").pop()).toBe(`Merged #12 (squash) at ${HEAD}`);
  });

  test("--rerun-once never reruns twice: a second failure ends with exit 3 and lists the failed checks", () => {
    const gh = fake();
    gh.reply("pr view", view([failed("build", { completedAt: "2026-12-20T10:05:00Z" })]), { nth: 1 });
    gh.reply("pr view", view([pending("build")]), { nth: 2 });
    gh.reply("pr view", view([failed("build", { completedAt: "2026-12-20T10:20:00Z" })]));
    gh.reply("run list", [{ databaseId: 501, status: "completed", conclusion: "failure", workflowName: "check" }]);
    gh.reply("run rerun", "");

    const res = gh.run(["merge-when-green", "12", "--require", "build", "--rerun-once"]);

    expect(res.exitCode).toBe(3);
    const err = errorOf(res.stderr);
    expect(err.code).toBe("CHECKS_FAILED");
    expect(err.message).toContain("build");
    expect(err.message).toContain("after one rerun");
    expect(reruns(gh)).toEqual(["run rerun 501 --failed"]);
    expect(merges(gh)).toEqual([]);
  });

  test("--rerun-once with no failed run to rerun stops with the failed checks", () => {
    const gh = fake();
    gh.reply("pr view", view([failed("build")]));
    gh.reply("run list", []);

    const res = gh.run(["merge-when-green", "12", "--require", "build", "--rerun-once"]);

    expect(res.exitCode).toBe(3);
    expect(errorOf(res.stderr).code).toBe("CHECKS_FAILED");
    expect(reruns(gh)).toEqual([]);
    expect(merges(gh)).toEqual([]);
  });

  test("--match-head: a different head at the start means no merge, and it says the head moved", () => {
    const gh = fake();
    gh.reply("pr view", view([passed("build")]));

    const res = gh.run(["merge-when-green", "12", "--require", "build", "--match-head", OTHER]);

    expect(res.exitCode).toBe(3);
    const err = errorOf(res.stderr);
    expect(err.code).toBe("HEAD_MOVED");
    expect(err.message).toContain("head moved");
    expect(err.message).toContain(HEAD);
    expect(merges(gh)).toEqual([]);
  });

  test("--match-head accepts a short sha of the current head", () => {
    const gh = fake();
    gh.reply("pr view", view([passed("build")]));
    gh.reply("pr merge", "");

    const res = gh.run(["merge-when-green", "12", "--require", "build", "--match-head", HEAD.slice(0, 8)]);

    expect(res.exitCode).toBe(0);
    expect(merges(gh)).toEqual([`pr merge 12 --squash --match-head-commit ${HEAD}`]);
  });

  test("without --match-head the head seen at the start is the one that must still be there", () => {
    const gh = fake();
    gh.reply("pr view", view([pending("build")]), { nth: 1 });
    gh.reply("pr view", view([pending("build")]), { nth: 2 });
    gh.reply("pr view", view([passed("build")], { headRefOid: OTHER }));

    const res = gh.run(["merge-when-green", "12", "--require", "build"]);

    expect(res.exitCode).toBe(3);
    const err = errorOf(res.stderr);
    expect(err.code).toBe("HEAD_MOVED");
    expect(err.message).toContain(OTHER);
    expect(merges(gh)).toEqual([]);
  });

  test("a head that moves between the last look and the merge is refused by gh, and reported", () => {
    const gh = fake();
    gh.reply("pr view", view([passed("build")]));
    gh.reply("pr merge", "", { exit: 1, stderr: "Head branch was modified. Review and try the merge again." });

    const res = gh.run(["merge-when-green", "12", "--require", "build"]);

    expect(res.exitCode).toBe(3);
    const err = errorOf(res.stderr);
    expect(err.code).toBe("MERGE_FAILED");
    expect(err.message).toContain("Head branch was modified");
    expect(res.stdout).not.toContain("Merged");
    expect(merges(gh).length).toBe(1);
  });

  test("timeout ends with exit 5 and prints what was still pending", () => {
    const gh = fake();
    gh.reply("pr view", view([pending("build"), passed("lint"), pending("e2e")]));

    const res = gh.run(["merge-when-green", "12", "--require", "build", "--timeout", "150ms"]);

    expect(res.exitCode).toBe(5);
    expect(res.stdout).toContain("Still pending: check / build, check / e2e");
    expect(errorOf(res.stderr).code).toBe("CHECKS_TIMEOUT");
    expect(merges(gh)).toEqual([]);
  });

  test("a draft, closed or already merged pull request is not merged", () => {
    const draft = fake();
    draft.reply("pr view", view([passed("build")], { isDraft: true }));
    const d = draft.run(["merge-when-green", "12", "--require", "build"]);
    expect(d.exitCode).toBe(3);
    expect(errorOf(d.stderr).code).toBe("PR_IS_DRAFT");
    expect(merges(draft)).toEqual([]);

    const closed = fake();
    closed.reply("pr view", view([passed("build")], { state: "CLOSED" }));
    const c = closed.run(["merge-when-green", "12", "--require", "build"]);
    expect(c.exitCode).toBe(3);
    expect(errorOf(c.stderr).code).toBe("PR_NOT_OPEN");
    expect(merges(closed)).toEqual([]);
  });

  // ---- A pending or failed run of a check is never hidden by another run of the same check ----

  const queuedAt = (startedAt: unknown): Record<string, unknown> => ({ ...check("build", "QUEUED"), startedAt });

  for (const [label, startedAt] of [
    ["a zero", "0001-01-01T00:00:00Z"],
    ["no", null],
    ["an empty", ""],
  ] as const) {
    test(`a queued run of a required check with ${label} start time is not hidden by an older pass: no merge`, () => {
      const gh = fake();
      gh.reply("pr view", view([], { statusCheckRollup: [passed("build"), queuedAt(startedAt)] }));
      gh.reply("pr merge", "");

      const res = gh.run(["merge-when-green", "12", "--require", "build", "--timeout", "200ms"]);

      expect(res.exitCode).toBe(5);
      expect(res.stdout).toContain("Still pending: check / build");
      expect(merges(gh)).toEqual([]);
    });
  }

  test("a queued run listed before a pass with the same start time still counts: no merge", () => {
    const gh = fake();
    gh.reply("pr view", view([check("build", "QUEUED"), passed("build")]));
    gh.reply("pr merge", "");

    const res = gh.run(["merge-when-green", "12", "--require", "build", "--timeout", "200ms"]);

    expect(res.exitCode).toBe(5);
    expect(merges(gh)).toEqual([]);
  });

  test("a pending run is not hidden by a pass that started later: no merge", () => {
    const gh = fake();
    gh.reply("pr view", view([pending("build"), passed("build", { startedAt: "2026-12-20T11:00:00Z" })]));
    gh.reply("pr merge", "");

    const res = gh.run(["merge-when-green", "12", "--require", "build", "--timeout", "200ms"]);

    expect(res.exitCode).toBe(5);
    expect(merges(gh)).toEqual([]);
  });

  test("a failure and a pass of the same check with the same start time count as the failure: no merge", () => {
    for (const order of [
      [failed("build"), passed("build")],
      [passed("build"), failed("build")],
    ]) {
      const gh = fake();
      gh.reply("pr view", view(order));
      gh.reply("pr merge", "");

      const res = gh.run(["merge-when-green", "12", "--require", "build"]);

      expect(res.exitCode).toBe(3);
      expect(errorOf(res.stderr).code).toBe("CHECKS_FAILED");
      expect(merges(gh)).toEqual([]);
    }
  });

  test("a failure is not hidden by a pass of the same check that has no start time: no merge", () => {
    const gh = fake();
    gh.reply("pr view", view([], { statusCheckRollup: [failed("build"), { ...passed("build"), startedAt: null }] }));
    gh.reply("pr merge", "");

    const res = gh.run(["merge-when-green", "12", "--require", "build"]);

    expect(res.exitCode).toBe(3);
    expect(errorOf(res.stderr).code).toBe("CHECKS_FAILED");
    expect(merges(gh)).toEqual([]);
  });

  // ---- One rerun per commit ----

  test("--rerun-once is once per commit: a second invocation on the same head does not rerun again", () => {
    const gh = fake();
    gh.reply("pr view", view([failed("build", { completedAt: "2026-12-20T10:05:00Z" })]), { nth: 1 });
    gh.reply("pr view", view([failed("build", { completedAt: "2026-12-20T10:20:00Z" })]));
    gh.reply("run list", [{ databaseId: 501, status: "completed", conclusion: "failure", workflowName: "check", attempt: 1 }], { nth: 1 });
    gh.reply("run list", [{ databaseId: 501, status: "completed", conclusion: "failure", workflowName: "check", attempt: 2 }]);
    gh.reply("run rerun", "");
    const args = ["merge-when-green", "12", "--require", "build", "--rerun-once"];

    const first = gh.run(args);
    expect(first.exitCode).toBe(3);
    expect(reruns(gh)).toEqual(["run rerun 501 --failed"]);

    const second = gh.run(args);
    expect(second.exitCode).toBe(3);
    const err = errorOf(second.stderr);
    expect(err.code).toBe("CHECKS_FAILED");
    expect(err.message).toContain("after one rerun");
    expect(err.message).toContain("attempt 2");
    expect(reruns(gh)).toEqual(["run rerun 501 --failed"]);
    expect(merges(gh)).toEqual([]);

    const dry = gh.run([...args, "--dry-run"]);
    expect(dry.exitCode).toBe(3);
    expect(dry.stdout).toContain("would not merge");
    expect(dry.stdout).not.toContain("would rerun");
    expect(reruns(gh).length).toBe(1);
  });

  test("--rerun-once: one failed run already at attempt 2 stops everything, the other failed run is not rerun", () => {
    const gh = fake();
    gh.reply("pr view", view([failed("build"), failed("e2e", { workflow: "e2e" })]));
    gh.reply("run list", [
      { databaseId: 501, status: "completed", conclusion: "failure", workflowName: "check", attempt: 2 },
      { databaseId: 502, status: "completed", conclusion: "failure", workflowName: "e2e", attempt: 1 },
    ]);
    gh.reply("run rerun", "");

    const res = gh.run(["merge-when-green", "12", "--require", "build", "--rerun-once"]);

    expect(res.exitCode).toBe(3);
    expect(errorOf(res.stderr).code).toBe("CHECKS_FAILED");
    expect(reruns(gh)).toEqual([]);
    expect(merges(gh)).toEqual([]);
  });

  test("--rerun-once lists only the runs of the pull request's branch at that head, and asks for the attempt", () => {
    const gh = fake();
    gh.reply("pr view", view([failed("build")], { headRefName: "feat/cart" }), { nth: 1 });
    gh.reply("pr view", view([passed("build")], { headRefName: "feat/cart" }));
    gh.reply("run list", [{ databaseId: 501, status: "completed", conclusion: "failure", workflowName: "check", attempt: 1 }]);
    gh.reply("run rerun", "");
    gh.reply("pr merge", "");

    const res = gh.run(["merge-when-green", "12", "--require", "build", "--rerun-once"]);

    expect(res.exitCode).toBe(0);
    const list = gh.calls().find((c) => c.startsWith("run list")) ?? "";
    expect(list).toContain(`--commit ${HEAD}`);
    expect(list).toContain("--branch feat/cart");
    expect(list).toMatch(/--json \S*\battempt\b/);
    expect(gh.calls().find((c) => c.startsWith("pr view"))).toMatch(/--json \S*\bheadRefName\b/);
  });

  test("after a rerun, one job passing while another still shows its old failure is still running, not a second failure", () => {
    const gh = fake();
    const oldBuild = failed("build", { completedAt: "2026-12-20T10:05:00Z" });
    const oldE2e = failed("e2e", { completedAt: "2026-12-20T10:06:00Z" });
    const newBuild = passed("build", { startedAt: "2026-12-20T10:10:00Z", completedAt: "2026-12-20T10:12:00Z" });
    gh.reply("pr view", view([oldBuild, oldE2e]), { nth: 1 });
    // The rerun of build has passed; GitHub still shows the first failure of e2e.
    gh.reply("pr view", view([newBuild, oldE2e]), { nth: 2 });
    gh.reply("pr view", view([newBuild, pending("e2e")]), { nth: 3 });
    gh.reply("pr view", view([newBuild, passed("e2e", { startedAt: "2026-12-20T10:10:00Z" })]));
    gh.reply("run list", [{ databaseId: 501, status: "completed", conclusion: "failure", workflowName: "check", attempt: 1 }]);
    gh.reply("run rerun", "");
    gh.reply("pr merge", "");

    const res = gh.run(["merge-when-green", "12", "--require", "build", "--require", "e2e", "--rerun-once"]);

    expect(res.exitCode).toBe(0);
    expect(reruns(gh)).toEqual(["run rerun 501 --failed"]);
    expect(merges(gh).length).toBe(1);
  });

  test("after a rerun, a failure that is new (another check, or the same check failing again) is the second failure", () => {
    const gh = fake();
    const oldBuild = failed("build", { completedAt: "2026-12-20T10:05:00Z" });
    gh.reply("pr view", view([oldBuild, passed("e2e")]), { nth: 1 });
    gh.reply("pr view", view([oldBuild, failed("e2e", { completedAt: "2026-12-20T10:20:00Z" })]));
    gh.reply("run list", [{ databaseId: 501, status: "completed", conclusion: "failure", workflowName: "check", attempt: 1 }]);
    gh.reply("run rerun", "");

    const res = gh.run(["merge-when-green", "12", "--require", "build", "--rerun-once", "--timeout", "2s"]);

    expect(res.exitCode).toBe(3);
    expect(errorOf(res.stderr).code).toBe("CHECKS_FAILED");
    expect(reruns(gh).length).toBe(1);
    expect(merges(gh)).toEqual([]);
  });

  // ---- What a rerun cannot fix, and entries of one check that disagree ----

  const run = (id: number, workflowName: string, conclusion: string, attempt: number, event = "pull_request"): Record<string, unknown> => ({
    databaseId: id,
    status: "completed",
    conclusion,
    workflowName,
    attempt,
    event,
  });
  const RERUN = ["merge-when-green", "12", "--require", "build", "--rerun-once", "--timeout", "400ms"];

  test("--rerun-once: a failed check that no failed run would rerun stops at once with CHECKS_FAILED, nothing is rerun", () => {
    const gh = fake();
    const ext = { __typename: "StatusContext", context: "ext", state: "FAILURE", startedAt: "2026-12-20T10:00:00Z", targetUrl: "https://example.test/ext" };
    gh.reply("pr view", view([], { statusCheckRollup: [failed("build"), ext] }), { nth: 1 });
    gh.reply("pr view", view([], { statusCheckRollup: [passed("build", { startedAt: "2026-12-20T10:10:00Z" }), ext] }));
    gh.reply("run list", [run(501, "check", "failure", 1)]);
    gh.reply("run rerun", "");

    const res = gh.run(RERUN);

    expect(res.exitCode).toBe(3);
    const err = errorOf(res.stderr);
    expect(err.code).toBe("CHECKS_FAILED");
    expect(err.message).toContain("ext (FAILURE)");
    expect(err.message).not.toContain("check / build");
    expect(reruns(gh)).toEqual([]);
    expect(merges(gh)).toEqual([]);

    const dry = fake();
    dry.reply("pr view", view([], { statusCheckRollup: [failed("build"), ext] }));
    dry.reply("run list", [run(501, "check", "failure", 1)]);
    const d = dry.run([...RERUN, "--dry-run"]);
    expect(d.exitCode).toBe(3);
    expect(d.stdout).toContain("would not merge");
    expect(d.stdout).toContain("ext (FAILURE)");
  });

  test("after a rerun, a failed check that drops out of the list is waited for: no merge until it is back and passed", () => {
    const newBuild = passed("build", { startedAt: "2026-12-20T10:10:00Z" });
    const gone = fake();
    gone.reply("pr view", view([failed("build"), failed("e2e")]), { nth: 1 });
    gone.reply("pr view", view([newBuild]));
    gone.reply("run list", [run(501, "check", "failure", 1)]);
    gone.reply("run rerun", "");
    gone.reply("pr merge", "");

    const res = gone.run(RERUN);

    expect(res.exitCode).toBe(5);
    expect(errorOf(res.stderr).code).toBe("CHECKS_TIMEOUT");
    expect(errorOf(res.stderr).message).toContain("check / e2e");
    expect(reruns(gone).length).toBe(1);
    expect(merges(gone)).toEqual([]);

    const back = fake();
    back.reply("pr view", view([failed("build"), failed("e2e")]), { nth: 1 });
    back.reply("pr view", view([newBuild]), { nth: 2 });
    back.reply("pr view", view([newBuild, passed("e2e", { startedAt: "2026-12-20T10:10:00Z" })]));
    back.reply("run list", [run(501, "check", "failure", 1)]);
    back.reply("run rerun", "");
    back.reply("pr merge", "");

    expect(back.run([...RERUN, "--timeout", "20s"]).exitCode).toBe(0);
    const calls = back.calls();
    expect(calls.slice(0, calls.indexOf(merges(back)[0] ?? "")).filter((c) => c.startsWith("pr view")).length).toBe(3);
  });

  for (const conclusion of ["SKIPPED", "NEUTRAL"]) {
    test(`a later ${conclusion} entry of a check does not hide its earlier failure: no merge`, () => {
      const gh = fake();
      const later = check("e2e", "COMPLETED", conclusion, { startedAt: "2026-12-20T11:00:00Z" });
      gh.reply("pr view", view([passed("build"), failed("e2e"), later]));
      gh.reply("pr merge", "");

      const res = gh.run(["merge-when-green", "12", "--require", "build"]);

      expect(res.exitCode).toBe(3);
      expect(errorOf(res.stderr).code).toBe("CHECKS_FAILED");
      expect(merges(gh)).toEqual([]);
    });
  }

  test("entries of one check give the same result in any listing order: a pass with no time never covers a failure", () => {
    const a = passed("build", { startedAt: "2026-12-20T11:00:00Z" });
    const b = failed("build", { startedAt: "2026-12-20T09:00:00Z" });
    const c = { ...passed("build"), startedAt: null };
    for (const order of [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]]) {
      const gh = fake();
      gh.reply("pr view", view([], { statusCheckRollup: order }));
      gh.reply("pr merge", "");

      const res = gh.run(["merge-when-green", "12", "--require", "build"]);

      expect(res.exitCode).toBe(3);
      expect(errorOf(res.stderr).code).toBe("CHECKS_FAILED");
      expect(merges(gh)).toEqual([]);
    }
  });

  test("--rerun-once is used up by every run of the head past attempt 1, failed or not; the list asks for the event", () => {
    const gh = fake();
    gh.reply("pr view", view([failed("build")]));
    gh.reply("run list", [run(501, "check", "failure", 1), run(502, "deploy", "success", 2)]);
    gh.reply("run rerun", "");

    const res = gh.run(RERUN);

    expect(res.exitCode).toBe(3);
    const err = errorOf(res.stderr);
    expect(err.code).toBe("CHECKS_FAILED");
    expect(err.message).toContain("run 502 is at attempt 2");
    expect(reruns(gh)).toEqual([]);
    expect(gh.calls().find((c) => c.startsWith("run list"))).toMatch(/--json \S*\bevent\b/);
  });

  test("--rerun-once: runs started by hand or by a schedule are not rerun and do not count as the rerun", () => {
    const gh = fake();
    gh.reply("pr view", view([failed("build")]), { nth: 1 });
    gh.reply("pr view", view([passed("build", { startedAt: "2026-12-20T10:10:00Z" })]));
    gh.reply("run list", [
      run(501, "check", "failure", 1),
      run(601, "nightly", "failure", 3, "schedule"),
      run(602, "manual", "failure", 1, "workflow_dispatch"),
      run(603, "manual", "success", 2, "workflow_dispatch"),
    ]);
    gh.reply("run rerun", "");
    gh.reply("pr merge", "");

    expect(gh.run(RERUN).exitCode).toBe(0);
    expect(reruns(gh)).toEqual(["run rerun 501 --failed"]);
  });

  test("--rerun-once: a failed run that a newer run of its workflow replaced is not rerun", () => {
    const gh = fake();
    const green = [passed("guard", { workflow: "guard", startedAt: "2026-12-20T10:05:00Z" }), passed("build", { startedAt: "2026-12-20T10:10:00Z" })];
    const old = failed("guard", { workflow: "guard", startedAt: "2026-12-20T10:00:00Z" });
    gh.reply("pr view", view([old, green[0] ?? old, failed("build")]), { nth: 1 });
    gh.reply("pr view", view([old, ...green]));
    gh.reply("run list", [run(503, "guard", "success", 1), run(502, "check", "failure", 1), run(501, "guard", "failure", 1)]);
    gh.reply("run rerun", "");
    gh.reply("pr merge", "");
    expect(gh.run([...RERUN, "--timeout", "20s"]).exitCode).toBe(0);
    expect(reruns(gh)).toEqual(["run rerun 502 --failed"]);

    // Of two failed runs of one workflow, whatever started them, only the newer one.
    const two = fake();
    two.reply("pr view", view([failed("build")]), { nth: 1 });
    two.reply("pr view", view([passed("build", { startedAt: "2026-12-20T10:10:00Z" })]));
    two.reply("run list", [run(501, "check", "failure", 1, "push"), run(505, "check", "cancelled", 1)]);
    two.reply("run rerun", "");
    two.reply("pr merge", "");
    expect(two.run([...RERUN, "--timeout", "20s"]).exitCode).toBe(0);
    expect(reruns(two)).toEqual(["run rerun 505 --failed"]);
  });

  test("--rerun-once: a check that failed only in a replaced run stops, and says why it is not rerun", () => {
    const gh = fake();
    gh.reply("pr view", view([failed("e2e"), passed("build", { startedAt: "2026-12-20T10:05:00Z" })]));
    gh.reply("run list", [run(501, "check", "failure", 1), run(502, "check", "success", 1)]);
    const res = gh.run(RERUN);
    const err = errorOf(res.stderr);
    expect([res.exitCode, err.code]).toEqual([3, "CHECKS_FAILED"]);
    expect(err.message).toContain("e2e");
    expect(err.message).toContain("run 501 was replaced by run 502");
    expect(reruns(gh)).toEqual([]);
  });

  test("--rerun-once: while another run of the head still goes, nothing is rerun, because it could cancel that one", () => {
    const gh = fake();
    gh.reply("pr view", view([failed("build")]), { nth: 1 });
    gh.reply("pr view", view([failed("build")]), { nth: 2 });
    gh.reply("pr view", view([passed("build", { startedAt: "2026-12-20T10:10:00Z" })]));
    gh.reply("run list", [run(501, "check", "failure", 1), { ...run(502, "check", "", 1), status: "queued" }]);
    gh.reply("pr merge", "");
    expect(gh.run([...RERUN, "--timeout", "20s"]).exitCode).toBe(0);
    expect(reruns(gh)).toEqual([]);
    const hand = fake(); // one started by hand is not rerun, but a rerun could cancel it all the same
    hand.reply("pr view", view([failed("build")]), { nth: 1 });
    hand.reply("pr view", view([failed("build")]), { nth: 2 });
    hand.reply("pr view", view([passed("build", { startedAt: "2026-12-20T10:10:00Z" })]));
    hand.reply("run list", [run(501, "check", "failure", 1), { ...run(502, "check", "", 1, "workflow_dispatch"), status: "in_progress" }]);
    hand.reply("pr merge", "");
    expect(hand.run([...RERUN, "--timeout", "20s"]).exitCode).toBe(0);
    expect(reruns(hand)).toEqual([]);
    const dry = fake();
    dry.reply("pr view", view([failed("build")]));
    dry.reply("run list", [run(501, "check", "failure", 1), { ...run(502, "check", "", 1), status: "in_progress" }]);
    const d = dry.run([...RERUN, "--dry-run"]);
    expect([d.exitCode, d.stdout.includes("run 502")]).toEqual([2, true]);
  });

  test("a required check that is skipped, as right after a draft was made ready, gets a short time to be replaced", () => {
    const skipped = check("build", "COMPLETED", "SKIPPED", {});
    const gh = fake();
    gh.reply("pr view", view([skipped]), { nth: 1 });
    gh.reply("pr view", view([skipped]), { nth: 2 });
    gh.reply("pr view", view([skipped, pending("build")]), { nth: 3 });
    gh.reply("pr view", view([skipped, passed("build", { startedAt: "2026-12-20T10:10:00Z" })]));
    gh.reply("pr merge", "");
    expect(gh.run(["merge-when-green", "12", "--require", "build"], { CREW_MISSING_GRACE_MS: "20000" }).exitCode).toBe(0);
    expect(merges(gh).length).toBe(1);

    const never = fake();
    never.reply("pr view", view([skipped]));
    never.reply("pr merge", "");
    const res = never.run(["merge-when-green", "12", "--require", "build"], { CREW_MISSING_GRACE_MS: "300" });
    expect([res.exitCode, errorOf(res.stderr).code]).toEqual([3, "REQUIRED_CHECK_NOT_PASSED"]);
    expect(never.calls().filter((c) => c.startsWith("pr view")).length).toBeGreaterThan(2);
    expect(merges(never)).toEqual([]);
  });

  // ---- --require names ----

  test("a bare --require name that matches checks in more than one workflow is refused, naming the candidates", () => {
    const gh = fake();
    gh.reply("pr view", view([passed("build", { workflow: "labeler" }), passed("build", { workflow: "ci" })]));
    gh.reply("pr merge", "");

    const res = gh.run(["merge-when-green", "12", "--require", "build"]);

    expect(res.exitCode).toBe(3);
    const err = errorOf(res.stderr);
    expect(err.code).toBe("AMBIGUOUS_REQUIRE");
    expect(err.message).toContain('"labeler / build"');
    expect(err.message).toContain('"ci / build"');
    expect(err.fix).toContain('--require "ci / build"');
    expect(merges(gh)).toEqual([]);

    const dry = gh.run(["merge-when-green", "12", "--require", "build", "--dry-run"]);
    expect(dry.exitCode).toBe(3);
    expect(merges(gh)).toEqual([]);
  });

  test('--require "workflow / name" matches that check only: the same name in another workflow does not satisfy it', () => {
    const other = fake();
    other.reply("pr view", view([passed("build", { workflow: "labeler" })]));
    other.reply("pr merge", "");
    const o = other.run(["merge-when-green", "12", "--require", "ci / build"]);
    expect(o.exitCode).toBe(3);
    expect(errorOf(o.stderr).code).toBe("REQUIRED_CHECK_MISSING");
    expect(merges(other)).toEqual([]);

    const both = fake();
    both.reply("pr view", view([passed("build", { workflow: "labeler" }), passed("build", { workflow: "ci" })]));
    both.reply("pr merge", "");
    const b = both.run(["merge-when-green", "12", "--require", "ci / build"]);
    expect(b.exitCode).toBe(0);
    expect(merges(both).length).toBe(1);
  });

  test("--dry-run says what it would do and why, without rerunning or merging", () => {
    const green = fake();
    green.reply("pr view", view([passed("build")]));
    const g = green.run(["merge-when-green", "12", "--require", "build", "--dry-run"]);
    expect(g.exitCode).toBe(0);
    expect(g.stdout).toContain("would merge #12 (squash)");
    expect(g.stdout).toContain(HEAD);
    expect(merges(green)).toEqual([]);

    const red = fake();
    red.reply("pr view", view([failed("build")]));
    red.reply("run list", [{ databaseId: 501, status: "completed", conclusion: "failure", workflowName: "check" }]);
    const r = red.run(["merge-when-green", "12", "--require", "build", "--rerun-once", "--dry-run"]);
    expect(r.exitCode).toBe(2);
    expect(r.stdout).toContain("would rerun the failed jobs of run 501");
    expect(r.stdout).toContain("check / build");
    expect(reruns(red)).toEqual([]);
    expect(merges(red)).toEqual([]);

    const waiting = fake();
    waiting.reply("pr view", view([pending("build")]));
    const w = waiting.run(["merge-when-green", "12", "--require", "build", "--dry-run"]);
    expect(w.exitCode).toBe(2);
    expect(w.stdout).toContain("would wait");
    expect(w.stdout).toContain("check / build");

    const missing = fake();
    missing.reply("pr view", view([passed("lint")]));
    const m = missing.run(["merge-when-green", "12", "--require", "build", "--dry-run"]);
    expect(m.exitCode).toBe(3);
    expect(m.stdout).toContain("would not merge");
    expect(m.stdout).toContain('"build"');
  });

  test("usage errors exit 1 before gh is asked anything", () => {
    const gh = fake();
    const noRequire = gh.run(["merge-when-green", "12"]);
    expect(noRequire.exitCode).toBe(1);
    expect(errorOf(noRequire.stderr).code).toBe("MISSING_REQUIRE");

    const noPr = gh.run(["merge-when-green", "--require", "build"]);
    expect(noPr.exitCode).toBe(1);
    expect(errorOf(noPr.stderr).code).toBe("MISSING_PR");

    const twoMethods = gh.run(["merge-when-green", "12", "--require", "build", "--squash", "--merge"]);
    expect(twoMethods.exitCode).toBe(1);

    const admin = gh.run(["merge-when-green", "12", "--require", "build", "--admin"]);
    expect(admin.exitCode).toBe(1);
    expect(errorOf(admin.stderr).code).toBe("UNKNOWN_FLAG");

    const badTimeout = gh.run(["merge-when-green", "12", "--require", "build", "--timeout", "soon"]);
    expect(badTimeout.exitCode).toBe(1);
    expect(errorOf(badTimeout.stderr).code).toBe("INVALID_TIMEOUT");

    expect(gh.calls()).toEqual([]);
  });
});
