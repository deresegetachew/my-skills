import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type FakeGh, makeFakeGh } from "./gh_fake.ts";
import type { JobRecord } from "./types.ts";

// The two limits, end to end: a real repository with an origin, jobs started with `crew start` and `crew run`, a fake
// `claude` that can be held, and a fake `ssh`.

setDefaultTimeout(90_000); // each test runs real git and several runner processes

const CREW_TS = resolve(import.meta.dir, "crew.ts");
const projects: Project[] = [];
afterEach(() => {
  for (const p of projects.splice(0)) p.remove();
});

interface Out {
  code: number;
  out: string;
  stderr: string;
  err: { code: string; message: string; fix: string };
}

function result(code: number | null, out: string, stderr: string): Out {
  const line = stderr.trim().split("\n").pop() ?? "";
  return { code: code ?? 1, out, stderr, err: line.startsWith("{") ? (JSON.parse(line) as Out["err"]) : { code: "", message: line, fix: "" } };
}

class Project {
  private readonly gh: FakeGh = makeFakeGh();
  readonly root = realpathSync(this.gh.dir);
  readonly repo = join(this.root, "repo");
  readonly brief = join(this.root, "brief.md");
  private cwd = this.repo;
  private readonly env: Record<string, string>;

  constructor(settings: Record<string, unknown> = {}) {
    projects.push(this);
    this.env = { ...this.gh.env, HOME: this.root, GIT_CONFIG_GLOBAL: join(this.root, "gitconfig"), CREW_QUEUE_POLL_MS: "50" };
    writeFileSync(join(this.root, "gitconfig"), "[user]\nname=T\nemail=t@example.com\n[commit]\ngpgsign=false\n");
    writeFileSync(this.brief, "Fix the cart.\n");
    this.settings(settings);
    // The worker answers at once, unless the file "hold" is there: then it waits until "go-<job id>" is.
    this.script("claude", `cat > /dev/null
[ -e "${this.root}/hold" ] && while [ -d "${this.root}" ] && [ ! -e "${this.root}/go-$CREW_JOB" ]; do sleep 0.05; done
report="\${CREW_REPORT//HEAD_SHA/$(git rev-parse HEAD)}"
CREW_REPORT="$report" "${process.execPath}" -e 'console.log(JSON.stringify({ type: "result", result: process.env.CREW_REPORT }))'`);
    this.git("init", "-q", "-b", "main");
    this.git("add", ".");
    this.git("commit", "-qm", "start");
    this.git("init", "-q", "--bare", "-b", "main", join(this.root, "origin.git"));
    this.git("remote", "add", "origin", join(this.root, "origin.git"));
    this.git("push", "-q", "-u", "origin", "main");
  }

  settings(extra: Record<string, unknown>): void {
    const here = { worker: "claude", machine: "mac" };
    const far = { worker: "claude", machine: "pc" };
    const roles = { builder: here, reviewer: here, "design-check": here, researcher: here, "builder-far": far, "reviewer-far": far, "security-reviewer": here, "architecture-reviewer-2": here, deep: { ...here, agent: "security-reviewer" }, "deep-far": { ...far, agent: "security-reviewer" }, "brief-check": { ...here, agent: "reviewer" } };
    mkdirSync(join(this.repo, ".claude"), { recursive: true });
    writeFileSync(join(this.repo, ".claude", "crew.json"), JSON.stringify({ roles, machines: { mac: "local", pc: "ssh u@pc" }, paths: { pc: "/srv/repo" }, ...extra }));
  }

  remove(): void {
    for (const folder of [this.repo, join(this.root, "second")]) {
      this.from(folder);
      for (const id of this.running(folder)) this.crew(["cancel", id]);
    }
    this.gh.remove();
  }

  script(name: string, body: string): void {
    writeFileSync(join(this.root, "bin", name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(this.root, "bin", name), 0o755);
  }

  git(...args: string[]): string {
    const r = Bun.spawnSync(["git", ...args], { cwd: this.repo, env: this.env, stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
    return r.stdout.toString().trim();
  }

  /** A pushed commit on a branch that writes these files, each with that many lines. */
  push(branch: string, files: Record<string, number>, from = "main"): string {
    const known = Bun.spawnSync(["git", "rev-parse", "--verify", "-q", `refs/heads/${branch}`], { cwd: this.repo }).exitCode === 0;
    this.git("checkout", "-q", ...(known ? [branch] : ["-b", branch, from]));
    for (const [file, lines] of Object.entries(files)) {
      mkdirSync(dirname(join(this.repo, file)), { recursive: true });
      writeFileSync(join(this.repo, file), Array.from({ length: lines }, (_, i) => `${branch} ${file} ${i}\n`).join(""));
    }
    this.git("add", ".");
    this.git("commit", "-qm", `change ${branch}`);
    this.git("push", "-q", "origin", branch);
    const head = this.git("rev-parse", "HEAD");
    this.git("checkout", "-q", "main");
    return head;
  }

  /** The branch is only on origin: this copy has never seen it. */
  forget(branch: string): void {
    this.git("branch", "-D", branch);
    this.git("update-ref", "-d", `refs/remotes/origin/${branch}`);
  }

  private options(report: string): { cwd: string; env: Record<string, string>; stdout: "pipe"; stderr: "pipe" } {
    return { cwd: this.cwd, env: { ...this.env, CREW_REPORT: report }, stdout: "pipe", stderr: "pipe" };
  }

  crew(args: string[], report = "Status: DONE\nFixed."): Out {
    const p = Bun.spawnSync([process.execPath, CREW_TS, ...args], this.options(report));
    return result(p.exitCode, p.stdout.toString(), p.stderr.toString());
  }

  /** A command that is left running; `stderr` is read as it comes. */
  later(args: string[]): { stderr: () => string; done: Promise<Out> } {
    const p = Bun.spawn([process.execPath, CREW_TS, ...args], this.options("Status: DONE\nFixed."));
    let seen = "";
    const read = (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of p.stderr) seen += decoder.decode(chunk);
    })();
    return { stderr: () => seen, done: Promise.all([p.exited, new Response(p.stdout).text(), read]).then(([code, out]) => result(code, out, seen)) };
  }

  startArgs(role: string, branch: string, ...extra: string[]): string[] {
    return ["start", "--role", role, "--brief", this.brief, "--branch", branch, ...extra];
  }

  /** Runs the commands that follow in another worktree of the repository. */
  from(folder: string): void {
    this.cwd = folder;
  }

  start(role: string, branch: string, ...extra: string[]): Out {
    return this.crew(this.startArgs(role, branch, ...extra));
  }

  run(role: string, branch: string, extra: string[] = [], report?: string): Out {
    return this.crew(["run", ...this.startArgs(role, branch, ...extra).slice(1)], report);
  }

  /** Starts a job that runs until `finish`; returns its id. */
  hold(role: string, branch: string): string {
    writeFileSync(join(this.root, "hold"), "");
    return startedId(this.start(role, branch));
  }

  finish(id: string): void {
    writeFileSync(join(this.root, `go-${id}`), "");
  }

  records(folder = this.repo): JobRecord[] {
    const dir = join(folder, ".crew", "jobs");
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as JobRecord);
  }

  running(folder = this.repo): string[] {
    return this.records(folder).filter((j) => j.status === "running" && j.remotePath === null).map((j) => j.id);
  }

  /** An ssh that logs its commands and answers a start with `body`; anything else is a finished job. */
  ssh(body = 'echo "Started job far-$(wc -l < "$log" | tr -d " ") (role: r, machine: pc, branch: feat/cart)"'): () => string[] {
    const log = join(this.root, "ssh.log");
    this.script("ssh", `log="${log}"; cmd="\${@: -1}"
case "$cmd" in *"'start'"*) printf '%s\\n' "$cmd" | tr '\\n' ' ' >> "$log"; echo >> "$log"; ${body};;
*"'status'"*|*"'wait'"*) echo "Status: done";; *"'result'"*) echo "Status: DONE";; esac`);
    return () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
  }

  /** Runs a command as ssh would on that machine, with the skill installed for its user. */
  shell(command: string): string {
    mkdirSync(join(this.root, ".claude", "skills"), { recursive: true });
    symlinkSync(resolve(import.meta.dir, ".."), join(this.root, ".claude", "skills", "claude-agent-crew"));
    const p = Bun.spawnSync(["bash", "-c", command], { env: this.env, stdout: "pipe", stderr: "pipe" });
    return p.stdout.toString() + p.stderr.toString();
  }

  /** Merges the branch's head through `merge-when-green`. */
  merge(branch: string): Out {
    const headRefOid = this.git("rev-parse", branch);
    const build = { name: "build", workflowName: "CI", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-12-20T10:00:00Z" };
    this.gh.reply("pr view", { number: 7, state: "OPEN", isDraft: false, headRefOid, headRefName: branch, statusCheckRollup: [build] });
    this.gh.reply("pr merge", "");
    return this.crew(["merge-when-green", "7", "--require", "build"]);
  }
}

function startedId(r: Out): string {
  const id = /(?:Started job|^Job:) (\S+)/m.exec(r.out)?.[1];
  if (!id) throw new Error(`No job started: ${JSON.stringify(r)}`);
  return id;
}

async function until(what: string, ok: () => boolean): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!ok()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting until ${what}`);
    await Bun.sleep(25);
  }
}

describe("a review of a big pull request is refused", () => {
  test("a code review and a design check over 400 lines: the size, the limit and the five largest files, and nothing is left behind", () => {
    const p = new Project();
    p.push("feat/cart", { "a.ts": 200, "b.ts": 90, "c.ts": 50, "d.ts": 40, "e.ts": 15, "f.ts": 6 });
    for (const role of ["reviewer", "design-check", "reviewer-far"]) {
      const { code, err } = p.start(role, "feat/cart");
      expect({ role, code, error: err.code }).toEqual({ role, code: 1, error: "PR_TOO_BIG" });
      expect(err.message).toContain("feat/cart changes 401 lines");
      expect(err.message).toContain("the limit is 400");
      expect(err.message).toContain("a.ts 200, b.ts 90, c.ts 50, d.ts 40, e.ts 15.");
      expect(err.message).not.toContain("f.ts");
      expect(err.fix).toContain('Split it, or pass --owner-ok "<the owner\'s words>"');
    }
    expect(p.records()).toEqual([]);
    expect(p.git("worktree", "list").split("\n")).toHaveLength(1);
    expect(p.run("researcher", "feat/cart").code).toBe(0);
  });

  test("removed lines count; tests, docs, lockfiles, images, recorded data and a moved file do not", () => {
    const p = new Project();
    p.push("main", { "old.ts": 150, "moved.ts": 500 });
    p.git("checkout", "-q", "-b", "feat/cart");
    p.git("rm", "-q", "old.ts");
    mkdirSync(join(p.repo, "src"));
    p.git("mv", "moved.ts", "src/moved.ts");
    p.git("commit", "-qm", "move");
    p.git("checkout", "-q", "main");
    const free = ["src/a.test.ts", "src/a.spec.tsx", "e2e/cart.ts", "apps/web/e2e/cart.ts", "packages/x/test-support/db.ts", "docs/plan.md", "design/cart.html", "pnpm-lock.yaml", "bun.lock", "package-lock.json", "logo.svg", "out/guide.expected.json", "api/fixtures/manual.json", "README.md", "src/notes.md", "src/__tests__/a.ts", "api/tests/helper.ts", "src/a.snap", "infra/test_stack.py", "infra/stack_test.py", "cmd/run_test.go"];
    p.push("feat/cart", { "a.ts": 250, ...Object.fromEntries(free.map((f) => [f, 300])) });
    const r = p.run("reviewer", "feat/cart");
    expect(r.code).toBe(0);
    expect(r.out).toContain("Size: 400 changed lines since origin/main (limit 400)\n");
    p.push("feat/cart", { "docs.ts": 1 });
    expect(p.start("reviewer", "feat/cart").err.message).toContain("401 lines");
  });

  test("maxChangedLines and sizeIgnore in crew.json decide; a value that cannot be used is refused", () => {
    const p = new Project({ maxChangedLines: 10, sizeIgnore: ["apps/api/generated/", "*.gen.ts"] });
    p.push("feat/cart", { "a.test.ts": 11 });
    expect(p.start("reviewer", "feat/cart").err.message).toContain("the limit is 10");
    p.push("feat/gen", { "apps/api/generated/x.ts": 50, "b.gen.ts": 50, "a.ts": 10 });
    expect(p.run("reviewer", "feat/gen").code).toBe(0);
    p.push("feat/other", { "x/apps/api/generated/x.ts": 11 });
    expect(p.start("reviewer", "feat/other").err.code).toBe("PR_TOO_BIG");
    for (const bad of [{ maxChangedLines: 0 }, { maxChangedLines: "400" }, { sizeIgnore: "docs/" }, { sizeIgnore: ["!"] }, { maxJobs: 2 }, { maxJobs: { mac: 0 } }, { maxJobs: { mca: 3 } }]) {
      p.settings(bad);
      const { err } = p.start("reviewer", "feat/gen");
      expect({ bad, code: err.code, named: err.message.includes(Object.keys(bad)[0] ?? "") }).toEqual({ bad, code: "CONFIG_INVALID", named: true });
    }
  });

  test("a SKILL.md counts although other documents do not; in sizeIgnore the last pattern that matches decides, and ! counts the file", () => {
    const p = new Project();
    p.push("feat/skill", { "my-skill/SKILL.md": 401, "my-skill/notes.md": 500, "fixtures/x/SKILL.md": 500 });
    const { err } = p.start("reviewer", "feat/skill");
    expect(err.code).toBe("PR_TOO_BIG");
    expect(err.message).toContain("my-skill/SKILL.md 401.");
    p.push("feat/rules", { "rules/a.md": 11, "rules/old.md": 100, "docs/a.md": 100, "api.gen.ts": 7 });
    p.settings({ sizeIgnore: ["!rules/", "*.md", "!rules/*.md", "!api.gen.ts", "rules/old.md"] });
    expect(p.run("reviewer", "feat/rules").out).toContain("Size: 18 changed lines");
  });

  test("only the branch's own change counts, also when main has moved on and was merged into it", () => {
    const p = new Project();
    p.push("feat/cart", { "a.ts": 30 });
    const old = p.git("rev-parse", "origin/main");
    p.push("main", { "big.ts": 900 });
    p.git("checkout", "-q", "feat/cart");
    p.git("merge", "-q", "--no-edit", "main");
    p.git("push", "-q", "origin", "feat/cart");
    p.git("checkout", "-q", "main");
    p.git("update-ref", "refs/remotes/origin/main", old); // this copy has not fetched since
    expect(p.run("reviewer", "feat/cart").out).toContain("Size: 30 changed lines");
  });

  test("--base counts from the open branch it stands on; a base that is unknown or holds the whole branch is refused", () => {
    const p = new Project();
    p.push("feat/one", { "one.ts": 390 });
    p.push("feat/two", { "two.ts": 20 }, "feat/one");
    const plain = p.start("reviewer", "feat/two");
    expect(plain.err.message).toContain("410 lines");
    expect(plain.err.fix).toContain("--base <branch>");
    expect(p.run("reviewer", "feat/two", ["--base", "feat/one"]).out).toContain("Size: 20 changed lines since origin/feat/one");
    expect(p.start("reviewer", "feat/two", "--base", "feat/oen").err.code).toBe("BASE_UNKNOWN");
    expect(p.start("reviewer", "feat/two", "--base", "feat/two").err.code).toBe("BASE_HOLDS_BRANCH");
    expect(p.start("researcher", "feat/two", "--base", "feat/one").err.code).toBe("BASE_NOT_USED");
  });

  test("a branch without --branch or by commit is measured too", () => {
    const p = new Project();
    const head = p.push("feat/cart", { "a.ts": 401 });
    expect(p.start("reviewer", head).err.code).toBe("PR_TOO_BIG");
    expect(p.start("reviewer", head, "--of", "feat/cart").err.code).toBe("PR_TOO_BIG");
    const bare = ["start", "--role", "reviewer", "--brief", p.brief];
    expect(p.crew([...bare, "--of", "feat/cart"]).err.code).toBe("PR_TOO_BIG");
    expect(p.crew(bare).code).toBe(0); // main itself: the check of a brief
    p.git("checkout", "-q", "feat/cart");
    expect(p.crew(bare).err.code).toBe("PR_TOO_BIG");
  });

  test("a review on another machine is measured here, from origin, before that machine is asked", () => {
    const p = new Project();
    p.push("feat/cart", { "a.ts": 401 });
    p.push("feat/small", { "a.ts": 5 });
    for (const branch of ["feat/cart", "feat/small"]) p.forget(branch);
    const calls = p.ssh();
    expect(p.start("reviewer-far", "feat/cart").err.code).toBe("PR_TOO_BIG");
    const gone = p.start("reviewer-far", "feat/gone");
    expect(gone.err.code).toBe("SIZE_UNKNOWN");
    expect(gone.err.message).toContain("feat/gone");
    expect(calls()).toEqual([]);
    expect(p.start("reviewer-far", "feat/small").out).toContain("Size: 5 changed lines");
    expect(p.start("reviewer-far", "feat/cart", "--owner-ok", "it is fine").code).toBe(0);
    expect(calls()).toHaveLength(2);
    expect(p.records().find((j) => j.size?.ownerOk)?.size).toEqual({ lines: 401, limit: 400, base: "origin/main", from: p.git("rev-parse", "main"), ownerOk: "it is fine" });
  });

  test("--owner-ok lets it start; the words are in the record, in results and in what merge-when-green says", () => {
    const p = new Project();
    p.push("feat/cart", { "a.ts": 401 });
    expect(p.start("reviewer", "feat/cart", "--owner-ok", " ").err.code).toBe("OWNER_OK_WORDS");
    expect(p.start("builder", "feat/cart", "--owner-ok", "yes").err.code).toBe("OWNER_OK_NOT_USED");
    const r = p.run("reviewer", "feat/cart", ["--owner-ok", "take it whole,\nit is one table"], "Verdict: PASS HEAD_SHA");
    expect(r.code).toBe(0);
    const words = 'the owner\'s words: "take it whole, it is one table"';
    expect(r.out).toContain(`Size: 401 changed lines since origin/main (limit 400), ${words}\n`);
    expect(p.records()[0]?.size?.ownerOk).toBe("take it whole, it is one table");

    const merged = p.merge("feat/cart");
    expect(merged.code).toBe(0);
    expect(merged.out).toContain("over the size limit");
    expect(merged.out).toContain(words);
    const shown = p.crew(["results"]).out;
    expect(shown).toContain(`#7: 401 changed lines since origin/main (limit 400), ${words}\n`);
  });

  test("a security or architecture review is measured too, by the agent its role runs, and takes --owner-ok; the check of a brief is not", () => {
    const p = new Project();
    p.push("feat/cart", { "a.ts": 401 });
    p.ssh();
    for (const role of ["security-reviewer", "architecture-reviewer-2", "deep", "deep-far"]) {
      const { code, err } = p.start(role, "feat/cart");
      expect({ role, code, error: err.code }).toEqual({ role, code: 1, error: "PR_TOO_BIG" });
      const ok = p.run(role, "feat/cart", ["--owner-ok", "one table"]);
      expect({ role, code: ok.code, said: ok.out.includes('the owner\'s words: "one table"') }).toEqual({ role, code: 0, said: true });
    }
    p.git("checkout", "-q", "--detach", "feat/cart");
    const brief = p.crew(["start", "--role", "brief-check", "--brief", p.brief]);
    expect(brief.code).toBe(0);
    expect(brief.out).not.toContain("Size:");
  });

  test("a branch behind main counts its own lines, not the 900 that main got since", () => {
    const p = new Project();
    p.push("feat/cart", { "a.ts": 30 });
    p.push("main", { "big.ts": 900 });
    expect(p.run("reviewer", "feat/cart").out).toContain("Size: 30 changed lines since origin/main (limit 400)\n");
  });

  test("--continue of a review measures the branch it is of, from its --base, not what is checked out here", () => {
    const p = new Project();
    p.push("feat/one", { "one.ts": 390 });
    p.push("feat/two", { "two.ts": 20 }, "feat/one");
    const bare = ["start", "--role", "reviewer", "--brief", p.brief];
    const id = startedId(p.crew([...bare, "--of", "feat/two", "--base", "feat/one"]));
    p.crew(["wait", id]);
    const again = p.crew([...bare, "--continue", id]);
    expect(again.out).toContain("Size: 20 changed lines since origin/feat/one");
    p.push("feat/two", { "more.ts": 400 });
    p.crew(["wait", startedId(again)]);
    const { err } = p.crew([...bare, "--continue", id]);
    expect({ code: err.code, named: err.message.includes("feat/two changes 420 lines") }).toEqual({ code: "PR_TOO_BIG", named: true });
  });

  test("a review on another machine that names no branch: start says it is not measured, and how to have it measured", () => {
    const p = new Project();
    p.ssh();
    for (const role of ["reviewer-far", "deep-far"]) {
      const r = p.crew(["start", "--role", role, "--brief", p.brief]);
      expect(r.code).toBe(0);
      expect(r.out).toMatch(/^Size: not measured, .*--branch/m);
    }
    expect(p.crew(["run", "--role", "reviewer-far", "--brief", p.brief]).out).toContain("Size: not measured");
  });

  test("--owner-ok on a branch within the limit is not kept: nobody needed it", () => {
    const p = new Project();
    p.push("feat/cart", { "a.ts": 5 });
    const r = p.run("reviewer", "feat/cart", ["--owner-ok", "yes"], "Verdict: PASS HEAD_SHA");
    expect(r.out).toContain("Size: 5 changed lines since origin/main (limit 400); --owner-ok was not needed\n");
    expect(p.merge("feat/cart").out).not.toContain("owner");
    expect(p.crew(["results"]).out).not.toContain("size limit");
  });
});

describe("a builder's result over the limit warns before the review", () => {
  test("result and run print it beside the report, with --base counted from there; a small one says nothing", () => {
    const p = new Project();
    p.push("feat/one", { "one.ts": 390 });
    p.push("feat/two", { "two.ts": 20 }, "feat/one");
    const r = p.run("builder", "feat/two");
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("Warning: PR_TOO_BIG: feat/two changes 410 lines");
    expect(r.stderr).toContain("one.ts 390, two.ts 20");
    expect(r.stderr).toContain("Split it");
    expect(r.out).not.toContain("PR_TOO_BIG");
    expect(p.crew(["result", startedId(r)]).stderr).toContain("Warning: PR_TOO_BIG");
    const json = p.run("builder", "feat/two", ["--json"]);
    expect(json.stderr).toContain("Warning: PR_TOO_BIG");
    expect((JSON.parse(json.out) as { exit: number }).exit).toBe(0);
    expect(p.run("builder", "feat/two", ["--base", "feat/one"]).stderr).not.toContain("Warning");
    expect(p.run("builder", "feat/new").stderr).not.toContain("Warning");
  });

  test("a builder on another machine: what it pushed is measured here, and once", () => {
    const p = new Project();
    p.push("feat/cart", { "a.ts": 401 });
    p.forget("feat/cart");
    p.ssh();
    const r = p.run("builder-far", "feat/cart");
    expect(r.code).toBe(0);
    expect(r.stderr.match(/Warning: PR_TOO_BIG/g)).toHaveLength(1);
    // The same job as the other machine records it: its own `result` leaves the warning to the one that asked.
    const id = startedId(p.run("builder", "feat/cart"));
    const file = join(p.repo, ".crew", "jobs", `${id}.json`);
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), machine: "pc", machineTarget: "ssh u@pc" }));
    expect(p.crew(["result", id]).stderr).toBe("");
  });

  test("a size that cannot be counted is said, and the result still comes", () => {
    const p = new Project();
    p.push("feat/cart", { "a.ts": 5 });
    const id = startedId(p.run("builder", "feat/cart"));
    writeFileSync(join(p.repo, ".claude", "crew.json"), "{ half");
    const r = p.crew(["result", id]);
    expect({ code: r.code, first: r.out.split("\n")[0] }).toEqual({ code: 0, first: "Status: DONE" });
    expect(r.stderr).toContain("Warning: the size of feat/cart is not known");
  });
});

describe("a machine takes two jobs", () => {
  test("a third start is refused with the jobs that run, and starts when one ends", async () => {
    const p = new Project();
    const one = p.hold("builder", "feat/one");
    const two = p.hold("researcher", "main");
    const third = p.start("builder", "feat/three");
    expect({ code: third.code, error: third.err.code }).toEqual({ code: 1, error: "MACHINE_FULL" });
    for (const word of [one, two, "mac", "limit is 2"]) expect(third.err.message).toContain(word);
    expect(third.err.fix).toContain("--queue");
    expect(p.records()).toHaveLength(2);
    expect(p.git("worktree", "list")).not.toContain("three");
    p.finish(one);
    await until("the first job ended", () => !p.running().includes(one));
    expect(p.start("builder", "feat/three").code).toBe(0);
  });

  test("the jobs of every worktree of the repository count, and two starts from two of them do not both take the last place", async () => {
    const p = new Project();
    const second = join(p.root, "second");
    p.git("worktree", "add", "-q", "--detach", second);
    const one = p.hold("builder", "feat/one");
    p.from(second);
    const two = p.hold("builder", "feat/two");
    for (const [folder, other, elsewhere] of [[second, one, p.repo], [p.repo, two, second]] as const) {
      p.from(folder);
      const { code, err } = p.start("builder", "feat/three");
      expect({ code, error: err.code }).toEqual({ code: 1, error: "MACHINE_FULL" });
      expect(err.message).toContain(`${other} (${other === one ? "feat/one" : "feat/two"}, in ${elsewhere})`);
    }
    p.finish(one);
    await until("the first job ended", () => p.running().length === 0);
    p.from(p.repo);
    const here = p.later(p.startArgs("builder", "feat/four"));
    p.from(second);
    const there = p.later(p.startArgs("builder", "feat/five"));
    const both = await Promise.all([here.done, there.done]);
    expect(both.map((r) => r.err.code).sort()).toEqual(["", "MACHINE_FULL"]);
    expect(p.running().length + p.running(second).length).toBe(2);
  });

  test("a damaged .crew in another worktree does not stop a start: it is named once, and the jobs that can be read count", () => {
    const damage: Record<string, (jobs: string) => void> = {
      "a file where the jobs are": (jobs) => { rmSync(jobs, { recursive: true, force: true }); writeFileSync(jobs, "x"); },
      "records without a start": (jobs) => { for (const n of [1, 2]) writeFileSync(join(jobs, `j${n}.json`), JSON.stringify({ id: `j${n}`, status: "running", pid: null, remotePath: null })); },
      "no right to read": (jobs) => chmodSync(jobs, 0o000),
      "no right to look into .crew": (jobs) => chmodSync(dirname(jobs), 0o000),
    };
    for (const [what, make] of Object.entries(damage)) {
      const p = new Project({ maxJobs: { mac: 1 } });
      const second = join(p.root, "second");
      p.git("worktree", "add", "-q", "--detach", second);
      const jobs = join(second, ".crew", "jobs");
      mkdirSync(jobs, { recursive: true });
      make(jobs);
      const r = p.start("builder", "feat/one");
      chmodSync(dirname(jobs), 0o755);
      chmodSync(jobs, 0o755);
      rmSync(jobs, { recursive: true }); // so that the clean-up after the test can read it
      expect({ what, code: r.code, warnings: r.stderr.split("Warning: ").length - 1, named: r.stderr.includes(second) }).toEqual({ what, code: 0, warnings: 1, named: true });
    }
    const p = new Project({ maxJobs: { mac: 1 } });
    const second = join(p.root, "second");
    p.git("worktree", "add", "-q", "--detach", second);
    p.from(second);
    const running = p.hold("builder", "feat/one");
    damage["records without a start"]?.(join(second, ".crew", "jobs"));
    p.from(p.repo);
    const { err } = p.start("builder", "feat/two");
    expect({ code: err.code, named: err.message.includes(running) }).toEqual({ code: "MACHINE_FULL", named: true });
    for (const n of [1, 2]) rmSync(join(second, ".crew", "jobs", `j${n}.json`));
  });

  test("maxJobs sets it per machine, and a job on another machine does not count here", () => {
    const p = new Project({ maxJobs: { mac: 1, pc: 5 } });
    p.ssh();
    expect(p.start("builder-far", "feat/far").code).toBe(0);
    p.hold("builder", "feat/one");
    expect(p.start("builder", "feat/two").err.message).toContain("limit is 1");
    p.settings({ maxJobs: { mac: 3 } });
    p.hold("builder", "feat/two");
    p.hold("builder", "feat/three");
    expect(p.start("builder", "feat/four").err.message).toContain("limit is 3");
  });

  test("--queue waits, says so once, and two that wait never both take the last place", async () => {
    const p = new Project({ maxJobs: { mac: 1 } });
    const first = p.hold("builder", "feat/one");
    const waiting = [p.later(p.startArgs("builder", "feat/two", "--queue")), p.later(["run", ...p.startArgs("builder", "feat/three", "--queue").slice(1)])];
    await until("both say they wait", () => waiting.every((w) => w.stderr().includes(first)));
    await Bun.sleep(500); // several more looks
    expect(p.records()).toHaveLength(1);
    const seen = [first];
    for (let n = 0; n < 2; n++) {
      p.finish(seen.at(-1) ?? "");
      await until("the next one runs", () => p.running().some((id) => !seen.includes(id)));
      await Bun.sleep(500);
      expect(p.running()).toHaveLength(1);
      seen.push(...p.running());
    }
    p.finish(seen.at(-1) ?? "");
    for (const w of waiting) {
      const r = await w.done;
      expect(r.code).toBe(0);
      expect(r.stderr.match(/Waiting/g)).toHaveLength(1);
    }
  });

  test("another machine counts its own jobs, by the limit set here, and --queue asks it again", () => {
    const full = `{"code":"MACHINE_FULL","message":"pc already runs its jobs: far-a.","fix":"Wait for one."}`;
    const p = new Project({ maxJobs: { pc: 1 } });
    const calls = p.ssh(`[ "$(wc -l < "$log")" -lt 4 ] && { echo '${full}' >&2; exit 1; }; echo "Started job far-9 (role: builder-far, machine: pc, branch: feat/one)"`);
    const refused = p.start("builder-far", "feat/one");
    expect(refused.err).toEqual(JSON.parse(full) as Out["err"]);
    const r = p.start("builder-far", "feat/one", "--queue");
    expect(r.code).toBe(0);
    expect(r.out).toContain("far-9");
    expect(r.stderr.match(/Waiting/g)).toHaveLength(1);
    expect(calls()).toHaveLength(4);
    expect(calls()[0]).toContain("'--max-jobs' '1'");
    expect(calls()[0]).not.toContain("--queue");
    expect(p.start("builder", "feat/one", "--max-jobs", "9").err.code).toBe("UNKNOWN_FLAG");

    // The command ssh was given, run on a machine that has one job and whose own settings allow more.
    const there = new Project({ maxJobs: { pc: 5 } });
    const job = there.hold("builder", "feat/there");
    const command = (calls()[3] ?? "").replace("/srv/repo", there.repo).replace(/'--brief' '[^']+'/, `'--brief' '${there.brief}'`);
    const said = there.shell(command);
    expect(said).toContain('"code":"MACHINE_FULL"');
    expect(said).toContain(job);
  });

  test("--local on a role that has a host runs on this machine and is recorded there", () => {
    const p = new Project({ maxJobs: { mac: 1 } });
    const calls = p.ssh();
    writeFileSync(join(p.root, "hold"), "");
    const r = p.start("builder-far", "feat/one", "--local");
    expect(r.out).toContain("machine: mac,");
    expect(calls()).toEqual([]);
    expect(p.records().map((j) => [j.machine, j.machineTarget, j.remotePath])).toEqual([["mac", "local", null]]);
    expect(p.start("builder-far", "feat/two", "--local").err.message).toContain("mac");
    expect(p.crew(["list"]).out).toContain("\tmac ");
  });
});
