import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { JobRecord } from "./types.ts";

// The rule that two failed reviews stop the patching, end to end: a real repository with an origin, jobs started with
// `crew start`, a fake `claude` and a fake `ssh`.

setDefaultTimeout(60_000); // each test runs real git and several runner processes

const CREW_TS = resolve(import.meta.dir, "crew.ts");
const FAIL = "Verdict: FAIL HEAD_SHA\nThe total is wrong.";
const PASS = "Verdict: PASS HEAD_SHA";
const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Out {
  code: number;
  out: string;
  err: { code: string; message: string; fix: string };
}

class Project {
  readonly root = realpathSync(mkdtempSync(join(tmpdir(), "crew-rounds-")));
  readonly repo = join(this.root, "repo");
  private readonly env: Record<string, string>;
  private changes = 0;

  constructor() {
    roots.push(this.root);
    const bin = join(this.root, "bin");
    this.env = { ...(process.env as Record<string, string>), HOME: this.root, PATH: `${bin}:${process.env.PATH ?? ""}`, GIT_CONFIG_GLOBAL: join(this.root, "gitconfig") };
    writeFileSync(join(this.root, "gitconfig"), "[user]\nname=T\nemail=t@example.com\n[commit]\ngpgsign=false\n");
    writeFileSync(join(this.root, "brief.md"), "Fix the cart.\n");
    mkdirSync(bin);
    mkdirSync(join(this.repo, ".claude"), { recursive: true });
    const here = { worker: "claude", machine: "local" };
    const far = { worker: "claude", machine: "pc" };
    const roles = { builder: here, "builder-strong": here, cheap: { ...here, agent: "builder" }, researcher: here, reviewer: here, "design-check-2": here, "builder-far": far, "reviewer-far": far };
    writeFileSync(join(this.repo, ".claude", "crew.json"), JSON.stringify({ roles, machines: { pc: "ssh u@pc" }, paths: { pc: "/srv/repo" } }));
    this.script("claude", `cat > /dev/null\nreport="\${CREW_REPORT//HEAD_SHA/$(git rev-parse HEAD)}"\nCREW_REPORT="$report" "${process.execPath}" -e 'console.log(JSON.stringify({ type: "result", result: process.env.CREW_REPORT }))'`);
    this.git("init", "-q", "-b", "main");
    this.git("add", ".");
    this.git("commit", "-qm", "start");
    this.git("init", "-q", "--bare", "-b", "main", join(this.root, "origin.git"));
    this.git("remote", "add", "origin", join(this.root, "origin.git"));
    this.git("push", "-q", "-u", "origin", "main");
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

  /** A pushed commit on this branch; returns the head. `amend` replaces the last one and force-pushes. */
  push(branch: string, opts: { from?: string; amend?: boolean } = {}): string {
    this.git("checkout", "-q", ...(opts.from ? ["-b", branch, opts.from] : [branch]));
    writeFileSync(join(this.repo, "cart.ts"), `// ${++this.changes}\n`);
    this.git("add", ".");
    this.git("commit", "-qm", `change ${this.changes}`, ...(opts.amend ? ["--amend"] : []));
    this.git("push", "-q", "--force", "origin", branch);
    const head = this.git("rev-parse", "HEAD");
    this.git("checkout", "-q", "main");
    return head;
  }

  /** The next version of a branch, also while a builder's worktree has it checked out. */
  next(branch: string): void {
    const sha = this.git("commit-tree", `${branch}^{tree}`, "-p", branch, "-m", `change ${++this.changes}`);
    this.git("update-ref", `refs/heads/${branch}`, sha);
    this.git("push", "-q", "origin", branch);
  }

  crew(args: string[], report = "Status: DONE\nFixed."): Out {
    const p = Bun.spawnSync([process.execPath, CREW_TS, ...args], { cwd: this.repo, env: { ...this.env, CREW_REPORT: report }, stdout: "pipe", stderr: "pipe" });
    const line = p.stderr.toString().trim().split("\n").pop() ?? "";
    return { code: p.exitCode ?? 1, out: p.stdout.toString(), err: line.startsWith("{") ? (JSON.parse(line) as Out["err"]) : { code: "", message: line, fix: "" } };
  }

  run(role: string, branch: string, extra: string[] = [], report?: string): Out {
    return this.crew(["run", "--role", role, "--brief", join(this.root, "brief.md"), "--branch", branch, ...extra], report);
  }

  /** Runs a review to its end and returns its job id. */
  review(ref: string, report: string, role = "reviewer"): string {
    const r = this.run(role, ref, [], report);
    if (r.code !== 0) throw new Error(JSON.stringify(r));
    return /^Job: (\S+)/m.exec(r.out)?.[1] ?? "";
  }

  /** Two versions of the branch, each with a failed review. */
  failTwice(branch: string): void {
    this.review(branch, FAIL);
    this.next(branch);
    this.review(branch, FAIL);
  }

  jobs(): string[] {
    return readdirSync(join(this.repo, ".crew", "jobs"));
  }

  record(id: string): JobRecord {
    return JSON.parse(readFileSync(join(this.repo, ".crew", "jobs", `${id}.json`), "utf8")) as JobRecord;
  }
}

describe("two failed reviews stop the patching", () => {
  test("after the second failed version every builder role is refused on that branch, with the reviews to read, and nothing is left behind", () => {
    const p = new Project();
    p.push("feat/cart", { from: "main" });
    const first = p.review("feat/cart", FAIL);
    expect(p.run("builder", "feat/cart").code).toBe(0);
    p.next("feat/cart");
    const second = p.review("origin/feat/cart", FAIL, "design-check-2");
    const before = p.jobs();

    for (const role of ["builder", "builder-strong", "cheap", "builder-far"]) {
      const r = p.run(role, "feat/cart");
      expect({ code: r.err.code, exit: r.code }).toEqual({ code: "TWO_FAILED_REVIEWS", exit: 1 });
      for (const id of [first, second]) expect(r.err.message).toContain(id);
      expect(r.err.fix).toContain('--new-approach "');
      expect(r.err.fix).toContain(`result ${second}`);
    }
    expect(p.jobs()).toEqual(before);
    expect(p.run("researcher", "feat/cart").code).toBe(0);
    expect(p.run("builder", "feat/other").code).toBe(0);
  });

  test("a review and a design check that both fail one version are one failed round", () => {
    const p = new Project();
    p.push("feat/cart", { from: "main" });
    p.review("feat/cart", FAIL);
    p.review("feat/cart", FAIL, "design-check-2");
    expect(p.run("builder", "feat/cart").code).toBe(0);
    p.next("feat/cart");
    p.review("feat/cart", FAIL);
    const { err } = p.run("builder", "feat/cart");
    expect(err.code).toBe("TWO_FAILED_REVIEWS");
    expect(err.message).toContain("2 failed versions");
  });

  test("a PASS in between does not take a FAIL away, and an answer without a verdict is not one", () => {
    const p = new Project();
    p.push("feat/cart", { from: "main" });
    p.review("feat/cart", FAIL);
    p.review("feat/cart", PASS);
    p.review("feat/cart", "Status: BLOCKED\nVerdict: FAIL, could not start the app");
    expect(p.run("builder", "feat/cart").code).toBe(0);
    p.next("feat/cart");
    p.review("feat/cart", FAIL);
    p.review("feat/cart", PASS);
    expect(p.run("builder", "feat/cart").err.code).toBe("TWO_FAILED_REVIEWS");
  });

  test("--new-approach lets a builder start, is recorded and shown in its report, and the count starts again", () => {
    const p = new Project();
    p.push("feat/cart", { from: "main" });
    p.failTwice("feat/cart");

    const r = p.run("builder", "feat/cart", ["--new-approach", "one new owner,\nthe totals move to the API"]);

    expect(r.code).toBe(0);
    const reason = "one new owner, the totals move to the API";
    expect(r.out.match(new RegExp(`^New approach: ${reason}$`, "gm"))?.length).toBe(1);
    const id = /^Job: (\S+)/m.exec(r.out)?.[1] ?? "";
    expect(p.record(id).newApproach).toBe(reason);
    expect(p.crew(["result", id]).out).toBe(`Status: DONE\nNew approach: ${reason}\nFixed.\n`);
    expect(p.crew(["status", id]).out).toContain(`New approach: ${reason}`);

    p.next("feat/cart");
    p.review("feat/cart", FAIL);
    expect(p.run("builder", "feat/cart").code).toBe(0);
    p.next("feat/cart");
    p.review("feat/cart", FAIL);
    const again = p.run("builder", "feat/cart");
    expect(again.err.code).toBe("TWO_FAILED_REVIEWS");
    expect(again.err.message).toContain(reason);
  });

  test("a reason is needed, and the flag is only for a builder on a named branch", () => {
    const p = new Project();
    p.push("feat/cart", { from: "main" });
    expect(p.run("builder", "feat/cart", ["--new-approach", " "]).err.code).toBe("NEW_APPROACH_REASON");
    expect(p.run("reviewer", "feat/cart", ["--new-approach", "split"]).err.code).toBe("NEW_APPROACH_NOT_USED");
    expect(p.crew(["start", "--role", "builder", "--brief", join(p.root, "brief.md"), "--new-approach", "split"]).err.code).toBe("NEW_APPROACH_NOT_USED");
  });

  test("--continue does not go around it", () => {
    const p = new Project();
    p.push("feat/cart", { from: "main" });
    const id = /^Job: (\S+)/m.exec(p.run("builder", "feat/cart").out)?.[1] ?? "";
    p.failTwice("feat/cart");
    expect(p.crew(["start", "--role", "builder", "--brief", join(p.root, "brief.md"), "--continue", id]).err.code).toBe("TWO_FAILED_REVIEWS");
  });

  test("a broken review record stops the start instead of counting as no FAIL", () => {
    const p = new Project();
    p.push("feat/cart", { from: "main" });
    p.review("feat/cart", FAIL);
    writeFileSync(join(p.repo, ".crew", "jobs", "reviewer-20990101-000000-abcd.json"), "{ half");
    const r = p.run("builder", "feat/cart");
    expect(r.err.code).toBe("REVIEWS_UNREADABLE");
    expect(r.err.message).not.toContain("merged");
  });
});

describe("reviews started by commit, as the merge gate asks", () => {
  test("they count for the branch the commit is on, also after a force push, and not for another branch", () => {
    const p = new Project();
    p.review(p.push("feat/cart", { from: "main" }), FAIL);
    p.review(p.push("feat/cart", { amend: true }), FAIL);
    p.review(p.push("feat/other", { from: "main" }), FAIL);
    p.push("feat/cart", { amend: true });
    expect(p.run("builder", "feat/other").code).toBe(0);
    expect(p.run("builder", "feat/cart").err.code).toBe("TWO_FAILED_REVIEWS");
  });

  test("a branch stacked on a failed one does not count that one's FAIL", () => {
    const p = new Project();
    p.push("feat/one", { from: "main" });
    p.failTwice("feat/one");
    const head = p.push("feat/one");
    p.review(head, FAIL);
    p.review(p.push("feat/two", { from: "feat/one" }), FAIL);
    expect(p.run("builder", "feat/two").code).toBe(0);
    expect(p.run("builder", "feat/one").err.code).toBe("TWO_FAILED_REVIEWS");
  });
});

describe("jobs on another machine", () => {
  /** An ssh that logs each command and plays the remote runner; the review it runs says FAIL. */
  function remote(p: Project, head: string): () => string[] {
    writeFileSync(join(p.root, "head"), head);
    const log = join(p.root, "ssh.log");
    p.script("ssh", `cmd="\${@: -1}"
printf '%s\\n' "$cmd" | tr '\\n' ' ' >> "${log}"; echo >> "${log}"
[ -f "${p.root}/down" ] && { echo "no route to host" >&2; exit 255; }
case "$cmd" in
*"'start'"*) n=$(cat "${p.root}/n" 2>/dev/null || echo 0); echo $((n + 1)) > "${p.root}/n"
  role=reviewer-far; case "$cmd" in *builder-far*) role=builder-far;; esac
  echo "Started job $role-$n (role: $role, machine: local, branch: feat/cart)"; echo "Head: $(cat "${p.root}/head")";;
*"'status'"*) printf 'Status: done\\nHead: %s\\n' "$(cat "${p.root}/head")";;
*"'result'"*) printf 'Verdict: FAIL %s\\n' "$(cat "${p.root}/head")";;
esac`);
    return () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
  }
  const start = (p: Project, role: string, extra: string[] = []): Out => p.crew(["start", "--role", role, "--brief", join(p.root, "brief.md"), "--branch", "feat/cart", ...extra]);

  test("their FAILs count, and each report is fetched once", () => {
    const p = new Project();
    const calls = remote(p, p.push("feat/cart", { from: "main" }));
    start(p, "reviewer-far");
    p.next("feat/cart");
    writeFileSync(join(p.root, "head"), p.git("rev-parse", "feat/cart"));
    start(p, "reviewer-far");

    expect(start(p, "builder").err.code).toBe("TWO_FAILED_REVIEWS");
    const asked = calls().length;
    expect(start(p, "builder").err.code).toBe("TWO_FAILED_REVIEWS");
    expect(calls().length).toBe(asked);
  });

  test("a machine that does not answer stops the start; a recorded new approach needs no answer", () => {
    const p = new Project();
    remote(p, p.push("feat/cart", { from: "main" }));
    start(p, "reviewer-far");
    writeFileSync(join(p.root, "down"), "");
    const r = start(p, "builder");
    expect(r.err.code).toBe("REVIEWS_UNREADABLE");
    expect(r.err.message).toContain("no route to host");
    expect(start(p, "builder", ["--new-approach", "split in two"]).code).toBe(0);
  });

  test("the reason reaches a builder there, and later builders there get the one that holds", () => {
    const p = new Project();
    const calls = remote(p, p.push("feat/cart", { from: "main" }));
    p.failTwice("feat/cart");
    expect(start(p, "builder-far").err.code).toBe("TWO_FAILED_REVIEWS");
    expect(calls()).toEqual([]);

    expect(start(p, "builder-far", ["--new-approach", "it's split"]).code).toBe(0);
    expect(p.record("builder-far-0").newApproach).toBe("it's split");
    expect(start(p, "builder-far").code).toBe(0);
    const starts = calls().filter((c) => c.includes("'start'"));
    expect(starts.map((c) => c.includes(`'--new-approach' 'it'\\''s split'`))).toEqual([true, true]);
  });
});
