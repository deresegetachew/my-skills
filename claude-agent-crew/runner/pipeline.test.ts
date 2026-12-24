import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type FakeGh, makeFakeGh } from "./gh_fake.ts";

// `crew pipeline`, end to end: job records as the runner writes them, a fake `gh` and a fake `ssh`.

setDefaultTimeout(60_000);

const CREW_TS = resolve(import.meta.dir, "crew.ts");
const fakes: FakeGh[] = [];
afterEach(() => {
  for (const gh of fakes.splice(0)) gh.remove();
});

const T0 = Math.floor(Date.now() / 1000) * 1000 - 10 * 3_600_000;
/** A time so many minutes after the start of the story, ten hours ago. */
const at = (min: number): string => new Date(T0 + min * 60_000).toISOString().replace(".000Z", "Z");
const sha = (c: string): string => c.repeat(40);

interface Step { k: string; s: string; e: string | null; m: string; v: string; c?: number | null; ms?: Record<string, number>; busy?: number; active?: number; ln?: string; jobs?: number; at?: number }
interface Piece { n: number | null; t: string; u: string | null; st: string; c: string; g: string | null; s: Step[]; now: { k: string; s: string; w: string } | null }
interface Data { at: string; prs: Piece[]; left?: Array<{ why: string; n: number }>; old?: { at: string | null; why: string } }

class Project {
  readonly gh = makeFakeGh();
  readonly root = this.gh.dir;
  private readonly crewDir = join(this.root, ".crew");
  private jobs = 0;

  constructor(settings: Record<string, unknown> = {}) {
    fakes.push(this.gh);
    mkdirSync(join(this.crewDir, "jobs"), { recursive: true });
    this.settings(settings);
    Bun.spawnSync(["git", "init", "-q", "-b", "main"], { cwd: this.root });
  }

  settings(extra: Record<string, unknown>): void {
    mkdirSync(join(this.root, ".claude"), { recursive: true });
    const machines = { mac: "local", pc: "ssh u@pc", "pc-2": "ssh u@pc-2" };
    writeFileSync(join(this.root, ".claude", "crew.json"), JSON.stringify({ roles: { builder: { worker: "claude" } }, machines, paths: { pc: "/r", "pc-2": "/r" }, ...extra }));
  }

  /** A finished job from minute `from` to `to` (null: it runs). A job on another machine has no report here. */
  job(agent: string, branch: string, from: number, to: number | null, more: Record<string, unknown> = {}): string {
    const id = `job-${++this.jobs}`;
    const machine = String(more.machine ?? "mac");
    const record = { id, role: agent, agent, worker: "claude", model: null, machine, machineTarget: machine === "mac" ? "local" : `ssh u@${machine}`, remotePath: machine === "mac" ? null : "/r", branch, worktree: this.root, briefFile: "b", pid: null, start: at(from), end: to === null ? null : at(to), exit: 0, status: to === null ? "running" : "done", conversationId: null, continuedFrom: null, logFile: "", stdoutFile: "", resultText: null, error: null, ...more };
    writeFileSync(join(this.crewDir, "jobs", `${id}.json`), JSON.stringify(record));
    return id;
  }

  ssh(body: string): () => string[] {
    const log = join(this.root, "ssh.log");
    writeFileSync(join(this.root, "bin", "ssh"), `#!/usr/bin/env bash\nprintf '%s\\n' "$*" | tail -1 >> "${log}"\n${body}\n`);
    chmodSync(join(this.root, "bin", "ssh"), 0o755);
    return () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
  }

  pulls(...list: Array<Record<string, unknown>>): void {
    this.gh.reply("pr list", list.map((p) => ({ state: "OPEN", title: `Piece ${String(p.number)}`, url: `https://example.com/pull/${String(p.number)}`, createdAt: at(0), mergedAt: null, closedAt: null, baseRefName: "main", mergeCommit: null, headRefOid: sha("0"), isDraft: false, isCrossRepository: false, headRepositoryOwner: { login: "Me" }, headRepository: { name: "shop" }, ...p })));
  }

  commits(pr: number, ...shas: string[]): void {
    this.gh.reply(`api repos/{owner}/{repo}/pulls/${pr}/commits?per_page=100`, shas.map((s) => ({ sha: s })));
  }

  runs(workflow: string, list: Array<Record<string, unknown>>): void {
    const filter = workflow === "deploy.yml" ? "status=success" : "event=pull_request";
    this.gh.reply(`api repos/{owner}/{repo}/actions/workflows/${workflow}/runs?${filter}&per_page=100`, [{ workflow_runs: list }]);
  }

  /** The jobs of a test run, of all its attempts: runner, from, to (null: it still runs), name. */
  runJobs(id: number, ...jobs: Array<[string, number, number | null, string?]>): void {
    const list = jobs.map(([runner_name, from, to, name = "test"], i) => ({ id: id * 100 + i, name, runner_name, started_at: at(from), completed_at: to === null ? null : at(to), status: to === null ? "in_progress" : "completed", conclusion: to === null ? null : "success" }));
    this.gh.reply(`api repos/{owner}/{repo}/actions/runs/${id}/jobs?filter=all&per_page=100`, [{ jobs: list }, { jobs: [{ name: "skipped", status: "completed", conclusion: "skipped", runner_name: "", started_at: at(999) }] }]);
  }

  crew(...args: string[]): { code: number; out: string; err: string } {
    const r = this.gh.run(["pipeline", ...args], { CREW_PID_GRACE_MS: "999999999" }); // a job without a pid stays running
    return { code: r.exitCode, out: r.stdout, err: r.stderr };
  }

  data(): Data & { err: string } {
    const r = this.crew("--json");
    if (r.code !== 0) throw new Error(r.err);
    return { ...(JSON.parse(r.out) as Data), err: r.err };
  }
}

const run = (id: number, branch: string, from: number, more: Record<string, unknown> = {}): Record<string, unknown> => ({ id, run_attempt: 1, head_branch: branch, status: "completed", conclusion: "success", created_at: at(from), updated_at: at(from + 90), head_repository: { full_name: "me/shop" }, head_sha: sha("0"), pull_requests: [], ...more });
const deployed = (head: string, from: number, to: number, branch = "main"): Record<string, unknown> => ({ id: from, head_branch: branch, head_sha: head, created_at: at(from), updated_at: at(to) });

describe("crew pipeline: the timeline of every piece of work", () => {
  test("a merged piece: jobs by the agent they run, a review found by its commit, tests with their machines and waiting, and the deploy", () => {
    const p = new Project();
    p.pulls({ number: 7, title: "Cart", state: "MERGED", headRefName: "feat/cart", mergedAt: at(120), closedAt: at(120), mergeCommit: { oid: sha("d") } }, { number: 8, headRefName: "feat/other" }, { number: 6, state: "MERGED", headRefName: "feat/later", mergedAt: at(200), closedAt: at(200) });
    p.job("builder", "feat/later", 150, 160);
    p.commits(6);
    p.commits(7, sha("a"), sha("b"));
    p.commits(8, sha("c"));
    p.job("builder", "feat/cart", 0, 20, { role: "strong", costUsd: 1.5, machine: "pc" });
    p.job("reviewer", sha("b"), 25, 30, { role: "second-pair-of-eyes", resultText: `**Verdict: FAIL ${sha("b")}**\nNo.` });
    p.job("journey-tester", "feat/cart", 31, 40, { role: "design-check", resultText: `Status: DONE\nVerdict: PASS ${sha("b")}` });
    p.job("researcher", "feat/cart", 41, 50);
    p.runs("ci.yml", [run(1, "feat/cart", 50)]);
    p.runJobs(1, ["ci-pc-2.light-1", 60, 70], ["ci-PC-2.light-2", 65, 80, "API tests (1/2)"], ["ci-pc.big", 90, 100], ["my-macbook", 90, 95], ["some-other", 90, 91], ["GitHub Actions 4", 90, 91]);
    p.runs("deploy.yml", [deployed(sha("e"), 130, 141), deployed(sha("d"), 119, 125), deployed(sha("9"), 100, 101), deployed(sha("9"), 201, 202, "release"), deployed(sha("8"), 203, 210)]);

    const { prs, old, err } = p.data();

    expect(err).toBe("");
    expect(old).toBeUndefined();
    expect(prs.map((x) => x.n)).toEqual([8, 7, 6]);
    expect(prs[2]?.s.at(-1)).toEqual({ k: "deploy", s: at(200), e: at(210), m: "GitHub", v: "pass" });
    expect(prs[1]).toEqual({
      n: 7, t: "Cart", u: "https://example.com/pull/7", st: "merged", c: at(0), g: at(120), now: null,
      s: [
        { k: "build", s: at(0), e: at(20), m: "pc", v: "", c: 1.5 },
        { k: "review", s: at(25), e: at(30), m: "mac", v: "fail", c: null },
        { k: "design", s: at(31), e: at(40), m: "mac", v: "pass", c: null },
        { k: "ci", s: at(50), e: at(100), m: "pc-2", ms: { "pc-2": 2, pc: 1, mac: 1, other: 1, GitHub: 1 }, v: "pass", busy: 42, active: 15, ln: "API tests (1/2)", jobs: 6, at: 1 },
        { k: "deploy", s: at(120), e: at(125), m: "GitHub", v: "pass" },
      ],
    });
  });

  test("a role with a suffix, or one that only names its agent, is the step the runner takes it for", () => {
    const p = new Project({ pipeline: { tests: null, deploy: null } });
    p.pulls({ number: 7, headRefName: "feat/cart" });
    const roles: Array<[string, string, string?]> = [["builder-claude-2", "builder", "build"], ["test-writer", "test-writer", "build"], ["security-reviewer-claude", "security-reviewer-claude", "review"], ["second-look", "security-reviewer", "review"], ["auditor-claude", "auditor-claude", "review"], ["screens", "design-check", "design"], ["researcher-2", "researcher-2"]];
    roles.forEach(([role, agent], i) => p.job(agent, "feat/cart", i * 10, i * 10 + 5, { role }));
    expect(p.data().prs[0]?.s.map((s) => s.k)).toEqual(roles.flatMap(([, , k]) => k ?? []));
  });

  test("a run that ran again after a failure: the longest job of all attempts, and a job that was only carried over counts once", () => {
    const p = new Project({ pipeline: { deploy: null } });
    p.pulls({ number: 7, headRefName: "feat/cart" }, { number: 6, headRefName: "feat/new" });
    p.runs("ci.yml", [run(1, "feat/cart", 0, { run_attempt: 2 }), run(2, "feat/new", 0, { status: "in_progress", conclusion: null })]);
    const lint = ["pc", 10, 13, "lint"] as [string, number, number, string];
    p.runJobs(1, lint, ["pc", 20, 38, "worker"], lint, ["pc-2", 80, 94, "worker"]);
    p.runJobs(2, ["pc", 1, 3, "scope"], ["pc", 5, null, "worker"]);
    const [again, going] = p.data().prs.map((x) => x.s[0]);
    expect(again).toEqual({ k: "ci", s: at(0), e: at(94), m: "pc", ms: { pc: 2, "pc-2": 1 }, v: "pass", busy: 35, active: 18, ln: "worker", jobs: 3, at: 2 });
    expect([going?.e, going?.ln, going?.jobs, (going?.active ?? 0) > 500]).toEqual([null, "worker", 2, true]);
  });

  test("the line for people says how much of a test run is waiting", () => {
    const p = new Project({ pipeline: { deploy: null } });
    p.pulls({ number: 7, headRefName: "feat/cart" });
    p.runs("ci.yml", [run(1, "feat/cart", 0), run(2, "feat/cart", 0), run(3, "feat/cart", 0), run(4, "feat/cart", 0, { conclusion: "cancelled" })]);
    p.runJobs(1, ["pc", 25, 33]);
    p.runJobs(2, ["pc", 1, 3], ["pc", 28, 34]);
    p.runJobs(3, ["pc", 60, 80]);
    p.runJobs(4, ["pc", 1, 300]);
    expect(p.crew().out).toMatch(/^Since \d{4}-\d\d-\d\d: 1 open \(0 in build, 1 in review, 0 in tests\), 0 merged\. Tests: 34 min usually, longest job 8, the rest waiting\.\n$/);
  });

  test("where an open piece is now", () => {
    const p = new Project();
    const fail = { resultText: "Verdict: FAIL" };
    const pass = { resultText: "Verdict: PASS" };
    const cases: Array<[string, () => void, Piece["now"]]> = [
      ["nothing yet", () => {}, { k: "review", s: at(0), w: "waiting for its review" }],
      ["building", () => { p.job("reviewer", "building", 1, 2, fail); p.job("builder", "building", 3, null); }, { k: "build", s: at(3), w: "being built on mac" }],
      ["checking", () => { p.job("reviewer", "checking", 3, null); }, { k: "review", s: at(3), w: "being checked on mac" }],
      ["built", () => { p.job("builder", "built", 1, 9); }, { k: "review", s: at(9), w: "waiting for its review" }],
      ["failed", () => { p.job("reviewer", "failed", 5, 7, fail); p.job("design-check", "failed", 4, 9, pass); }, { k: "build", s: at(9), w: "sent back to be fixed" }],
      ["fixed", () => { p.job("reviewer", "fixed", 1, 2, fail); p.job("reviewer", "fixed", 5, 6, pass); }, { k: "tests", s: at(6), w: "waiting for its tests" }],
      ["waiting", () => { p.job("reviewer", "waiting", 1, 2, pass); }, { k: "tests", s: at(20), w: "waiting for a test machine" }],
      ["unread", () => { p.job("reviewer", "unread", 1, 2); }, { k: "review", s: at(40), w: "waiting for its review" }],
      ["no-review", () => {}, { k: "review", s: at(40), w: "waiting for its review" }],
      ["testing", () => { p.job("reviewer", "testing", 1, 2, pass); }, { k: "tests", s: at(20), w: "tests running" }],
      ["red", () => { p.job("reviewer", "red", 1, 2, pass); }, { k: "tests", s: at(40), w: "a test failed" }],
      ["green", () => { p.job("reviewer", "green", 1, 2, pass); }, { k: "tests", s: at(40), w: "about to merge" }],
    ];
    for (const [, make] of cases) make();
    p.pulls(...cases.map(([name], i) => ({ number: cases.length - i, headRefName: name })));
    const open = { status: "in_progress", conclusion: null };
    p.runs("ci.yml", [run(1, "waiting", 20, { status: "queued", conclusion: null }), run(2, "testing", 20, open), run(3, "red", 20, { conclusion: "failure" }), run(5, "green", 50, { conclusion: "cancelled" }), run(4, "green", 20), run(6, "unread", 20), run(7, "no-review", 20)]);
    p.runJobs(1);
    p.runJobs(2, ["pc", 30, null]);
    for (const id of [3, 4, 6, 7]) p.runJobs(id, ["pc", 30, 40]);
    p.runJobs(5, ["pc", 55, 60]);
    p.runs("deploy.yml", []);
    const { prs } = p.data();
    expect(prs.map((x, i) => [cases[i]?.[0], x.now])).toEqual(cases.map(([name, , now]) => [name, now]));
    expect(prs.at(-1)?.s.map((x) => x.v)).toEqual(["pass", "pass", "thrown away"]);
    expect(p.crew().out).toMatch(/^Since \d{4}-\d\d-\d\d: 12 open \(2 in build, 5 in review, 5 in tests\), 0 merged\. Tests: /);
  });

  test("\"about to merge\" needs the last verdict of each role to be a pass, a code review of the newest commit, and a passed test run of it", () => {
    const p = new Project({ pipeline: { deploy: null } });
    const [pass, fail] = ["PASS", "FAIL"].map((v) => ({ resultText: `Verdict: ${v}` }));
    const old = sha("a");
    const [ready, back, review] = ["about to merge", "sent back to be fixed", "waiting for its review"];
    const cases: Array<[string, string, () => void]> = [
      ["passed", ready, () => { p.job("reviewer", "passed", 1, 5, { ...pass, head: sha("0") }); p.job("design-check", "passed", 1, 6, pass); }],
      ["again", ready, () => { p.job("reviewer-claude", "again", 1, 2, fail); p.job("reviewer-claude-2", "again", 3, 5, pass); }],
      ["review-failed", back, () => { p.job("reviewer", "review-failed", 1, 3, fail); p.job("design-check", "review-failed", 4, 5, pass); }],
      ["security-failed", back, () => { p.job("security-reviewer-claude", "security-failed", 1, 3, fail); p.job("reviewer", "security-failed", 4, 5, pass); }],
      ["only-design", review, () => { p.job("design-check", "only-design", 1, 5, pass); }],
      ["only-security", review, () => { p.job("security-reviewer", "only-security", 1, 5, pass); }],
      ["security-not-again", review, () => { p.job("security-reviewer", "security-not-again", 1, 2, fail); p.job("builder", "security-not-again", 3, 4); p.job("reviewer", "security-not-again", 5, 6, pass); }],
      ["older-commit", review, () => { p.job("reviewer", "older-commit", 1, 5, { ...pass, head: old }); }],
      ["older-design", review, () => { p.job("reviewer", "older-design", 4, 5, pass); p.job("design-check", "older-design", 1, 2, { ...pass, head: old }); }],
      ["fixed-by-hand", review, () => { p.job("reviewer", "fixed-by-hand", 1, 5, { ...fail, head: old }); }],
      ["cut-off", "its build was cut off", () => { p.job("builder", "cut-off", 1, 5, { status: "error" }); }],
      ["stale", "its last run gave no result", () => { p.job("reviewer", "stale", 1, 5, pass); }],
      ["neutral", "its last run gave no result", () => { p.job("reviewer", "neutral", 1, 5, pass); }],
      ["startup_failure", "its last run gave no result", () => { p.job("reviewer", "startup_failure", 1, 5, pass); }],
      ["action_required", "its last run gave no result", () => { p.job("reviewer", "action_required", 1, 5, pass); }],
      ["older-run", "waiting for its tests", () => { p.job("reviewer", "older-run", 1, 5, pass); }],
      ["label", ready, () => { p.job("reviewer", "label", 1, 5, pass); }],
    ];
    for (const [, , make] of cases) make();
    p.pulls(...cases.map(([name], i) => ({ number: cases.length - i, headRefName: name })));
    const odd = ["stale", "neutral", "startup_failure", "action_required"];
    p.runs("ci.yml", [...cases.map(([name], i) => run(i + 1, name, 10, { conclusion: odd.includes(name) ? name : "success", ...(name === "older-run" ? { head_sha: old } : {}) })), run(99, "label", 30)]);
    cases.forEach((_, i) => p.runJobs(i + 1, ["pc", 10, 20]));
    p.runJobs(99, ["pc", 30, 31, "labels"]);
    expect(p.data().prs.map((x, i) => [cases[i]?.[0], x.now?.w])).toEqual(cases.map(([name, w]) => [name, w]));
  });

  test("a project without a test workflow does not wait for tests", () => {
    for (const tests of [null, "ci.yml"]) {
      const p = new Project({ pipeline: { tests, deploy: null } });
      p.gh.reply("api repos/{owner}/{repo}/actions/workflows/ci.yml/runs?event=pull_request&per_page=100", "", { exit: 1, stderr: "gh: Not Found (HTTP 404)" });
      p.pulls({ number: 7, headRefName: "feat/cart" }, { number: 6, headRefName: "feat/new" });
      p.job("reviewer", "feat/cart", 1, 5, { resultText: "Verdict: PASS" });
      expect(p.data().prs.map((x) => x.now)).toEqual([{ k: "review", s: at(5), w: "about to merge" }, { k: "review", s: at(0), w: "waiting for its review" }]);
    }
  });

  test("a draft is in build or review, never about to merge, and its quick run is no test run", () => {
    const p = new Project({ pipeline: { deploy: null } });
    p.pulls({ number: 4, headRefName: "ready" }, { number: 3, headRefName: "checked", isDraft: true }, { number: 2, headRefName: "failed", isDraft: true }, { number: 1, headRefName: "fresh", isDraft: true });
    for (const branch of ["ready", "checked"]) p.job("reviewer", branch, 1, 5, { resultText: "Verdict: PASS" });
    p.job("reviewer", "failed", 1, 5, { resultText: "Verdict: FAIL" });
    p.runs("ci.yml", [run(1, "checked", 10), run(2, "failed", 10), run(3, "fresh", 10), run(4, "ready", 10, { head_sha: sha("a") }), run(5, "ready", 5, { conclusion: "cancelled" }), run(6, "ready", 60)]);
    for (const id of [1, 2, 3, 6]) p.runJobs(id, ["pc", id === 6 ? 60 : 10, id === 6 ? 61 : 11, "Draft (quick checks only)"], ["pc", 10, 11, "scope"]);
    p.runJobs(4, ["pc", 20, 40, "API Tests (shard 1/2)"]);
    p.runJobs(5);
    const { prs } = p.data();
    expect(prs.map((x) => [x.t, x.now])).toEqual([
      ["Piece 4", { k: "tests", s: at(61), w: "quick checks passed, no tests ran" }],
      ["Piece 3", { k: "review", s: at(5), w: "checked, still a draft" }],
      ["Piece 2", { k: "build", s: at(5), w: "sent back to be fixed" }],
      ["Piece 1", { k: "build", s: at(0), w: "still a draft" }],
    ]);
    expect(prs[0]?.s.map((x) => [x.k, x.v])).toEqual([["review", "pass"], ["ci", "thrown away"], ["ci", "pass"], ["check", "pass"]]);
    expect(prs[1]?.s.map((x) => x.k)).toEqual(["review", "check"]);
    expect(p.crew().out).toContain("Tests: 30 min usually, longest job 20,");
  });

  test("which jobs are the project's tests is set in crew.json; when no run has one, every run counts and that is said", () => {
    const p = new Project({ pipeline: { deploy: null, testJobs: ["Proof", "e2e"] } });
    p.pulls({ number: 7, headRefName: "feat/cart" });
    p.runs("ci.yml", [run(1, "feat/cart", 10), run(2, "feat/cart", 20)]);
    p.runJobs(1, ["pc", 10, 11, "test"]);
    p.runJobs(2, ["pc", 20, 21, "all PROOFS"]);
    expect(p.data().err).toBe("");
    const kinds = (): unknown => p.data().prs[0]?.s.map((x) => x.k);
    expect(kinds()).toEqual(["check", "ci"]);
    p.settings({ pipeline: { deploy: null, testJobs: ["nothing"] } });
    const { prs, err } = p.data();
    expect(prs[0]?.s.map((x) => x.k)).toEqual(["ci", "ci"]);
    expect(err).toContain('No job of the test runs has "nothing" in its name');
    for (const testJobs of ["test", [], [""]]) {
      p.settings({ pipeline: { testJobs } });
      expect(p.crew().err).toContain("CONFIG_INVALID");
    }
  });

  test("without the setting it says which jobs count as tests and which do not", () => {
    const p = new Project({ pipeline: { deploy: null } });
    p.pulls({ number: 7, headRefName: "feat/cart" });
    p.runs("ci.yml", [run(1, "feat/cart", 10), run(2, "feat/cart", 20)]);
    p.runJobs(1, ["pc", 10, 11, "latest deps"], ["pc", 10, 12, "unit (shard 1/2)"], ["pc", 10, 12, "unit (shard 2/2)"]);
    p.runJobs(2, ["pc", 20, 21, "e2e"]);
    for (const time of ["first", "from the cache"]) {
      const { err } = p.data();
      expect({ time, err }).toEqual({ time, err: 'Jobs with "test" in their name count as the tests: latest deps. These do not: e2e; unit. If that is wrong, set "pipeline.testJobs" in .claude/crew.json.\n' });
    }
  });

  test("a build without a pull request yet is shown by its branch, for a day; a review of no known branch is counted", () => {
    const p = new Project({ pipeline: { tests: null, deploy: null } });
    p.pulls({ number: 7, headRefName: "feat/cart" });
    p.commits(7);
    p.job("builder", "feat/going", 1, null);
    p.job("builder", "feat/built", 2, 9);
    p.job("builder", "feat/given-up", -2000, -1990);
    p.job("builder", "feat/stopped", 3, 4, { status: "canceled" });
    p.job("reviewer", "scout/look", 5, 6);
    p.job("reviewer", sha("f"), 7, 8);
    const { prs, left } = p.data();
    expect(prs.map((x) => [x.n, x.u, x.t, x.st, x.now])).toEqual([
      [7, "https://example.com/pull/7", "Piece 7", "open", { k: "review", s: at(0), w: "waiting for its review" }],
      [null, null, "feat/built", "open", { k: "build", s: at(9), w: "no pull request yet" }],
      [null, null, "feat/going", "open", { k: "build", s: at(1), w: "being built on mac" }],
    ]);
    expect(left).toEqual([{ why: "crew jobs of no known pull request", n: 4 }]);
  });

  test("a branch name used again after a merge: each piece keeps its own jobs and runs", () => {
    const p = new Project();
    p.pulls({ number: 9, headRefName: "fix", createdAt: at(200) }, { number: 5, state: "MERGED", headRefName: "fix", mergedAt: at(100), closedAt: at(100) });
    p.job("builder", "fix", 10, 20);
    p.job("builder", "origin/fix", 150, 160);
    p.runs("ci.yml", [run(1, "fix", 30), run(2, "fix", 210)]);
    p.runJobs(1, ["pc", 30, 31]);
    p.runJobs(2, ["pc", 210, 211]);
    p.runs("deploy.yml", []);
    expect(p.data().prs.map((x) => [x.n, x.s.map((s) => s.s)])).toEqual([[9, [at(150), at(210)]], [5, [at(10), at(30)]]]);
  });

  test("a commit of two pull requests, one standing on the other, counts for the older one", () => {
    const p = new Project({ pipeline: { tests: null, deploy: null } });
    p.pulls({ number: 5, headRefName: "feat/one" }, { number: 6, headRefName: "feat/two" });
    p.commits(5, sha("a"));
    p.commits(6, sha("a"), sha("b"));
    p.job("reviewer", sha("a"), 1, 2);
    p.job("reviewer", sha("b"), 3, 4);
    expect(p.data().prs.map((x) => [x.n, x.s.map((s) => s.s)])).toEqual([[6, [at(3)]], [5, [at(1)]]]);
  });

  test("jobs, pull requests and runs older than `days` are left out", () => {
    const p = new Project({ pipeline: { days: 1 } });
    const long = -3 * 24 * 60;
    p.pulls({ number: 3, headRefName: "feat/a" }, { number: 2, state: "MERGED", headRefName: "feat/b", mergedAt: at(long), closedAt: at(long) }, { number: 1, headRefName: "feat/c", createdAt: at(long) });
    p.job("builder", "feat/a", long, long + 5);
    p.runs("ci.yml", []);
    p.runs("deploy.yml", []);
    expect(p.data().prs.map((x) => [x.n, x.s.length])).toEqual([[3, 0], [1, 0]]);
    const days = p.gh.calls().filter((c) => c.includes("ci.yml")).map((c) => /created=(\S+)\.\.(\S+)/.exec(c)?.slice(1) ?? []);
    expect(days.flat().sort()).toEqual([...new Set(days.flat())].sort().flatMap((t, i, all) => (i === 0 || i === all.length - 1 ? [t] : [t, t])));
    expect(Date.parse(days.flat().sort().at(-1) ?? "") - Date.parse(days.flat().sort()[0] ?? "")).toBe(24 * 3_600_000);
    expect(p.gh.calls().find((c) => c.includes("--state closed"))).toContain("--search closed:>=");
  });
});

describe("each run and job is with its own pull request, and what is left out is said", () => {
  const quiet = { pipeline: { deploy: null } };

  test("a fork's run with the same branch name is the fork's, and a job of the crew is never a fork's", () => {
    const p = new Project(quiet);
    const fork = { isCrossRepository: true, headRepositoryOwner: { login: "Guest" }, headRepository: { name: "shop-copy" } };
    p.pulls({ number: 5, headRefName: "fix", ...fork }, { number: 7, headRefName: "fix" });
    p.runs("ci.yml", [run(1, "fix", 10), run(2, "fix", 20, { head_repository: { full_name: "guest/shop-copy" } }), run(3, "fix", 30, { head_repository: null, pull_requests: [{ number: 7 }] })]);
    for (const id of [1, 2, 3]) p.runJobs(id, ["pc", 40, 41]);
    p.job("builder", "fix", 1, 2);
    expect(p.data().prs.map((x) => [x.n, x.s.map((s) => s.s)])).toEqual([[7, [at(1), at(10), at(30)]], [5, [at(20)]]]);
  });

  test("a run from before its branch was renamed is found by its commit; one that is nobody's is counted and named", () => {
    const p = new Project(quiet);
    p.pulls({ number: 7, headRefName: "feat/new-name" });
    p.commits(7, sha("a"));
    p.runs("ci.yml", [run(1, "feat/old-name", 10, { head_sha: sha("a") }), run(2, "feat/gone", 20), run(3, "feat/gone", 30)]);
    p.runJobs(1, ["pc", 11, 12]);
    p.job("reviewer", sha("f"), 1, 2);
    const { prs, left, err } = p.data();
    expect(prs[0]?.s.map((s) => s.s)).toEqual([at(10)]);
    expect(left).toEqual([{ why: "test runs of no known pull request", n: 2 }, { why: "crew jobs of no known pull request", n: 1 }]);
    expect(err.trim().split("\n")).toEqual(["Left out: 2 test runs of no known pull request (run 2 of feat/gone, run 3 of feat/gone).", "Left out: 1 crew jobs of no known pull request (job-1)."]);
  });

  test("a job record that is damaged or never ended is counted and named, and a long list of names is cut", () => {
    const p = new Project({ pipeline: { tests: null, deploy: null } });
    p.pulls({ number: 7, headRefName: "feat/cart" });
    p.job("builder", "feat/cart", 1, 2);
    const endless = p.job("builder", "feat/cart", 3, 4, { end: null });
    for (let i = 0; i < 7; i++) writeFileSync(join(p.root, ".crew", "jobs", `broken-${i}.json`), i % 2 ? "{ half" : "[]");
    const { prs, left, err } = p.data();
    expect(prs[0]?.s).toHaveLength(1);
    expect(left).toEqual([{ why: "crew job records that cannot be read", n: 7 }, { why: "crew jobs with no end in their record", n: 1 }]);
    expect(err).toContain(`(${endless})`);
    expect(err).toMatch(/\((broken-\d,? ){5}and 2 more\)/);
  });

  test("one time that cannot be read leaves out that record, by name, and nothing else", () => {
    const p = new Project();
    p.pulls({ number: 7, headRefName: "feat/cart", state: "MERGED", mergedAt: at(50), closedAt: at(50) }, { number: 8, headRefName: "feat/x", createdAt: "soon" }, { number: 9, headRefName: "feat/y" });
    p.job("builder", "feat/cart", 1, 2);
    p.job("builder", "feat/cart", 3, 4, { end: "later" });
    p.job("builder", "feat/cart", 5, 6, { start: "yesterday" });
    p.job("builder", "feat/cart", 7, 8, { start: undefined });
    p.runs("ci.yml", [run(1, "feat/cart", 10), run(2, "feat/cart", 20, { created_at: null }), run(3, "feat/cart", 30)]);
    p.runJobs(1, ["pc", 11, 12]);
    p.runJobs(2, ["pc", 21, 22]);
    p.gh.reply("api repos/{owner}/{repo}/actions/runs/3/jobs?filter=all&per_page=100", [{ jobs: [{ name: "test", runner_name: "pc", status: "completed", conclusion: "success", started_at: "??", completed_at: at(40) }] }]);
    p.runs("deploy.yml", [deployed(sha("d"), 60, 61), { ...deployed(sha("e"), 51, 52), updated_at: "" }]);
    const { prs, left, err } = p.data();
    expect(prs.map((x) => [x.n, x.s.map((s) => [s.k, s.s])])).toEqual([[9, []], [7, [["build", at(1)], ["ci", at(10)], ["deploy", at(50)]]]]);
    expect(prs[1]?.s.at(-1)?.e).toBe(at(61));
    expect(left).toEqual([{ why: "records with a time that cannot be read", n: 7 }]);
    for (const name of ["job-2", "job-3", "job-4", "pull request 8"]) expect(err).toContain(name);
    expect(err).not.toContain("INTERNAL_ERROR");
  });

  test("GitHub gives at most 1000 runs for a question: each day is asked alone, and what a day has over it is counted", () => {
    const p = new Project({ pipeline: { deploy: null, days: 1 } });
    p.pulls({ number: 7, headRefName: "feat/cart" });
    const many = Array.from({ length: 1000 }, (_, i) => run(i + 1, "feat/cart", 10, { status: "completed", conclusion: "success" }));
    p.gh.reply("api repos/{owner}/{repo}/actions/workflows/ci.yml/runs?event=pull_request&per_page=100", [{ total_count: 1200, workflow_runs: many.slice(0, 500) }, { total_count: 1200, workflow_runs: many.slice(500) }], { nth: 1 });
    p.runs("ci.yml", []);
    mkdirSync(join(p.root, ".crew"), { recursive: true });
    const step = { k: "ci", s: at(10), e: at(11), m: "pc", v: "pass", ms: {}, busy: 1, active: 1, ln: "t", jobs: 1, at: 1 };
    writeFileSync(join(p.root, ".crew", "pipeline-cache.json"), JSON.stringify({ v: 4, github: null, known: Object.fromEntries(many.map((r) => [`run ${String(r.id)}.1 test`, { step, names: ["test"] }])) }));
    const { prs, left } = p.data();
    expect(prs[0]?.s).toHaveLength(1000);
    expect(left).toEqual([{ why: "runs over the 1000 that GitHub gives for one day", n: 200 }]);
  });

  test("a run that hit its time limit failed; one that was stopped was thrown away", () => {
    const p = new Project(quiet);
    p.pulls({ number: 7, headRefName: "feat/cart" });
    p.runs("ci.yml", [run(1, "feat/cart", 10, { conclusion: "cancelled" }), run(2, "feat/cart", 60, { conclusion: "cancelled" })]);
    const stopped = { status: "completed", conclusion: "cancelled", runner_name: "pc" };
    for (const [id, message] of [[1, "The job has exceeded the maximum execution time of 25m0s"], [2, "The run was canceled by @me."]] as const) {
      const from = id === 1 ? 10 : 60;
      p.gh.reply(`api repos/{owner}/{repo}/actions/runs/${id}/jobs?filter=all&per_page=100`, [{ jobs: [{ ...stopped, id: id * 10, name: "short", started_at: at(from), completed_at: at(from) }, { ...stopped, id, name: "worker", started_at: at(from), completed_at: at(from + 25) }] }]);
      p.gh.reply(`api repos/{owner}/{repo}/check-runs/${id}/annotations`, [{ message: "Cache save failed." }, { message }]);
    }
    expect(p.data().prs[0]?.s.map((s) => s.v)).toEqual(["fail", "thrown away"]);
    const before = p.gh.calls().length;
    p.data();
    expect(p.gh.calls().slice(before).join("\n")).not.toContain("annotations");
  });

  test("an old pull request that is still open is there however many are newer", () => {
    const p = new Project({ pipeline: { tests: null, deploy: null } });
    p.gh.reply("pr list", [], { nth: 2 });
    p.pulls({ number: 654, headRefName: "feat/old", createdAt: "2020-01-01T00:00:00Z" });
    expect(p.data().prs.map((x) => x.n)).toEqual([654]);
    expect(p.gh.calls().filter((c) => c.startsWith("pr list")).map((c) => /--state (\w+)/.exec(c)?.[1]).sort()).toEqual(["closed", "open"]);
  });
});

describe("a second run is quick, and a source that does not answer takes nothing away", () => {
  function story(settings: Record<string, unknown> = {}): Project {
    const p = new Project(settings);
    p.pulls({ number: 7, state: "MERGED", headRefName: "feat/cart", mergedAt: at(100), closedAt: at(100) }, { number: 8, headRefName: "feat/open" });
    p.commits(7, sha("a"));
    p.commits(8, sha("b"));
    p.job("reviewer", sha("a"), 1, 2, { resultText: "Verdict: PASS" });
    p.runs("ci.yml", [run(1, "feat/cart", 10), run(2, "feat/open", 20, { status: "in_progress", conclusion: null })]);
    p.runJobs(1, ["pc", 10, 20]);
    p.runJobs(2, ["pc", 30, null]);
    p.runs("deploy.yml", []);
    return p;
  }

  test("finished runs and closed pull requests are asked for once, unfinished ones each time", () => {
    const p = story();
    const first = p.data();
    const before = p.gh.calls().length;
    const second = p.data();
    const asked = p.gh.calls().slice(before).join("\n");
    expect(second.prs[1]).toEqual(first.prs[1] as Piece);
    expect(asked).not.toContain("pulls/7/commits");
    expect(asked).not.toContain("runs/1/jobs");
    expect(asked).toContain("pulls/8/commits");
    expect(asked).toContain("runs/2/jobs");
  });

  test("a rate limit in the middle keeps the last data from GitHub, with the crew's new jobs, and says so", () => {
    const p = story();
    const first = p.data();
    p.gh.reply("api repos/{owner}/{repo}/actions/runs/2/jobs?filter=all&per_page=100", "", { exit: 1, stderr: "gh: API rate limit exceeded for user (HTTP 403)" });
    p.job("builder", "feat/open", 50, 60);
    const { prs, old, err } = p.data();
    expect(old).toEqual({ at: first.at, why: "gh: API rate limit exceeded for user (HTTP 403)" });
    expect(err).toContain("rate limit exceeded");
    expect(err).toContain(`Its part is from ${first.at}`);
    expect(prs[1]).toEqual(first.prs[1] as Piece);
    expect(prs[0]?.s.map((s) => s.k)).toEqual(["ci", "build"]);
    p.gh.reply("api repos/{owner}/{repo}/actions/runs/2/jobs?filter=all&per_page=100", [{ jobs: [] }], { exit: 0 });
    expect(p.data().old).toBeUndefined();
  });

  test("a first run that stops half way keeps what it read", () => {
    const p = story();
    p.gh.reply("api repos/{owner}/{repo}/actions/workflows/ci.yml/runs?event=pull_request&per_page=100", "<html>oops", {});
    expect(p.data().old?.at).toBeNull();
    p.runs("ci.yml", []);
    p.data();
    expect(p.gh.calls().filter((c) => c.includes("pulls/7/commits"))).toHaveLength(1);
  });

  test("the reports it read are kept also when it is stopped while GitHub is asked", async () => {
    const p = new Project({ pipeline: { tests: null, deploy: null } });
    p.job("reviewer", "feat/cart", 1, 2, { machine: "pc" });
    const calls = p.ssh(`echo "Status: DONE"; echo "Verdict: FAIL ${sha("a")}"`); // the record keeps only the first line
    const real = readFileSync(join(p.root, "bin", "gh"), "utf8");
    writeFileSync(join(p.root, "bin", "gh"), "#!/usr/bin/env bash\ntouch asked\nexec sleep 20\n");
    const stopped = Bun.spawn([process.execPath, CREW_TS, "pipeline"], { cwd: p.root, env: p.gh.env, stdout: "ignore", stderr: "ignore" });
    const giveUp = Date.now() + 30_000;
    while (!existsSync(join(p.root, "asked")) && Date.now() < giveUp) await Bun.sleep(25);
    stopped.kill("SIGKILL");
    await stopped.exited;
    writeFileSync(join(p.root, "bin", "gh"), real);
    p.pulls({ number: 7, headRefName: "feat/cart" });
    expect(p.data().prs[0]?.s[0]?.v).toBe("fail");
    expect(calls()).toHaveLength(1);
  });

  test("a cache that lacks a part does not matter, also while GitHub does not answer", () => {
    const whole = story();
    whole.data();
    const file = (p: Project): string => join(p.root, ".crew", "pipeline-cache.json");
    const saved = JSON.parse(readFileSync(file(whole), "utf8")) as { github: Record<string, unknown> };
    for (const part of ["pulls", "runs", "deploys", "at", "tested"]) {
      const p = story();
      const { [part]: _, ...github } = saved.github;
      writeFileSync(file(p), JSON.stringify({ ...saved, github }));
      p.gh.reply("pr list", "", { exit: 1, stderr: "no route to host" });
      const { old, prs } = p.data();
      expect({ part, old, pieces: prs.length }).toEqual({ part, old: { at: null, why: "no route to host" }, pieces: 0 });
    }
  });

  test("a cache that cannot be read is made again, and no half-written file is left", () => {
    const p = story();
    writeFileSync(join(p.root, ".crew", "pipeline-cache.json"), "{ half");
    expect(p.data().prs).toHaveLength(2);
    expect(readdirSync(join(p.root, ".crew")).filter((f) => f.includes("cache"))).toEqual(["pipeline-cache.json"]);
  });

  test("a report on another machine is read once, with its cost; a machine that is down is asked once and said, and read later", () => {
    const p = new Project({ pipeline: { tests: null, deploy: null } });
    p.pulls({ number: 7, headRefName: "feat/cart" });
    p.job("reviewer", "feat/cart", 1, 2, { machine: "pc" });
    p.job("reviewer", "feat/cart", 3, 4, { machine: "pc-2" });
    p.job("reviewer", "feat/cart", 5, 6, { machine: "pc-2" });
    p.job("reviewer", "feat/cart", 7, 8, { machine: "pc-2", status: "error" });
    p.job("reviewer", "feat/cart", 9, 10, { machine: "pc", verdict: `Verdict: PASS ${sha("a")}`, costUsd: 0.5 });
    p.job("reviewer", "feat/cart", 11, 12, { machine: "pc", machineTarget: "ssh u@old-address" });
    const answer = `echo "Verdict: FAIL ${sha("a")}"; echo 'Cost: $0.2500' >&2`;
    const calls = p.ssh(`case "$*" in *u@pc-2*) echo "no route" >&2; exit 255;; esac; ${answer}`);
    const seen = (d: Data): unknown => d.prs[0]?.s.map((s) => [s.v, s.c]);
    const first = p.data();
    expect(seen(first)).toEqual([["fail", 0.25], ["", null], ["", null], ["cut off", null], ["pass", 0.5], ["", null]]);
    expect(first.err.match(/pc-2 did not answer/g)).toHaveLength(1);
    p.ssh(answer);
    const before = calls().length;
    expect(seen(p.data())).toEqual([["fail", 0.25], ["fail", 0.25], ["fail", 0.25], ["cut off", null], ["pass", 0.5], ["", null]]);
    expect(calls().join("\n")).not.toContain("old-address");
    expect(calls().length - before).toBe(2);
    p.data();
    expect(calls().length - before).toBe(2);
  });

  test("a job that ended on its machine since is not shown as running", () => {
    const p = new Project({ pipeline: { tests: null, deploy: null } });
    p.pulls({ number: 7, headRefName: "feat/cart" });
    p.job("builder", "feat/cart", 1, null, { machine: "pc" });
    p.ssh('echo "Status: done"');
    expect(p.data().prs[0]?.s[0]?.e).not.toBeNull();
  });
});

describe("a project without all of it", () => {
  test("no GitHub at all: the crew's part, one piece for each branch, and why", () => {
    const p = new Project();
    p.gh.reply("pr list", "", { exit: 1, stderr: "failed to run git\nno git remotes found" });
    p.job("builder", "feat/cart", 1, 9);
    p.job("reviewer", sha("a"), 10, null, { reviewOf: "feat/cart" });
    p.job("builder", "feat/other", 11, 12);
    const { prs, old, err } = p.data();
    expect(old).toEqual({ at: null, why: "no git remotes found" });
    expect(err).toContain("Only the crew's own jobs are shown");
    const cart = prs.find((x) => x.t === "feat/cart");
    expect([cart?.u, cart?.n, cart?.st, cart?.c, cart?.s.map((s) => [s.k, s.e])]).toEqual([null, null, "open", at(1), [["build", at(9)], ["review", null]]]);
    expect(prs.map((x) => [x.t, x.now?.w])).toEqual([["feat/other", undefined], ["feat/cart", "being checked on mac"]]);
  });

  test("no deploy workflow, or one named in crew.json; a setting that cannot be used is refused", () => {
    const p = new Project();
    p.pulls({ number: 7, state: "MERGED", headRefName: "feat/cart", mergedAt: at(5), closedAt: at(5) });
    p.job("builder", "feat/cart", 1, 2);
    p.runs("ci.yml", []);
    p.gh.reply("api repos/{owner}/{repo}/actions/workflows/deploy.yml/runs?status=success&per_page=100", '{"message":"Not Found"}', { exit: 1, stderr: "gh: Not Found (HTTP 404)" });
    const without = p.data();
    expect(without.err).toContain('no workflow "deploy.yml"');
    expect(without.old).toBeUndefined();
    expect(without.prs[0]?.s.map((s) => s.k)).toEqual(["build"]);

    p.settings({ pipeline: { tests: "tests.yaml", deploy: null } });
    p.runs("tests.yaml", [run(1, "feat/cart", 3)]);
    p.runJobs(1, ["pc", 3, 4]);
    const named = p.data();
    expect(named.err).toBe("");
    expect(named.prs[0]?.s.map((s) => s.k)).toEqual(["build", "ci"]);
    for (const pipeline of [{ days: 0 }, { tests: "" }, { deploy: 3 }, [], "ci.yml"]) {
      p.settings({ pipeline });
      const r = p.crew("--json");
      expect({ pipeline, code: r.code, refused: r.err.includes('"code":"CONFIG_INVALID"') }).toEqual({ pipeline, code: 1, refused: true });
    }
  });

  test("data that is too big for one document of an artifact's database is said, before the database refuses it", () => {
    const p = new Project({ pipeline: { tests: null, deploy: null } });
    p.pulls(...Array.from({ length: 300 }, (_, i) => ({ number: i + 1, headRefName: `b${i}`, title: "x".repeat(700) })));
    const { err, prs } = p.data();
    expect(prs).toHaveLength(300);
    expect(err).toMatch(/^The data is 2\d\d KiB, and a document of an artifact's database holds 256\. Set fewer "days"/);
  });

  test("--out writes the data to a file and prints the line; a folder that is not there is refused before anything is asked", () => {
    const p = new Project({ pipeline: { tests: null, deploy: null } });
    p.pulls();
    const refused = p.crew("--out", join(p.root, "none", "x.json"));
    expect(refused.err).toContain("OUT_UNWRITABLE");
    expect(p.gh.calls()).toEqual([]);
    const r = p.crew("--out", join(p.root, "x.json"));
    expect(r.out).toContain("0 open");
    expect((JSON.parse(readFileSync(join(p.root, "x.json"), "utf8")) as Data).prs).toEqual([]);
  });
});
