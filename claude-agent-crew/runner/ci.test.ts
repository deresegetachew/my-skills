import { afterEach, describe, expect, test } from "bun:test";
import { firstErrorLine, guessCause } from "./ci.ts";
import { ghTimeoutMs } from "./gh.ts";
import { type FakeGh, makeFakeGh } from "./gh_fake.ts";

const HEAD = "1111111111111111111111111111111111111111";
const API = "api repos/{owner}/{repo}";

const fakes: FakeGh[] = [];
afterEach(() => {
  while (fakes.length > 0) fakes.pop()?.remove();
});

function fake(): FakeGh {
  const gh = makeFakeGh();
  fakes.push(gh);
  return gh;
}

/** A GitHub Actions log: every line starts with a timestamp. */
function log(lines: string[]): string {
  return lines.map((line, i) => `2026-12-20T10:00:${String(i % 60).padStart(2, "0")}.1234567Z ${line}`).join("\n");
}

const BUN_TEST_LOG = log([
  "##[group]Run bun test",
  "bun test",
  "shell: /usr/bin/bash -e {0}",
  "##[endgroup]",
  "cart.test.ts:",
  "(pass) cart > starts empty [0.10ms]",
  "error: expect(received).toBe(expected)",
  "(fail) cart > adds an item [1.20ms]",
  " 1 pass",
  " 1 fail",
  "##[error]Process completed with exit code 1.",
]);

const VITEST_LOG = log([
  " RUN  v3.0.0 /work/app",
  " ✓ src/price.test.ts (3 tests) 4ms",
  " FAIL  src/cart.test.ts > cart > adds an item",
  "AssertionError: expected 1 to be 2",
  "##[error]Process completed with exit code 1.",
]);

const PLAYWRIGHT_LOG = log([
  "Running 2 tests using 1 worker",
  "  1) [chromium] › checkout.spec.ts:12:5 › pays with a card",
  "    Error: expect(locator).toBeVisible() failed",
  "  1 failed",
  "##[error]Process completed with exit code 1.",
]);

const TYPE_ERROR_LOG = log([
  "##[group]Run bun x tsc --noEmit",
  "##[endgroup]",
  "src/cart.ts(14,7): error TS2322: Type 'string' is not assignable to type 'number'.",
  "##[error]Process completed with exit code 2.",
]);

const LINT_LOG = log([
  "/work/app/src/cart.ts",
  "  14:7  error  'total' is assigned a value but never used  no-unused-vars",
  "✖ 1 problem (1 error, 0 warnings)",
  "##[error]Process completed with exit code 1.",
]);

const FORMAT_LOG = log([
  "Checking formatting...",
  "[warn] src/cart.ts",
  "[warn] Code style issues found in the above file. Run Prettier with --write to fix.",
  "##[error]Process completed with exit code 1.",
]);

const GIT_FETCH_LOG = log([
  "##[group]Fetching the repository",
  '[command]/usr/bin/git -c protocol.version=2 fetch --no-tags --prune origin "+refs/heads/*:refs/remotes/origin/*"',
  "error: RPC failed; curl 92 HTTP/2 stream 5 was not closed cleanly: CANCEL (err 8)",
  "error: 2130 bytes of body are still expected",
  "fetch-pack: unexpected disconnect while reading sideband packet",
  "fatal: early EOF",
  "##[error]The process '/usr/bin/git' failed with exit code 128",
]);

const HTTP_408_LOG = log([
  "Syncing repository: acme/shop",
  "remote: Internal Server Error",
  "fatal: unable to access 'https://github.com/acme/shop/': The requested URL returned error: 408",
  "##[error]fatal: could not fetch 1111111 from promisor remote",
]);

const REGISTRY_LOG = log([
  "bun install v1.3.0",
  "error: GET https://registry.npmjs.org/react - 503 Service Unavailable",
  "error: ConnectionRefused downloading tarball react@19.0.0",
  "##[error]Process completed with exit code 1.",
]);

const CANCELED_LOG = log([
  "##[group]Run bun test",
  "##[endgroup]",
  "(pass) cart > starts empty [0.10ms]",
  "##[error]The operation was canceled.",
]);

const STEP_TIMEOUT_LOG = log([
  "##[group]Run bun run e2e",
  "##[endgroup]",
  "Waiting for the server...",
  "##[error]The action 'Run e2e' has timed out after 15 minutes.",
]);

const JOB_TIMEOUT_LOG = log([
  "Still waiting...",
  "##[error]The job has exceeded the maximum execution time of 30m0s",
]);

const LIGHTHOUSE_LOG = log([
  "Checking assertions against 1 URL(s), 3 total run(s)",
  "1 result(s) for https://staging.example.test/ :",
  "  ✘  categories.performance failure for minScore assertion",
  "        expected: >=0.9",
  "           found: 0.84",
  "  ✘  largest-contentful-paint failure for maxNumericValue assertion",
  "Assertion failed. Exiting with status code 1.",
  "##[error]Process completed with exit code 1.",
]);

const NOISY_LOG = log([
  "##[group]Run echo 'grep error TS in output'",
  "##[debug]error TS9999 in a debug line",
  "##[warning]error TS0000 is deprecated",
  "npm warn deprecated error TS-something",
  "Found 0 errors.",
  "##[endgroup]",
  "##[error]Process completed with exit code 1.",
]);

describe("crew ci: the first real error line", () => {
  test("a failing test line wins over the generic lines around it", () => {
    expect(firstErrorLine(BUN_TEST_LOG)).toBe("(fail) cart > adds an item [1.20ms]");
    expect(firstErrorLine(VITEST_LOG)).toBe("FAIL  src/cart.test.ts > cart > adds an item");
    expect(firstErrorLine(PLAYWRIGHT_LOG)).toBe("1) [chromium] › checkout.spec.ts:12:5 › pays with a card");
  });

  test("a type error, then ##[error], then a timeout, then the exit code line", () => {
    expect(firstErrorLine(TYPE_ERROR_LOG)).toBe(
      "src/cart.ts(14,7): error TS2322: Type 'string' is not assignable to type 'number'.",
    );
    expect(firstErrorLine(CANCELED_LOG)).toBe("##[error]The operation was canceled.");
    expect(firstErrorLine(STEP_TIMEOUT_LOG)).toBe("##[error]The action 'Run e2e' has timed out after 15 minutes.");
    expect(firstErrorLine(log(["step one", "Process completed with exit code 7."]))).toBe(
      "Process completed with exit code 7.",
    );
    expect(firstErrorLine(log(["waiting", "the request timed out", "bye"]))).toBe("the request timed out");
  });

  test("the timestamp is cut off, and group, debug, warning and zero-error lines are skipped", () => {
    expect(firstErrorLine(NOISY_LOG)).toBe("##[error]Process completed with exit code 1.");
    expect(firstErrorLine(BUN_TEST_LOG)).not.toContain("2026-12-20T");
  });

  test("a log with nothing recognisable says so", () => {
    expect(firstErrorLine(log(["all good", "bye"]))).toBe("");
    expect(firstErrorLine("")).toBe("");
  });
});

describe("crew ci: runner or code", () => {
  const cases: [string, string, "runner" | "code"][] = [
    ["bun failing test", BUN_TEST_LOG, "code"],
    ["vitest failing test", VITEST_LOG, "code"],
    ["playwright failing test", PLAYWRIGHT_LOG, "code"],
    ["type error", TYPE_ERROR_LOG, "code"],
    ["lint error", LINT_LOG, "code"],
    ["formatting", FORMAT_LOG, "code"],
    ["git fetch: RPC failed, early EOF", GIT_FETCH_LOG, "runner"],
    ["git fetch: HTTP 408, could not fetch", HTTP_408_LOG, "runner"],
    ["registry or network", REGISTRY_LOG, "runner"],
    ["the operation was canceled", CANCELED_LOG, "runner"],
    ["step timeout", STEP_TIMEOUT_LOG, "runner"],
    ["job timeout", JOB_TIMEOUT_LOG, "runner"],
    ["Lighthouse budget (minScore, maxNumericValue)", LIGHTHOUSE_LOG, "runner"],
  ];
  for (const [name, text, expected] of cases) {
    test(`${name} -> ${expected}`, () => {
      const got = guessCause(text);
      expect(got.guess).toBe(expected);
      expect(got.reason.length).toBeGreaterThan(3);
    });
  }

  test("a failing test in a log that also has a cancel line is still code", () => {
    expect(guessCause(`${BUN_TEST_LOG}\n${CANCELED_LOG}`).guess).toBe("code");
  });

  test("a git fetch failure is runner even when a later line looks like a test failure", () => {
    expect(guessCause(`${GIT_FETCH_LOG}\n${BUN_TEST_LOG}`).guess).toBe("runner");
  });
});

function job(id: number, name: string, conclusion: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    name,
    status: "completed",
    conclusion,
    run_attempt: 1,
    runner_name: "ubuntu-7",
    steps: [
      { name: "Set up job", conclusion: "success", number: 1 },
      { name: "Run tests", conclusion, number: 2 },
    ],
    ...extra,
  };
}

function redPullRequest(gh: FakeGh): void {
  gh.reply("pr view", { number: 12, headRefOid: HEAD });
  gh.reply("run list", [
    { databaseId: 501, workflowName: "check", status: "completed", conclusion: "failure", attempt: 2 },
    { databaseId: 502, workflowName: "deploy", status: "completed", conclusion: "cancelled", attempt: 1 },
    { databaseId: 503, workflowName: "docs", status: "completed", conclusion: "success", attempt: 1 },
  ]);
  gh.reply(`${API}/actions/runs/501/jobs?per_page=100`, {
    jobs: [
      job(11, "unit tests", "failure", { run_attempt: 2, runner_name: "mac-mini-1" }),
      job(12, "checkout", "failure", { run_attempt: 2 }),
      job(13, "lint", "success", { run_attempt: 2 }),
    ],
  });
  gh.reply(`${API}/actions/runs/502/jobs?per_page=100`, { jobs: [job(21, "lighthouse", "cancelled")] });
  gh.reply(`${API}/actions/jobs/11/logs`, BUN_TEST_LOG);
  gh.reply(`${API}/actions/jobs/12/logs`, GIT_FETCH_LOG);
  gh.reply(`${API}/actions/jobs/21/logs`, CANCELED_LOG);
}

describe("crew ci", () => {
  test("one screen for a red pull request: each bad job, its first error, a guess, and the summary", () => {
    const gh = fake();
    redPullRequest(gh);

    const res = gh.run(["ci", "12"]);

    expect(res.exitCode).toBe(0);
    const out = res.stdout;
    expect(out).toContain(`pull request #12 at ${HEAD.slice(0, 7)}`);
    expect(out).toContain("check / unit tests: failure (attempt 2, runner mac-mini-1)");
    expect(out).toContain("  step:  Run tests");
    expect(out).toContain("  error: (fail) cart > adds an item [1.20ms]");
    expect(out).toMatch(/ {2}guess: code \(.+\)/);
    expect(out).toContain("check / checkout: failure (attempt 2, runner ubuntu-7)");
    expect(out).toContain("  error: error: RPC failed; curl 92 HTTP/2 stream 5 was not closed cleanly: CANCEL (err 8)");
    expect(out).toContain("deploy / lighthouse: cancelled (attempt 1, runner ubuntu-7)");
    expect(out).toContain("  error: ##[error]The operation was canceled.");
    expect(out).toMatch(/ {2}guess: runner \(.+\)/);
    expect(out).not.toContain("check / lint");
    expect(out.toLowerCase()).toContain("guess");
    expect(out).toContain("not a diagnosis");
    const summary = out.trim().split("\n").pop() ?? "";
    expect(summary).toBe(
      "Summary: 2 failed, 1 cancelled; 2 look like runner, 1 like code; a rerun has already been used (check, attempt 2).",
    );

    // Jobs of the green run are never fetched, and no log of a passed job either.
    const calls = gh.calls();
    expect(calls.some((c) => c.includes("runs/503"))).toBe(false);
    expect(calls.some((c) => c.includes("jobs/13/logs"))).toBe(false);
    expect(calls.find((c) => c.startsWith("run list"))).toContain(`--commit ${HEAD}`);
  });

  test("--json prints one object with the jobs and the summary", () => {
    const gh = fake();
    redPullRequest(gh);

    const res = gh.run(["ci", "12", "--json"]);

    expect(res.exitCode).toBe(0);
    const data = JSON.parse(res.stdout) as {
      sha: string;
      jobs: { workflow: string; job: string; attempt: number; runner: string; conclusion: string; error: string; guess: string; reason: string }[];
      summary: { failed: number; cancelled: number; runner: number; code: number; rerunUsed: boolean };
    };
    expect(data.sha).toBe(HEAD);
    expect(data.jobs.length).toBe(3);
    expect(data.jobs[0]).toMatchObject({
      workflow: "check",
      job: "unit tests",
      attempt: 2,
      runner: "mac-mini-1",
      conclusion: "failure",
      error: "(fail) cart > adds an item [1.20ms]",
      guess: "code",
    });
    expect(data.summary).toMatchObject({ failed: 2, cancelled: 1, runner: 2, code: 1, rerunUsed: true });
  });

  test("a branch or a commit is resolved to its head commit; --repo is passed on", () => {
    const gh = fake();
    gh.reply("api repos/acme/shop/commits/feat/cart", { sha: HEAD });
    gh.reply("run list", [{ databaseId: 601, workflowName: "check", status: "completed", conclusion: "success", attempt: 1 }]);

    const res = gh.run(["ci", "feat/cart", "--repo", "acme/shop"]);

    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain(`feat/cart at ${HEAD.slice(0, 7)}`);
    expect(res.stdout).toContain("Nothing failed or was cancelled.");
    expect(res.stdout.trim().split("\n").pop()).toBe(
      "Summary: 0 failed, 0 cancelled; 0 look like runner, 0 like code; no rerun has been used.",
    );
    expect(gh.calls().find((c) => c.startsWith("run list"))).toContain("--repo acme/shop");
  });

  test("runs still going are counted, and a job whose log cannot be read is still listed", () => {
    const gh = fake();
    gh.reply("pr view", { number: 12, headRefOid: HEAD });
    gh.reply("run list", [
      { databaseId: 501, workflowName: "check", status: "in_progress", conclusion: "", attempt: 1 },
      { databaseId: 502, workflowName: "deploy", status: "completed", conclusion: "failure", attempt: 1 },
    ]);
    gh.reply(`${API}/actions/runs/501/jobs?per_page=100`, { jobs: [job(11, "unit tests", "", { status: "in_progress" })] });
    gh.reply(`${API}/actions/runs/502/jobs?per_page=100`, { jobs: [job(21, "ship", "failure")] });
    gh.reply(`${API}/actions/jobs/21/logs`, "", { exit: 1, stderr: "HTTP 410: logs have expired" });

    const res = gh.run(["ci", "12"]);

    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("1 still running");
    expect(res.stdout).toContain("deploy / ship: failure (attempt 1, runner ubuntu-7)");
    expect(res.stdout).toContain("  error: (the log could not be read: HTTP 410: logs have expired)");
    expect(res.stdout).toContain("Summary: 1 failed, 0 cancelled;");
  });

  test("a failed or empty gh answer is an error (exit 3), never 'nothing failed'", () => {
    const down = fake();
    down.reply("pr view", "", { exit: 1, stderr: "error connecting to api.github.com" });
    const d = down.run(["ci", "12"]);
    expect(d.exitCode).toBe(3);
    expect(d.stdout).not.toContain("Nothing failed");
    expect(d.stderr).toContain("GH_FAILED");
    expect(d.stderr).toContain("error connecting");

    const empty = fake();
    empty.reply("pr view", { number: 12, headRefOid: HEAD });
    empty.reply("run list", "");
    const e = empty.run(["ci", "12"]);
    expect(e.exitCode).toBe(3);
    expect(e.stdout).not.toContain("Nothing failed");
    expect(e.stderr).toContain("empty answer");
  });

  test("no runs at all is said plainly", () => {
    const gh = fake();
    gh.reply("pr view", { number: 12, headRefOid: HEAD });
    gh.reply("run list", []);
    const res = gh.run(["ci", "12"]);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("No workflow runs");
  });

  test("the first line reads as a sentence: a space after the colon", () => {
    const gh = fake();
    gh.reply("pr view", { number: 12, headRefOid: HEAD });
    gh.reply("run list", [{ databaseId: 601, workflowName: "check", status: "completed", conclusion: "success", attempt: 1 }]);
    const res = gh.run(["ci", "12"]);
    expect(res.exitCode).toBe(0);
    expect(res.stdout.split("\n")[0]).toBe(
      `CI for pull request #12 at ${HEAD.slice(0, 7)}: 1 workflow run(s): 0 failed, 0 cancelled, 1 passed or skipped, 0 still running`,
    );
  });

  test("a target with .. in it is refused (exit 1) before gh is asked anything", () => {
    const gh = fake();
    for (const target of ["..", "../../orgs/acme", "main/../../../user", "feat/..", "a..b"]) {
      const res = gh.run(["ci", target]);
      expect(res.exitCode).toBe(1);
      expect(res.stderr).toContain("INVALID_TARGET");
    }
    expect(gh.calls()).toEqual([]);
  });

  test("CREW_GH_TIMEOUT_MS: 0, a negative number or a word never means no timeout", () => {
    const saved = process.env.CREW_GH_TIMEOUT_MS;
    try {
      for (const raw of ["0", "-5", "soon", ""]) {
        process.env.CREW_GH_TIMEOUT_MS = raw;
        expect(ghTimeoutMs()).toBe(60_000);
      }
      process.env.CREW_GH_TIMEOUT_MS = "1500";
      expect(ghTimeoutMs()).toBe(1500);
      delete process.env.CREW_GH_TIMEOUT_MS;
      expect(ghTimeoutMs()).toBe(60_000);
    } finally {
      if (saved === undefined) delete process.env.CREW_GH_TIMEOUT_MS;
      else process.env.CREW_GH_TIMEOUT_MS = saved;
    }
  });

  test("usage: a target is required", () => {
    const gh = fake();
    const res = gh.run(["ci"]);
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain("MISSING_TARGET");
    expect(gh.calls()).toEqual([]);
  });
});
