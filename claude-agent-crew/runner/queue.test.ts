import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// `crew queue`, end to end, against a small GitHub that keeps its state in a file: pull requests, their checks, the head
// of main, and the merge commit it would test, which is made anew only on a push or a reopen.

setDefaultTimeout(60_000);

const CREW_TS = resolve(import.meta.dir, "crew.ts");
const sha = (n: number): string => n.toString(16).padStart(40, "0");
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Pr {
  title: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  head: string;
  /** name, status, conclusion, minutes ago */
  checks: Array<[string, string, string, number]>;
  /** The main its merge commit is of, and the head. */
  merge: [string, string] | null;
  /** How often GitHub is asked after a reopen before the new merge commit is there; -1: never. */
  slow: number;
  conflict: boolean;
  files: string[];
}
interface World { main: string; prs: Record<string, Pr>; failing: string[]; waiting: Record<string, number> }

const GH = `#!${process.execPath}
import { appendFileSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
const dir = process.env.WORLD, args = process.argv.slice(2), file = dir + "/world.json";
appendFileSync(dir + "/calls.log", args.join(" ") + "\\n");
for (;;) try { mkdirSync(dir + "/lock"); break; } catch { Bun.sleepSync(2); } // two commands at once
process.on("exit", () => rmdirSync(dir + "/lock"));
const w = JSON.parse(readFileSync(file, "utf8"));
const save = () => writeFileSync(file, JSON.stringify(w));
const fail = (text) => { console.error(text); process.exit(1); };
if (w.failing.some((f) => args.join(" ").startsWith(f))) fail("gh: it failed");
const view = (n) => { const p = w.prs[n]; return { number: Number(n), title: p.title, state: p.state, isDraft: p.isDraft, headRefOid: p.head, headRefName: "b" + n, baseRefName: "main",
  statusCheckRollup: p.checks.map(([name, status, conclusion, ago]) => ({ __typename: "CheckRun", name, workflowName: "CI", status, conclusion, startedAt: new Date(Date.now() - ago * 60000).toISOString() })) }; };
const say = (v) => console.log(JSON.stringify(v));
const [a, b, n] = args, path = b.replace("repos/{owner}/{repo}/", "");
if (a === "pr" && b === "list") say(Object.keys(w.prs).filter((k) => w.prs[k].state === "OPEN").map(view));
else if (a === "pr") {
  const p = w.prs[n] ?? fail("no pull request " + n);
  if (b === "view") say(view(n));
  if (b === "ready") { if (!p.isDraft) fail("not a draft"); p.isDraft = false; p.checks = [["build", "QUEUED", "", 0]]; save(); }
  if (b === "close") { p.state = "CLOSED"; save(); }
  if (b === "reopen") { p.state = "OPEN"; w.waiting[n] = p.slow; save(); }
} else if (path === "branches/main") say({ commit: { sha: w.main } });
else if (/^commits\\/refs\\/pull\\//.test(path)) {
  const k = path.split("/")[3], p = w.prs[k];
  if (k in w.waiting && !p.conflict && w.waiting[k]-- === 0) { p.merge = [w.main, p.head]; delete w.waiting[k]; }
  save();
  if (!p.merge) fail("gh: Not Found (HTTP 404)");
  say({ sha: "f".repeat(40), parents: p.merge.map((sha) => ({ sha })) });
} else if (/^pulls\\/\\d+\\/files/.test(path)) say([w.prs[path.split("/")[1]].files.map((filename) => ({ filename }))]);
else if (/^pulls\\/\\d+$/.test(path)) { const p = w.prs[path.split("/")[1]]; say({ head: { sha: p.head }, base: { ref: "main" }, changed_files: p.files.length, labels: [], mergeable: !p.conflict }); }
else if (/comments/.test(path)) say([[]]);
else fail("fake gh: " + args.join(" "));
`;

class Hub {
  readonly root = realpathSync(mkdtempSync(join(tmpdir(), "crew-queue-")));
  private readonly env: Record<string, string>;

  constructor(prs: Record<number, Partial<Pr> & { reviewed?: boolean }>, settings: object = { queue: { required: ["CI / build"] } }) {
    roots.push(this.root);
    mkdirSync(join(this.root, "bin"));
    writeFileSync(join(this.root, "bin", "gh"), GH);
    chmodSync(join(this.root, "bin", "gh"), 0o755);
    this.env = { ...(process.env as Record<string, string>), PATH: `${this.root}/bin:${process.env.PATH ?? ""}`, WORLD: this.root, HOME: this.root, CREW_POLL_MS: "5", CREW_GH_RETRY_MS: "1", CREW_MERGE_REF_MS: "1500", CREW_JOB: "" };
    Bun.spawnSync(["git", "init", "-q", "-b", "main"], { cwd: this.root });
    mkdirSync(join(this.root, ".claude"));
    this.settings(settings);
    mkdirSync(join(this.root, ".crew", "jobs"), { recursive: true });
    const world: World = { main: sha(1), prs: {}, failing: [], waiting: {} };
    for (const [n, { reviewed = true, ...pr }] of Object.entries(prs)) {
      const head = pr.head ?? sha(100 + Number(n));
      world.prs[n] = { title: `Piece ${n}`, state: "OPEN", isDraft: true, head, checks: [["Draft", "COMPLETED", "SUCCESS", 60], ["build", "COMPLETED", "SKIPPED", 60]], merge: [sha(1), head], slow: 1, conflict: false, files: ["a.ts"], ...pr };
      if (reviewed) this.review(head);
    }
    this.save(world);
  }

  settings(settings: object): void {
    writeFileSync(join(this.root, ".claude", "crew.json"), JSON.stringify({ roles: { reviewer: { worker: "claude" } }, ...settings }));
  }
  review(head: string, verdict = "PASS", role = "reviewer"): void {
    const id = `${role}-${head.slice(-6)}`;
    writeFileSync(join(this.root, ".crew", "jobs", `${id}.json`), JSON.stringify({ id, role, remotePath: null, head, headProblem: null, start: "2026-12-20T09:00:00Z", status: "done", resultText: `Verdict: ${verdict} ${head}` }));
  }
  world(): World { return JSON.parse(readFileSync(join(this.root, "world.json"), "utf8")) as World; }
  save(world: World): void { writeFileSync(join(this.root, "world.json"), JSON.stringify(world)); }
  change(edit: (w: World) => void): void { const w = this.world(); edit(w); this.save(w); }
  calls(): string[] { return existsSync(join(this.root, "calls.log")) ? readFileSync(join(this.root, "calls.log"), "utf8").trim().split("\n") : []; }
  /** What was done to pull requests, in order. */
  acts(): string[] { return this.calls().filter((c) => /^pr (ready|close|reopen)/.test(c)); }
  options(extra: Record<string, string> = {}): { cwd: string; env: Record<string, string>; stdout: "pipe"; stderr: "pipe" } { return { cwd: this.root, env: { ...this.env, ...extra }, stdout: "pipe", stderr: "pipe" }; }
  queue(...args: string[]): { code: number; out: string; err: { code: string; message: string; fix: string } } {
    const p = Bun.spawnSync([process.execPath, CREW_TS, "queue", ...args], this.options());
    const last = p.stderr.toString().trim().split("\n").pop() ?? "";
    return { code: p.exitCode ?? 1, out: p.stdout.toString(), err: last.startsWith("{") ? (JSON.parse(last) as { code: string; message: string; fix: string }) : { code: "", message: last, fix: "" } };
  }
  add(...prs: number[]): void { for (const n of prs) expect(this.queue("add", String(n)).code).toBe(0); }
  /** The rows of the list: place, pull request, what it waits for. */
  rows(): string[] { return this.queue().out.split("\n").filter((l) => /^\d+ +#/.test(l)).map((l) => l.replace(/ {2,}/g, " | ")); }
}

const RUN = (status: string, conclusion: string, ago = 5): Pr["checks"] => [["build", status, conclusion, ago]];

describe("crew queue: the list", () => {
  test("add, move and remove; a pull request is there once, and only when it is open", () => {
    const h = new Hub({ 1: {}, 2: {}, 3: {}, 4: { state: "MERGED" } });
    expect(h.queue("add", "1").out).toBe("#1 is at place 1.\n");
    h.add(2, 3);
    expect(h.queue("add", "#2").out).toBe("#2 is already in the list, at place 2.\n");
    expect(h.queue("move", "3", "1").out).toBe("#3 is at place 1.\n");
    expect(h.rows().map((r) => r.split(" | ")[1])).toEqual(["#3", "#1", "#2"]);
    expect(h.queue("add", "4").err.code).toBe("PR_NOT_OPEN");
    expect(h.queue("add", "9").code).not.toBe(0);
    expect(h.queue("remove", "1").out).toBe("#1 is out of the list. Nothing was changed on GitHub.\n");
    expect(h.queue("remove", "1").err.code).toBe("NOT_IN_QUEUE");
    expect(h.queue("move", "2", "0").err.code).toBe("INVALID_PLACE");
    expect(h.queue("add", "x").err.code).toBe("INVALID_PR");
    expect(h.queue("jump").err.code).toBe("UNKNOWN_ARGUMENT");
    expect(h.rows().map((r) => r.split(" | ")[1])).toEqual(["#3", "#2"]);
    expect(h.acts()).toEqual([]);
  });

  test("the list says for each what it waits for and since when, and drops what was merged", () => {
    const h = new Hub({
      1: { isDraft: false, checks: RUN("IN_PROGRESS", "", 12) }, 2: { isDraft: false, checks: RUN("COMPLETED", "FAILURE", 90) }, 3: { isDraft: false, checks: RUN("COMPLETED", "SUCCESS") },
      4: {}, 5: { reviewed: false }, 6: { checks: RUN("COMPLETED", "SUCCESS") }, 7: { isDraft: false }, 8: {},
    });
    h.add(1, 2, 3, 4, 5, 6, 7, 8);
    h.change((w) => { if (w.prs["8"]) w.prs["8"].state = "MERGED"; });
    const r = h.queue();
    expect(r.code).toBe(0);
    expect(r.out).toContain("#8 is merged or closed and left the list.");
    const rows = h.rows();
    for (const [i, words] of ["#1 | in test | 12 min | Piece 1", "#2 | a test failed or was stopped | 90 min", "#3 | passed its tests, can be merged", "#4 | a place", "#5 | a passed code review (REVIEW_MISSING)", "#6 | tested on this head, still a draft", "#7 | a real run: it is ready, but none is on this head"].entries()) expect(rows[i]).toContain(words);
    expect(r.out).toContain("In test: 1 of 2 (#1).");
    expect(h.acts()).toEqual([]);
  });

  test("since when is kept from one look to the next, and starts again when it waits for something else", () => {
    const h = new Hub({ 1: { reviewed: false } });
    h.add(1);
    h.queue();
    const file = join(h.root, ".crew", "queue.json");
    const list = JSON.parse(readFileSync(file, "utf8")) as Array<{ since: string }>;
    writeFileSync(file, JSON.stringify(list.map((e) => ({ ...e, since: new Date(Date.now() - 3 * 3_600_000).toISOString() }))));
    expect(h.rows()[0]).toContain("| 3.0 h |");
    h.review(sha(101));
    expect(h.rows()[0]).toContain("| a place | under 1 min |");
  });
});

describe("crew queue next: into test", () => {
  test("takes the next ones to the agreed number, in order, and says what the others lack", () => {
    const h = new Hub({ 1: { reviewed: false }, 2: {}, 3: { files: ["cart.css"] }, 4: {}, 5: {} }, { queue: { required: ["CI / build"] }, design: { screens: ["*.css"], designs: "design/" } });
    h.add(1, 2, 3, 4, 5);
    const r = h.queue("next");
    expect(r.code).toBe(0);
    expect(h.acts()).toEqual(["pr ready 2", "pr ready 4"]);
    expect(r.out).toContain("#1 stays: it waits for a passed code review (REVIEW_MISSING).");
    expect(r.out).toContain("#2 is in test now.");
    expect(r.out).toContain("#3 stays: it waits for a passed design check (DESIGN_CHECK_MISSING).");
    expect(r.out).toContain("In test: 2 of 2 (#2, #4).");
    expect(h.queue("next").out).toContain("In test: 2 of 2 (#2, #4).");
    expect(h.acts()).toHaveLength(2);
  });

  test("counts what others put into test, the setting's number, and a run that has not started yet", () => {
    const h = new Hub({ 1: {}, 2: {}, 9: { isDraft: false, checks: RUN("QUEUED", "") } });
    h.add(1, 2);
    h.queue("next");
    expect(h.acts()).toEqual(["pr ready 1"]);
    h.change((w) => { for (const n of ["1", "9"]) { const p = w.prs[n]; if (p) p.checks = []; } }); // GitHub lists no check for a moment
    expect(h.queue("next").out).toContain("In test: 2 of 2 (#1, #2).");
    const one = new Hub({ 1: {}, 2: {} }, { queue: { required: ["build"], inTest: 1 } });
    one.add(1, 2);
    one.queue("next");
    expect(one.acts()).toEqual(["pr ready 1"]);
  });

  test("never touches one with a real run on its head, whatever became of it", () => {
    for (const checks of [RUN("IN_PROGRESS", ""), RUN("COMPLETED", "SUCCESS"), RUN("COMPLETED", "FAILURE"), RUN("COMPLETED", "CANCELLED")]) {
      const h = new Hub({ 1: { checks, merge: [sha(9), sha(101)] }, 2: { isDraft: false, checks, merge: [sha(9), sha(102)] } });
      h.add(1, 2);
      h.queue("next");
      expect(h.acts()).toEqual([]);
    }
  });

  test("a merge commit of an old main is made anew before it is tested, and that is said", () => {
    for (const merge of [[sha(9), sha(101)], [sha(1), sha(77)], null] as Array<[string, string] | null>) {
      const h = new Hub({ 1: { merge } });
      h.add(1);
      const r = h.queue("next");
      expect(h.acts()).toEqual(["pr close 1", "pr reopen 1", "pr ready 1"]);
      expect(h.world().prs["1"]?.merge).toEqual([sha(1), sha(101)]);
      expect(r.out).toContain("#1: GitHub would test it against an old main. Closing and reopening it, for a merge with main of today.");
      expect(r.out).toContain("#1 is in test now.");
    }
  });

  test("a run that still goes, whatever its name, is not cut off by closing; a name that no pull request has is pointed out", () => {
    const h = new Hub({ 1: { merge: [sha(9), sha(101)], checks: [["Draft", "IN_PROGRESS", "", 1]] } });
    h.add(1);
    const r = h.queue("next");
    expect(r.out).toContain("#1 stays: a run of its head still goes, and closing it would stop that; try again when it has ended.");
    expect(h.acts()).toEqual([]);
    expect(r.err.message).toBe('No open pull request has a check named "CI / build". Right if all are drafts; else correct "queue.required" in .claude/crew.json.');
  });

  test("one that conflicts, or whose merge does not come, stays an open draft, and the next one is taken", () => {
    const h = new Hub({ 1: { conflict: true, merge: null }, 2: { merge: [sha(9), sha(102)], slow: -1 }, 3: {} });
    h.add(1, 2, 3);
    const r = h.queue("next");
    expect(r.out).toContain("#1 stays: it conflicts with main; take main in.");
    expect(r.out).toMatch(/#2 stays: GitHub made no new merge with main in .*; it is open and a draft as before\./);
    expect(h.acts()).toEqual(["pr close 2", "pr reopen 2", "pr ready 3"]);
    for (const n of ["1", "2"]) expect([h.world().prs[n]?.state, h.world().prs[n]?.isDraft]).toEqual(["OPEN", true]);
  });

  test("two at once do not both take the last place, nor the same pull request", async () => {
    const h = new Hub({ 1: { merge: [sha(9), sha(101)], slow: 20 }, 2: { merge: [sha(9), sha(102)], slow: 20 }, 3: {} });
    h.add(1, 2, 3);
    const both = [1, 2, 3].map(() => Bun.spawn([process.execPath, CREW_TS, "queue", "next"], h.options()));
    await Promise.all(both.map((p) => p.exited));
    expect(h.acts().filter((c) => c.startsWith("pr ready"))).toHaveLength(2);
    expect(new Set(h.acts()).size).toBe(h.acts().length);
    // One that asked GitHub before another made its place full counts what came since.
    const late = new Hub({ 1: {}, 2: {} }, { queue: { required: ["build"], inTest: 1 } });
    late.add(1, 2);
    late.queue("next");
    late.change((w) => { const p = w.prs["1"]; if (p) Object.assign(p, { isDraft: true, checks: [] }); }); // what the other one had seen
    const file = join(late.root, ".crew", "queue.json");
    writeFileSync(file, readFileSync(file, "utf8").replace(/"at": "[^"]+"/, `"at": "${new Date(Date.now() + 60_000).toISOString()}"`));
    expect(late.queue("next").out).toContain("In test: 1 of 1 (#1).");
    expect(late.acts()).toEqual(["pr ready 1"]);
  });

  test("a pull request that a stopped command left closed is opened again by the next one", () => {
    const h = new Hub({ 1: { merge: [sha(9), sha(101)] } });
    h.add(1);
    h.change((w) => { w.failing = ["pr reopen"]; });
    const r = h.queue("next");
    expect(r.err).toMatchObject({ code: "PR_LEFT_CLOSED" });
    expect(r.err.fix).toContain("gh pr reopen 1");
    expect(h.world().prs["1"]?.state).toBe("CLOSED");
    h.change((w) => { w.failing = []; });
    const again = h.queue();
    expect(again.out).toContain("#1 was left closed by a command that stopped; it is open again.");
    expect(h.world().prs["1"]?.state).toBe("OPEN");
    expect(h.rows()).toHaveLength(1);
  });

  test("a ready that fails is said and gives its place back", () => {
    const h = new Hub({ 1: {}, 2: {}, 3: {} });
    h.add(1, 2, 3);
    h.change((w) => { w.failing = ["pr ready 1"]; });
    const r = h.queue("next");
    expect(r.out).toContain("#1 stays: `gh pr ready 1` failed: gh: it failed.");
    expect(r.out).toContain("In test: 2 of 2 (#2, #3).");
  });
});

describe("crew queue: settings and safety", () => {
  test("which check is the real run comes from crew.json, and has to be there", () => {
    const h = new Hub({ 1: {} }, {});
    h.add(1);
    for (const args of [[], ["next"]]) {
      const { err } = h.queue(...args);
      expect(err.code).toBe("QUEUE_SETTINGS");
      expect(err.fix).toContain('"queue": { "required": ["CI / build"], "inTest": 2 }');
    }
    for (const queue of [{ required: [] }, { required: "build" }, { required: ["build"], inTest: 0 }, []]) {
      h.settings({ queue });
      expect(h.queue().err.code).toBe("CONFIG_INVALID");
    }
  });

  test("a job may look but not change anything", () => {
    const h = new Hub({ 1: {} });
    h.add(1);
    const job = (...args: string[]): string => Bun.spawnSync([process.execPath, CREW_TS, "queue", ...args], h.options({ CREW_JOB: "builder-1" })).stderr.toString();
    for (const args of [["next"], ["add", "1"], ["move", "1", "1"], ["remove", "1"]]) expect(job(...args)).toContain("QUEUE_NOT_ALLOWED");
    expect(job()).toBe("");
    expect(h.acts()).toEqual([]);
  });

  test("a list that cannot be read is not thrown away", () => {
    const h = new Hub({ 1: {} });
    const file = join(h.root, ".crew", "queue.json");
    writeFileSync(file, "[{ half");
    for (const args of [["add", "1"], []]) expect(h.queue(...args).err.code).toBe("QUEUE_UNREADABLE");
    expect(readFileSync(file, "utf8")).toBe("[{ half");
  });
});
