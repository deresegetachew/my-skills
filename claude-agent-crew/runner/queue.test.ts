import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// `crew queue`, end to end, against a small GitHub that keeps its state in a file: pull requests, their checks, how far
// each is behind, and what happens to them at a given call. With `git` it makes the merges of update-branch in a real
// repository, so that the gates compare real changes.

setDefaultTimeout(120_000);

const CREW_TS = resolve(import.meta.dir, "crew.ts");
const sha = (n: number): string => n.toString(16).padStart(40, "0");
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** name, status, conclusion, minutes ago */
type Checks = Array<[string, string, string, number]>;
interface Pr {
  title: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  head: string;
  base: string;
  checks: Checks;
  behind: number;
  conflict: boolean;
  /** What GitHub says before anybody tries the merge. */
  mergeable: string;
  waived: boolean;
  /** The head that update-branch gives, and how often GitHub is asked before it shows it; -1: never. */
  next: string;
  slow: number;
  /** An update that was asked for and does not show yet. */
  coming: boolean;
  /** How often GitHub's other interface (gh api) still gives the old head after that. */
  restSlow: number;
  files: string[];
}
/** Happens at the `nth` call that starts with `call`: a change of pull requests, a crew command, or the end of the caller. */
interface Happens { call: string; nth?: number; set?: Record<string, Partial<Pr>>; crew?: string[]; kill?: "before" | "after" }
interface World { git: boolean; prs: Record<string, Pr>; failing: string[]; lying: string[]; hanging: string[]; events: Happens[]; seen: Record<string, number> }

const GH = `#!${process.execPath}
import { appendFileSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
const dir = process.env.WORLD, args = process.argv.slice(2), line = args.join(" "), file = dir + "/world.json";
for (;;) try { mkdirSync(dir + "/lock"); break; } catch { Bun.sleepSync(2); } // two commands at once
process.on("exit", () => rmdirSync(dir + "/lock"));
appendFileSync(dir + "/calls.log", line + "\\n");
const w = JSON.parse(readFileSync(file, "utf8"));
const save = () => writeFileSync(file, JSON.stringify(w));
const fail = (text) => { console.error(text); process.exit(1); };
const git = (...a) => { const r = Bun.spawnSync(["git", ...a], { cwd: dir }); return r.exitCode === 0 ? r.stdout.toString().trim() : null; };
let last;
for (const [i, e] of w.events.entries()) {
  if (!line.startsWith(e.call)) continue;
  w.seen[i] = (w.seen[i] ?? 0) + 1;
  if (w.seen[i] !== (e.nth ?? 1)) continue;
  for (const [n, change] of Object.entries(e.set ?? {})) Object.assign(w.prs[n], change);
  if (e.crew) Bun.spawnSync([process.execPath, ${JSON.stringify(CREW_TS)}, "queue", ...e.crew], { cwd: dir });
  if (e.kill === "before") { save(); process.kill(process.ppid, "SIGKILL"); process.exit(1); }
  if (e.kill) last = () => process.kill(process.ppid, "SIGKILL");
}
save();
if (w.failing.some((f) => line.startsWith(f))) fail("gh: it failed");
const say = (v) => console.log(JSON.stringify(v));
const [a, b, n] = args, path = b.replace("repos/{owner}/{repo}/", "");
if (a === "pr") {
  const p = w.prs[n] ?? fail("no pull request " + n);
  if (b === "view") {
    if (p.coming && p.slow-- === 0) { p.old = p.head; p.head = p.next; p.behind = 0; p.coming = false; p.checks = [["build", "COMPLETED", "SKIPPED", 0]]; }
    save();
    say({ number: Number(n), title: p.title, state: p.state, isDraft: p.isDraft, headRefOid: p.head, headRefName: "b" + n, baseRefName: p.base, mergeable: p.mergeable,
      statusCheckRollup: p.checks.map(([name, status, conclusion, ago]) => ({ __typename: "CheckRun", name, workflowName: "CI", status, conclusion, startedAt: new Date(Date.now() - ago * 60000).toISOString() })) });
  }
  if (b === "update-branch") {
    if (p.conflict) fail("X Cannot update PR branch due to conflicts");
    if (w.git) {
      const tree = git("merge-tree", "--write-tree", p.head, "main") ?? fail("GraphQL: merge conflict between base and head (updatePullRequestBranch)");
      p.next = git("commit-tree", tree, "-p", p.head, "-p", "main", "-m", "take main in");
      git("push", "-q", "origin", p.next + ":refs/heads/b" + n);
    }
    p.coming = true;
    save();
  }
  if (b === "ready") { p.isDraft = false; save(); }
} else if (path.startsWith("compare/")) {
  const p = Object.values(w.prs).find((x) => path.startsWith("compare/" + encodeURIComponent(x.base) + "..." + x.head + "?")) ?? fail("gh: Not Found (HTTP 404)");
  say({ behind_by: w.git ? Number(git("rev-list", "--count", p.head + "..main")) : p.behind });
} else if (/^pulls\\/\\d+\\/files/.test(path)) say([w.prs[path.split("/")[1]].files.map((filename) => ({ filename }))]);
else if (/^pulls\\/\\d+$/.test(path)) { const p = w.prs[path.split("/")[1]], late = p.old && p.restSlow-- > 0; save(); say({ head: { sha: late ? p.old : p.head }, base: { ref: "main", sha: git("rev-parse", "main") }, changed_files: p.files.length, labels: p.waived ? [{ name: "review-waived" }] : [] }); }
else if (/comments/.test(path)) say([[{ body: "<!-- crew-waiver gate=review head=" + w.prs[path.split("/")[1]].head + " date=2026-12-24 -->\\nwaived:\\n\\n> go", author_association: "OWNER", user: { login: "me", type: "User" } }]]);
else fail("fake gh: " + line);
last?.();
if (w.hanging.some((f) => line.startsWith(f))) { rmdirSync(dir + "/lock"); Bun.sleepSync(60_000); }
if (w.lying.some((f) => line.startsWith(f))) fail("gh: HTTP 504");
`;

const DRAFT: Checks = [["Draft", "COMPLETED", "SUCCESS", 60], ["build", "COMPLETED", "SKIPPED", 60]];
const RUN = (status: string, conclusion: string, ago = 5): Checks => [["build", status, conclusion, ago]];

class Hub {
  readonly root = realpathSync(mkdtempSync(join(tmpdir(), "crew-queue-")));
  readonly file = join(this.root, ".crew", "queue.json");
  private readonly env: Record<string, string>;

  constructor(prs: Record<number, Partial<Pr> & { reviewed?: boolean }>, settings: object = { queue: { required: ["CI / build"] } }, extra: Record<string, string> = {}) {
    roots.push(this.root);
    mkdirSync(join(this.root, "bin"));
    writeFileSync(join(this.root, "bin", "gh"), GH);
    chmodSync(join(this.root, "bin", "gh"), 0o755);
    this.env = { ...(process.env as Record<string, string>), PATH: `${this.root}/bin:${process.env.PATH ?? ""}`, WORLD: this.root, HOME: this.root, CREW_POLL_MS: "5", CREW_GH_RETRY_MS: "1", CREW_HEAD_WAIT_MS: "3000", ...extra };
    delete this.env.CREW_JOB;
    this.git("init", "-q", "-b", "main");
    for (const [key, value] of [["useConfigOnly", "true"], ["name", "T"], ["email", "t@example.com"]] as const) this.git("config", `user.${key}`, value);
    mkdirSync(join(this.root, ".claude"));
    this.settings(settings);
    mkdirSync(join(this.root, ".crew", "jobs"), { recursive: true });
    const world: World = { git: false, prs: {}, failing: [], lying: [], hanging: [], events: [], seen: {} };
    for (const [n, { reviewed = true, ...pr }] of Object.entries(prs)) {
      const head = sha(100 + Number(n));
      world.prs[n] = { title: `Piece ${n}`, state: "OPEN", isDraft: true, head, base: "main", checks: DRAFT, behind: 0, conflict: false, mergeable: "UNKNOWN", waived: false, next: sha(200 + Number(n)), slow: 0, coming: false, restSlow: 0, files: ["a.ts"], ...pr };
      if (reviewed) this.review(world.prs[n]?.head ?? head);
    }
    this.save(world);
    if (Object.keys(prs).length > 0) {
      mkdirSync(join(this.root, ".crew"), { recursive: true });
      writeFileSync(this.file, JSON.stringify({ list: Object.keys(prs).map((n) => ({ pr: Number(n), why: "", since: new Date().toISOString() })) }));
    }
  }

  git(...args: string[]): string {
    const r = Bun.spawnSync(["git", ...args], { cwd: this.root, stderr: "pipe" });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
    return r.stdout.toString().trim();
  }
  settings(settings: object): void {
    writeFileSync(join(this.root, ".claude", "crew.json"), JSON.stringify({ roles: { reviewer: { worker: "claude" } }, ...settings }));
  }
  review(head: string, verdict = "PASS", more: object = {}): void {
    const id = `reviewer-${head.slice(-8)}`;
    writeFileSync(join(this.root, ".crew", "jobs", `${id}.json`), JSON.stringify({ id, role: "reviewer", remotePath: null, head, headProblem: null, start: "2026-12-20T09:00:00Z", status: "done", resultText: `Verdict: ${verdict} ${head}`, ...more }));
  }
  world(): World { return JSON.parse(readFileSync(join(this.root, "world.json"), "utf8")) as World; }
  save(world: World): void { writeFileSync(join(this.root, "world.json"), JSON.stringify(world)); }
  change(edit: (w: World) => void): this { const w = this.world(); edit(w); this.save(w); return this; }
  set(n: number, change: Partial<Pr>): this { return this.change((w) => { Object.assign(w.prs[n] ?? {}, change); }); }
  happens(...events: Happens[]): this { return this.change((w) => { w.events = events; w.seen = {}; }); }
  pr(n: number): Pr { const p = this.world().prs[n]; if (!p) throw new Error(`no ${n}`); return p; }
  calls(): string[] { return existsSync(join(this.root, "calls.log")) ? readFileSync(join(this.root, "calls.log"), "utf8").trim().split("\n") : []; }
  /** Everything that was changed on GitHub, in order. */
  acts(): string[] { return this.calls().filter((c) => !/^(pr view|api repos)/.test(c)); }
  options(extra: Record<string, string> = {}, cwd = this.root): { cwd: string; env: Record<string, string>; stdout: "pipe"; stderr: "pipe" } { return { cwd, env: { ...this.env, ...extra }, stdout: "pipe", stderr: "pipe" }; }
  queue(...args: string[]): { code: number | null; out: string; said: string; err: { code: string; message: string; fix: string } } {
    const p = Bun.spawnSync([process.execPath, CREW_TS, "queue", ...args], this.options());
    const said = p.stderr.toString();
    const last = said.trim().split("\n").pop() ?? "";
    return { code: p.exitCode, out: p.stdout.toString(), said, err: last.startsWith("{") ? (JSON.parse(last) as { code: string; message: string; fix: string }) : { code: "", message: last, fix: "" } };
  }
  /** The rows of the list: place, pull request, what it waits for, since when, title. */
  rows(): string[] { return this.queue().out.split("\n").filter((l) => /^\d+ +#/.test(l)).map((l) => l.replace(/ {2,}/g, " | ")); }
  listed(): number[] { return (JSON.parse(readFileSync(this.file, "utf8")) as { list: Array<{ pr: number }> }).list.map((e) => e.pr); }
}

describe("crew queue: the list", () => {
  test("add, move and remove; a pull request is there once, and only when it is open", () => {
    const h = new Hub({ 1: {}, 2: {}, 3: {}, 4: { state: "MERGED" } });
    rmSync(h.file);
    expect(h.queue().out).toContain("The list is empty.");
    expect(h.queue("add", "1").out).toBe("#1 is at place 1.\n");
    h.queue("add", "2");
    h.queue("add", "3");
    expect(h.queue("add", "#2").out).toBe("#2 is already in the list, at place 2.\n");
    expect(h.queue("move", "3", "1").out).toBe("#3 is at place 1.\n");
    expect(h.listed()).toEqual([3, 1, 2]);
    expect(h.queue("add", "4").err.code).toBe("PR_NOT_OPEN");
    expect(h.queue("remove", "1").out).toBe("#1 is out of the list. Nothing was changed on GitHub.\n");
    for (const [args, code] of [[["remove", "1"], "NOT_IN_QUEUE"], [["move", "2", "0"], "INVALID_PLACE"], [["add", "x"], "INVALID_PR"], [["jump"], "UNKNOWN_ARGUMENT"], [["add", "9"], "GH_FAILED"]] as const) expect(h.queue(...args).err.code).toBe(code);
    expect(h.listed()).toEqual([3, 2]);
    expect(h.acts()).toEqual([]);
  });

  test("says for each what it waits for or is, and drops what was merged or closed", () => {
    const h = new Hub({
      1: { isDraft: false, checks: RUN("IN_PROGRESS", "", 12) }, 2: { isDraft: false, checks: RUN("COMPLETED", "FAILURE") }, 3: { isDraft: false, checks: RUN("COMPLETED", "SUCCESS") },
      4: {}, 5: { reviewed: false }, 6: { checks: RUN("COMPLETED", "SUCCESS") }, 7: { checks: RUN("IN_PROGRESS", "") }, 8: { state: "MERGED" }, 9: { state: "CLOSED" }, 10: { checks: [["Draft", "IN_PROGRESS", "", 1]] },
    });
    const r = h.queue();
    expect(r.code).toBe(0);
    expect(r.out).toContain("#8 is merged and left the list.");
    expect(r.out).toContain("#9 is closed and left the list.");
    const rows = h.rows();
    expect(rows).toHaveLength(8);
    for (const [i, words] of ["1 | #1 | in test | 12 min | Piece 1", "2 | #2 | a test failed or was stopped | ", "#3 | passed its tests, can be merged", "#4 | a free place", "#5 | a passed code review (REVIEW_MISSING)", "#6 | tested on this head, still a draft", "#7 | its tests already run, and it is a draft", "#10 | a run of its head still goes, and it is a draft"].entries()) expect(rows[i]).toContain(words);
    expect(r.out).toContain("In test: 1 of 2 (#1).");
    expect(h.acts()).toEqual([]);
  });

  test("since when is kept from one look to the next, and starts again when it waits for something else", () => {
    const h = new Hub({ 1: { reviewed: false } });
    h.queue();
    writeFileSync(h.file, readFileSync(h.file, "utf8").replace(/"since": "[^"]+"/, `"since": "${new Date(Date.now() - 3 * 3_600_000).toISOString()}"`));
    expect(h.rows()[0]).toContain("| 3.0 h |");
    h.review(sha(101));
    expect(h.rows()[0]).toContain("| a free place | under 1 min |");
  });

  test("one that GitHub's lists do not show is asked for by its number; one that cannot be read stops no other and is not dropped", () => {
    const h = new Hub({ 1: {}, 2: {}, 3: {} }).change((w) => { w.failing = ["pr list", "api graphql", "pr view 2 "]; });
    const r = h.queue();
    expect(r.code).toBe(0);
    expect(r.said).toContain("reading pull request 2");
    expect(r.out).toMatch(/2 +#2 +GitHub did not answer/);
    expect(h.listed()).toEqual([1, 2, 3]);
    expect(h.queue("next").out).toContain("In test: 2 of 2 (#1, #3).");
    expect(h.acts()).toEqual(["pr ready 1", "pr ready 3"]);
  });
});

describe("crew queue: what counts as in test", () => {
  const MIN: Checks = [["test (1)", "COMPLETED", "SUCCESS", 9], ["build", "COMPLETED", "SUCCESS", 3]];
  const cases: Array<[string, Partial<Pr>, boolean]> = [
    ["the required check runs", { isDraft: false, checks: RUN("QUEUED", "") }, true],
    ["the required one passed, another still runs", { isDraft: false, checks: [...MIN, ["e2e", "IN_PROGRESS", "", 2]] }, true],
    ["one job passed, and the required one is not there yet", { isDraft: false, checks: [["test (1)", "COMPLETED", "SUCCESS", 2]] }, true],
    ["made ready by hand a moment ago: only what the draft's run left is there", { isDraft: false, checks: DRAFT }, true],
    ["everything passed", { isDraft: false, checks: MIN }, false],
    ["passed, and a later run skipped the same check", { isDraft: false, checks: [...MIN, ["build", "COMPLETED", "SKIPPED", 1]] }, false],
    ["a test failed, so the required one was skipped", { isDraft: false, checks: [["test (1)", "COMPLETED", "FAILURE", 2], ["build", "COMPLETED", "SKIPPED", 1]] }, false],
    ["a draft", { checks: DRAFT }, false],
  ];
  for (const [what, pr, counts] of cases) {
    test(`${what}: ${counts ? "yes" : "no"}`, () => {
      const h = new Hub({ 1: { ...pr, reviewed: false }, 2: {} }, { queue: { required: ["build"], inTest: 1 } });
      const r = h.queue("next");
      expect(r.out).toContain(`In test: 1 of 1 (#${counts ? 1 : 2}).`);
      expect(h.acts()).toEqual(counts ? [] : ["pr ready 2"]);
    });
  }

  test("a draft whose tests really ran on this head is not started again, also when a later skipped check has the same name", () => {
    for (const conclusion of ["SUCCESS", "FAILURE"]) {
      const h = new Hub({ 1: { behind: 1, checks: [["build", "COMPLETED", conclusion, 9], ["build", "COMPLETED", "SKIPPED", 1]] } });
      expect(h.queue("next").out).toContain(conclusion === "SUCCESS" ? "#1 stays: tested on this head, still a draft." : "#1 stays: CI / build failed on this head, and it is a draft.");
      expect(h.acts()).toEqual([]);
    }
  });

  test("the draft's quick run may still go when it is made ready; that `ready` stops it is no failure of the real test", () => {
    const quick = (status: string, conclusion: string): Checks => [["Draft", status, conclusion, 1], ["build", "COMPLETED", "SKIPPED", 1]];
    const h = new Hub({ 1: {} }).happens({ call: "pr view 1", nth: 3, set: { 1: { checks: quick("IN_PROGRESS", "") } } }, { call: "pr ready 1", set: { 1: { checks: quick("COMPLETED", "CANCELLED") } } });
    expect(h.queue("next").out).toContain("In test: 1 of 2 (#1).");
    expect(h.rows()[0]).toContain('in test, "CI / build" has not started');
  });

  test("a draft whose quick check failed is named and not put in, also when it fails while the reviews are read", () => {
    const checks: Checks = [["Draft", "COMPLETED", "FAILURE", 1], ["build", "COMPLETED", "SKIPPED", 1]];
    for (const h of [new Hub({ 1: { checks } }), new Hub({ 1: {} }).happens({ call: "pr view 1", nth: 3, set: { 1: { checks } } })]) {
      expect(h.queue("next").out).toContain("#1 stays: CI / Draft failed on this head, and it is a draft.");
      expect(h.acts()).toEqual([]);
    }
  });

  test("one that was in test when last seen still counts while GitHub does not answer for it", () => {
    const h = new Hub({ 1: { isDraft: false, checks: RUN("IN_PROGRESS", "") }, 2: {} }, { queue: { required: ["build"], inTest: 1 } });
    h.queue();
    h.change((w) => { w.failing = ["pr view 1 "]; });
    expect(h.queue("next").out).toContain("In test: 1 of 1 (#1).");
    expect(h.acts()).toEqual([]);
    expect(h.rows()[0]).toContain("GitHub did not answer, in test when last seen");
  });
});

describe("crew queue next: into test", () => {
  test("takes the next ones to the agreed number, in order, and says what the others lack", () => {
    const h = new Hub({ 1: { reviewed: false }, 2: {}, 3: { files: ["cart.css"] }, 4: {}, 5: {} }, { queue: { required: ["CI / build"] }, design: { screens: ["*.css"], designs: "design/" } });
    const r = h.queue("next");
    expect(r.code).toBe(0);
    expect(h.acts()).toEqual(["pr ready 2", "pr ready 4"]);
    expect(r.out).toContain("#1 stays: Pull request 1 needs a passed code review");
    expect(r.out).toContain("#2 is in test now.");
    expect(r.out).toContain("#3 stays: Pull request 3 changes 1 screen file(s) (cart.css)");
    expect(r.out).not.toContain("Nothing was merged");
    expect(r.out).toContain("In test: 2 of 2 (#2, #4).");
    expect(h.queue("next").out).toContain("In test: 2 of 2 (#2, #4).");
    expect(h.acts()).toHaveLength(2);
    expect(h.listed()).toEqual([1, 2, 3, 4, 5]);
  });

  test("a draft behind its base gets it taken in, whatever the base is called, and only its new head is judged", () => {
    const h = new Hub({ 1: { behind: 3, slow: 2, base: "release/2" }, 2: { behind: 1 } });
    h.review(sha(201));
    const r = h.queue("next");
    expect(h.acts()).toEqual(["pr update-branch 1", "pr ready 1", "pr update-branch 2"]);
    expect(r.out).toContain(`#1: release/2 was taken in, its head is now ${sha(201)}.`);
    expect(r.out).toContain("#1 is in test now.");
    expect(r.out).toMatch(new RegExp(`#2 stays: Pull request 2 needs a passed code review.*${sha(202)}`));
  });

  test("an earlier PASS counts after main was taken in; where main touched the same place a recheck is due, with both heads", () => {
    const h = new Hub({ 1: {}, 2: {} });
    h.git("init", "-q", "--bare", "-b", "main", join(h.root, "origin.git"));
    h.git("remote", "add", "origin", join(h.root, "origin.git"));
    writeFileSync(join(h.root, ".git", "info", "exclude"), "/*\n!/one\n!/two\n");
    const commit = (files: Record<string, string>): string => {
      for (const [file, text] of Object.entries(files)) {
        mkdirSync(join(h.root, file, ".."), { recursive: true });
        writeFileSync(join(h.root, file), text);
      }
      h.git("add", "one", "two");
      h.git("commit", "-qm", "work");
      return h.git("rev-parse", "HEAD");
    };
    const start = commit({ "one/a.ts": "a\n", "one/b.ts": "b\n", "two/a.ts": "a\n", "two/b.ts": "b\n" });
    for (const [n, folder] of [[1, "one"], [2, "two"]] as const) {
      h.git("checkout", "-qB", `b${n}`, start);
      const head = commit({ [`${folder}/a.ts`]: "changed\n" });
      h.git("push", "-q", "origin", `b${n}`);
      h.review(head, "PASS", { size: { lines: 2, limit: 400, base: "origin/main", from: start } });
      h.set(n, { head });
    }
    h.git("checkout", "-q", "main");
    commit({ "one/b.ts": "main\n" });
    h.git("push", "-q", "origin", "main");
    h.change((w) => { w.git = true; });
    const [one, two] = [h.pr(1).head, h.pr(2).head];
    const r = h.queue("next");
    expect(h.acts()).toEqual(["pr update-branch 1", "pr update-branch 2", "pr ready 2"]);
    expect(r.out).toContain(`A recheck of where they meet is enough. For its brief: reviewed ${one}, now ${h.pr(1).head}`);
    expect(r.out).toMatch(new RegExp(`#2 is in test now. The code review reviewer-${two.slice(-8)} says PASS for ${two}.`));
    expect(h.rows()[0]).toContain("1 | #1 | a short recheck, code review (REVIEW_MISSING)");
    h.review(h.pr(1).head); // the recheck
    h.queue("next");
    expect(h.acts().slice(3)).toEqual(["pr ready 1"]);
  });

  test("the branch of a draft without a PASS, or with a FAIL, is never touched, however often `next` comes by", () => {
    const h = new Hub({ 1: { behind: 2, reviewed: false }, 2: { behind: 2, reviewed: false }, 3: { behind: 2, files: ["cart.css"] } }, { queue: { required: ["build"] }, design: { screens: ["*.css"], designs: "design/" } });
    h.review(sha(102), "FAIL");
    for (let round = 0; round < 3; round++) expect(h.queue("next").out).toContain("#2 stays: The code review reviewer-00000066 says FAIL");
    expect(h.acts()).toEqual([]);
  });

  test("a waived head goes in as it is, because an update would end its waiver; one that conflicts is not touched either", () => {
    const h = new Hub({ 1: { behind: 2, reviewed: false, waived: true }, 2: { behind: 1, reviewed: false, waived: true, mergeable: "CONFLICTING" } });
    const r = h.queue("next");
    expect(r.out).toMatch(/#1 is in test now\. .*WAIVED.* It went in as it is, 2 commits behind main: its waiver counts for this head only\./);
    expect(r.out).toContain("#2 stays: it conflicts with main: take main in by hand.");
    expect(h.acts()).toEqual(["pr ready 1"]);
  });

  test("a busy main keeps nobody out: after one update a PASS of its own is enough, also when `next` did not see the update arrive", () => {
    for (const slow of [0, -1]) {
      const h = new Hub({ 1: { behind: 1, slow } });
      expect(h.queue("next").out).toContain("#1 stays: ");
      h.set(1, { head: sha(201), behind: 1, next: sha(301), slow: 0, coming: false }).review(sha(201)); // reviewed, and main moved on again
      expect(h.queue("next").out).toContain("#1 is in test now. It went in as it is, 1 commit behind main: it was updated once and has a PASS of its own since.");
      expect(h.acts()).toEqual(["pr update-branch 1", "pr ready 1"]);
    }
    const pushed = new Hub({ 1: { behind: 1 } });
    pushed.queue("next");
    pushed.set(1, { head: sha(999), behind: 1, next: sha(301) }).review(sha(999)); // a fix by its builder: a head that never had the update
    pushed.queue("next");
    expect(pushed.acts()).toEqual(["pr update-branch 1", "pr update-branch 1"]);
  });

  test("waits until both of GitHub's interfaces know the new head, also when `gh` gave up on the update", () => {
    const settings = { queue: { required: ["build"] }, design: { screens: ["*.css"], designs: "design/" } }; // the design gate asks the other one
    const late = new Hub({ 1: { behind: 1, restSlow: 3 } }, settings);
    late.review(sha(201));
    expect(late.queue("next").out).toContain("#1 is in test now.");
    const hung = new Hub({ 1: { behind: 1, slow: 3 } }, settings, { CREW_GH_TIMEOUT_MS: "4000", CREW_HEAD_WAIT_MS: "10000" }).change((w) => { w.hanging = ["pr update-branch"]; });
    hung.review(sha(201));
    expect(hung.queue("next").out).toContain("#1 is in test now.");
  });

  test("one that conflicts, whose branch is gone or whose new head does not come keeps its place, and the next one is taken", () => {
    const h = new Hub({ 1: { behind: 1, conflict: true }, 2: { behind: 1, slow: -1 }, 3: { behind: 1 }, 4: {} }).change((w) => { w.failing = ["pr update-branch 3"]; });
    const r = h.queue("next");
    expect(r.out).toContain("#1 stays: it conflicts with main: take main in by hand.");
    expect(r.out).toContain("#2 stays: GitHub has not shown the head with main taken in yet; run `next` again.");
    expect(r.out).toContain("#3 stays: `gh pr update-branch 3` failed: gh: it failed.");
    expect(h.acts()).toEqual(["pr update-branch 1", "pr update-branch 2", "pr update-branch 3", "pr ready 4"]);
    expect(h.listed()).toEqual([1, 2, 3, 4]);
    expect(h.rows()).toHaveLength(4);
  });

  test("a head that is pushed at any moment before `ready` never goes in", () => {
    const first = new Hub({ 1: { behind: 1 } });
    first.review(sha(201));
    first.queue("next");
    const calls = first.calls();
    expect(calls.at(-2)).toStartWith("pr ready 1");
    const update = calls.indexOf("pr update-branch 1") + 1;
    expect(update).toBeGreaterThan(1);
    for (let nth = 1; nth < calls.length - 1; nth++) {
      const h = new Hub({ 1: { behind: 1 } });
      h.review(sha(201));
      h.happens({ call: "", nth, set: { 1: { head: sha(999), next: sha(998) } } });
      const r = h.queue("next");
      expect({ at: calls[nth - 1], acts: h.acts().filter((c) => c !== "pr update-branch 1") }).toEqual({ at: calls[nth - 1], acts: [] });
      expect(r.out).toContain("#1 stays: ");
      if (nth < update) expect(h.acts()).toEqual([]); // nor is its branch touched
    }
  });

  test("a head pushed while GitHub makes it ready is said, with what to do", () => {
    const r = new Hub({ 1: {} }).happens({ call: "pr ready 1", set: { 1: { head: sha(999) } } }).queue("next");
    expect(r.out).toContain(`Look at #1: ${sha(999)} was pushed at that very moment, and nobody reviewed it. Stop its test with \`gh pr ready --undo 1\`.`);
  });

  test("merged, closed or made ready by hand while `next` reads: nothing is done to it", () => {
    for (const set of [{ state: "MERGED" }, { state: "CLOSED" }, { isDraft: false }] as const) {
      const h = new Hub({ 1: {} }).happens({ call: "pr view 1", nth: 3, set: { 1: set } });
      expect(h.queue("next").out).toContain("#1 stays: it changed a moment ago");
      expect(h.acts()).toEqual([]);
    }
  });

  test("one that was made ready by hand meanwhile takes its place", () => {
    const h = new Hub({ 1: {}, 2: {} }, { queue: { required: ["build"], inTest: 1 } }).happens({ call: "pr view 2", nth: 2, set: { 2: { isDraft: false } } });
    expect(h.queue("next").out).toContain("In test: 1 of 1 (#2).");
    expect(h.acts()).toEqual([]);
  });

  test("taken off the list while `next` is at it: it notices before `ready`, and goes on", () => {
    for (const nth of [2, 3]) {
      const h = new Hub({ 1: {}, 2: {} }).happens({ call: "pr view 1", nth, crew: ["remove", "1"] });
      const r = h.queue("next");
      expect(r.out).toContain("#1 stays: it was taken off the list a moment ago.");
      expect(h.acts()).toEqual(["pr ready 2"]);
      expect(h.listed()).toEqual([2]);
    }
    // Before its turn, and while its reviews are read: its branch is not touched.
    for (const call of ["pr ready 2", "api repos/{owner}/{repo}/compare/main..." + sha(101)]) {
      const h = new Hub({ 2: {}, 1: { behind: 1 } }).happens({ call, crew: ["remove", "1"] });
      writeFileSync(h.file, JSON.stringify({ list: [2, 1].map((pr) => ({ pr, why: "", since: new Date().toISOString() })) }));
      expect(h.queue("next").out).toContain("#1 stays: it was taken off the list a moment ago.");
      expect(h.acts()).toEqual(["pr ready 2"]);
    }
  });

  test("`gh` that answers with an error although GitHub did it is not believed, neither for the update nor for ready", () => {
    const h = new Hub({ 1: { behind: 1 } }).change((w) => { w.lying = ["pr ready", "pr update-branch"]; });
    h.review(sha(201));
    expect(h.queue("next").out).toContain("#1 is in test now.");
    const not = new Hub({ 1: {}, 2: {}, 3: {} }).change((w) => { w.failing = ["pr ready 1"]; });
    const r = not.queue("next");
    expect(r.out).toContain("#1 stays: `gh pr ready 1` did not make it ready: gh: it failed.");
    expect(r.out).toContain("In test: 2 of 2 (#2, #3).");
  });
});

describe("crew queue: two at once, and stopped ones", () => {
  test("a second `next` does nothing while the first is at work; the list can still be changed", async () => {
    const h = new Hub({ 1: { behind: 1, slow: 100_000 }, 2: {} });
    const first = Bun.spawn([process.execPath, CREW_TS, "queue", "next"], h.options({ CREW_HEAD_WAIT_MS: "6000" }));
    for (let n = 0; n < 500 && h.acts().length === 0; n++) await Bun.sleep(20);
    const second = h.queue("next");
    expect(second.err.code).toBe("QUEUE_BUSY");
    expect(second.err.message).toContain(String(first.pid));
    expect(h.queue("move", "2", "1").code).toBe(0);
    await first.exited;
    expect(h.acts()).toEqual(["pr update-branch 1", "pr ready 2"]);
  });

  test("what a dead process holds is free, also when another process has its number now", () => {
    const dead = Bun.spawnSync(["true"]).pid;
    const ps = Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(process.pid)], { env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
    const mine = Date.parse(`${ps.stdout.toString().trim()} UTC`) / 1000;
    expect(mine).toBeGreaterThan(0);
    for (const [next, busy] of [[{ pid: dead, started: mine }, false], [{ pid: process.pid, started: mine - 3600 }, false], [{ pid: process.pid, started: mine }, true]] as const) {
      const h = new Hub({ 1: {} });
      writeFileSync(h.file, JSON.stringify({ ...(JSON.parse(readFileSync(h.file, "utf8")) as object), next }));
      expect(h.queue("next").err.code).toBe(busy ? "QUEUE_BUSY" : "");
      expect(h.acts()).toEqual(busy ? [] : ["pr ready 1"]);
      const lock = join(h.root, ".crew", "queue.lock");
      mkdirSync(lock);
      writeFileSync(join(lock, "owner"), `${next.pid}-abcd-${next.started}`);
      expect(h.queue("move", "1", "1").err.code).toBe(busy ? "LOCK_TIMEOUT" : "");
    }
  });

  test("killed at any call, before or after GitHub did it: the list is whole, says the truth, and the next one finishes", () => {
    const start = (): Hub => { const h = new Hub({ 1: { behind: 1 }, 2: { reviewed: false } }); h.review(sha(201)); return h; };
    const whole = start();
    whole.queue("next");
    const calls = whole.calls().length;
    expect(calls).toBeGreaterThan(8);
    for (let nth = 1; nth <= calls; nth++) {
      for (const kill of ["before", "after"] as const) {
        const h = start().happens({ call: "", nth, kill });
        expect(h.queue("next").code).not.toBe(0);
        h.happens();
        expect(h.listed()).toEqual([1, 2]);
        expect(h.rows()[0]).toContain(h.pr(1).isDraft ? "| #1 | " : "| #1 | in test");
        expect(h.queue("next").out).toContain("In test: 1 of 2 (#1).");
        expect(h.pr(1)).toMatchObject({ state: "OPEN", isDraft: false, head: sha(201) });
        expect(h.acts().filter((c) => !/^pr (update-branch|ready) 1$/.test(c))).toEqual([]);
      }
    }
  });
});

describe("crew queue: settings and safety", () => {
  test("which check must pass comes from crew.json, and has to be there", () => {
    const h = new Hub({ 1: {} }, {});
    for (const args of [[], ["next"]]) {
      const { err } = h.queue(...args);
      expect(err.code).toBe("QUEUE_SETTINGS");
      expect(err.fix).toContain('"queue": { "required": ["CI / build"], "inTest": 2 }');
    }
    for (const queue of [{ required: [] }, { required: "build" }, { required: ["build"], inTest: 0 }, []]) {
      h.settings({ queue });
      expect(h.queue().err.code).toBe("CONFIG_INVALID");
    }
    expect(h.acts()).toEqual([]);
  });

  test("a job may look, at the list of the folder it was started from, and changes nothing", () => {
    const h = new Hub({ 1: {}, 2: { state: "MERGED" } });
    h.git("commit", "-q", "--allow-empty", "-m", "start");
    const folder = join(h.root, ".crew", "worktrees", "b1");
    h.git("worktree", "add", "-q", "--detach", folder);
    const before = readFileSync(h.file, "utf8");
    for (const options of [h.options({ CREW_JOB: "builder-1" }), h.options({}, folder)]) {
      const run = (...args: string[]): { stdout: Buffer; stderr: Buffer } => Bun.spawnSync([process.execPath, CREW_TS, "queue", ...args], options);
      for (const args of [["next"], ["add", "1"], ["move", "1", "1"], ["remove", "1"]]) expect(run(...args).stderr.toString()).toContain("QUEUE_NOT_ALLOWED");
      const looked = run();
      expect(looked.stderr.toString()).toBe("");
      expect(looked.stdout.toString()).toMatch(/1 +#1 +a free place/);
    }
    expect(readFileSync(h.file, "utf8")).toBe(before);
    expect(existsSync(join(folder, ".crew"))).toBe(false);
    expect(h.acts()).toEqual([]);
  });

  test("a list that cannot be read is not thrown away", () => {
    const h = new Hub({ 1: {} });
    writeFileSync(h.file, "[{ half");
    for (const args of [["add", "1"], ["next"], []]) expect(h.queue(...args).err.code).toBe("QUEUE_UNREADABLE");
    expect(readFileSync(h.file, "utf8")).toBe("[{ half");
  });
});
