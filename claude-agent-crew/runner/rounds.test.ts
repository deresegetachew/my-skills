import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type FakeGh, makeFakeGh } from "./gh_fake.ts";
import type { JobRecord } from "./types.ts";

// The rule that two failed reviews stop the patching, end to end: a real repository with an origin, jobs started with
// `crew start`, a fake `claude` and a fake `ssh`.

setDefaultTimeout(60_000); // each test runs real git and several runner processes

const CREW_TS = resolve(import.meta.dir, "crew.ts");
const FAIL = "Verdict: FAIL HEAD_SHA\nThe total is wrong.";
const PASS = "Verdict: PASS HEAD_SHA";
const fakes: FakeGh[] = [];
afterEach(() => {
  for (const gh of fakes.splice(0)) gh.remove();
});

interface Out {
  code: number;
  out: string;
  err: { code: string; message: string; fix: string };
}

class Project {
  private readonly gh = makeFakeGh();
  readonly root = realpathSync(this.gh.dir);
  readonly repo = join(this.root, "repo");
  private readonly env: Record<string, string>;
  private changes = 0;

  constructor() {
    fakes.push(this.gh);
    this.env = { ...this.gh.env, HOME: this.root, GIT_CONFIG_GLOBAL: join(this.root, "gitconfig") };
    writeFileSync(join(this.root, "gitconfig"), "[user]\nname=T\nemail=t@example.com\n[commit]\ngpgsign=false\n");
    writeFileSync(join(this.root, "brief.md"), "Fix the cart.\n");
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

  /** Runs a command as ssh would on this machine, with the skill installed for its user. */
  shell(command: string): string {
    mkdirSync(join(this.root, ".claude", "skills"), { recursive: true });
    symlinkSync(resolve(import.meta.dir, ".."), join(this.root, ".claude", "skills", "claude-agent-crew"));
    const p = Bun.spawnSync(["bash", "-c", command], { env: this.env, stdout: "pipe", stderr: "pipe" });
    return p.stdout.toString() + p.stderr.toString();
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

  /** Merges the branch through `merge-when-green`, after a passed review, and deletes it. */
  merge(branch: string): void {
    const headRefOid = this.git("rev-parse", branch);
    this.review(branch, PASS);
    const build = { name: "build", workflowName: "CI", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-12-20T10:00:00Z" };
    this.gh.reply("pr view", { number: 1, state: "OPEN", isDraft: false, headRefOid, headRefName: branch, statusCheckRollup: [build] });
    this.gh.reply("pr merge", "");
    expect(this.crew(["merge-when-green", "1", "--require", "build"]).code).toBe(0);
    this.git("branch", "-D", branch);
    this.git("push", "-q", "origin", "--delete", branch);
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

describe("which branch a review is of is written down when it starts", () => {
  test("a review by commit counts for the branch it was the tip of, also after a force push", () => {
    const p = new Project();
    const id = p.review(p.push("feat/cart", { from: "main" }), FAIL);
    expect(p.record(id).reviewOf).toBe("feat/cart");
    p.review(p.push("feat/cart", { amend: true }), FAIL);
    p.push("feat/cart", { amend: true });
    p.push("feat/other", { from: "main" });
    expect(p.run("builder", "feat/other").code).toBe(0);
    expect(p.run("builder", "feat/cart").err.code).toBe("TWO_FAILED_REVIEWS");
  });

  const parents: Record<string, (p: Project) => void> = {
    "is still open": () => {},
    "was squash-merged and deleted, with the child rebased onto main": (p) => {
      p.git("merge", "-q", "--squash", "feat/one");
      p.git("commit", "-qm", "one (#1)");
      p.git("push", "-q", "origin", "main");
      p.git("rebase", "-q", "--onto", "main", "feat/one", "feat/two");
      p.git("push", "-q", "--force", "origin", "feat/two");
      p.git("checkout", "-q", "main");
      p.git("branch", "-D", "feat/one");
      p.git("push", "-q", "origin", "--delete", "feat/one");
    },
    "was reset": (p) => {
      p.git("branch", "-f", "feat/one", "main");
      p.push("feat/one");
    },
  };
  for (const [what, change] of Object.entries(parents)) {
    test(`a branch stacked on a failed one is not refused for its parent's failures, when the parent ${what}`, () => {
      const p = new Project();
      p.review(p.push("feat/one", { from: "main" }), FAIL);
      p.review(p.push("feat/one"), FAIL);
      expect(p.run("builder", "feat/one").err.code).toBe("TWO_FAILED_REVIEWS");
      p.push("feat/one");
      p.push("feat/two", { from: "feat/one" });
      change(p);
      expect(p.run("builder", "feat/two").code).toBe(0);
    });
  }

  test("a branch whose name a merged pull request used before starts from zero", () => {
    const p = new Project();
    p.push("feat/cart", { from: "main" });
    p.failTwice("feat/cart");
    p.next("feat/cart");
    p.merge("feat/cart");
    p.push("feat/cart", { from: "main" });
    p.review("feat/cart", FAIL);
    expect(p.run("builder", "feat/cart").code).toBe(0);
    p.next("feat/cart");
    p.review("feat/cart", FAIL);
    expect(p.run("builder", "feat/cart").err.code).toBe("TWO_FAILED_REVIEWS");
  });

  test("a commit that is no branch's tip, or two branches', needs --of: without it start says the review will not count", () => {
    const p = new Project();
    const old = p.push("feat/cart", { from: "main" });
    p.git("push", "-q", "origin", "feat/cart:feat/copy");
    for (const [what, expected] of [["two tips", "feat/copy"], ["no tip", "no branch"]] as const) {
      if (what === "no tip") {
        p.next("feat/cart");
        p.git("push", "-q", "origin", "--delete", "feat/copy");
      }
      const r = p.run("reviewer", old, [], FAIL);
      expect(r.out).toContain("will not count");
      expect(r.out).toContain(expected);
      expect(r.out).toContain("--of <branch>");
      expect(p.record(/^Job: (\S+)/m.exec(r.out)?.[1] ?? "").reviewOf).toBeUndefined();
    }
    const named = p.run("reviewer", old, ["--of", "origin/feat/cart"], FAIL);
    expect(named.out).toContain("Review of: feat/cart\n");
    expect(p.record(/^Job: (\S+)/m.exec(named.out)?.[1] ?? "").reviewOf).toBe("feat/cart");
    expect(p.run("builder", "feat/cart", ["--of", "feat/cart"]).err.code).toBe("OF_NOT_USED");
  });

  test("--of with a branch that is neither here nor on origin is refused, with the names that look alike", () => {
    const p = new Project();
    p.push("feat/cart", { from: "main" });
    p.push("fix/login", { from: "main" });
    p.git("push", "-q", "origin", "feat/cart:feat/cart-2"); // on origin only
    const { err } = p.run("reviewer", "feat/cart", ["--of", "feat/crat"], FAIL);
    expect(err.code).toBe("OF_UNKNOWN");
    expect(err.fix).toContain("feat/cart");
    expect(err.fix).not.toContain("fix/login");
    expect(existsSync(join(p.repo, ".crew", "jobs"))).toBe(false);
    expect(p.run("reviewer", "feat/cart", ["--of", "feat/cart-2"], FAIL).out).toContain("Review of: feat/cart-2\n");
  });

  test("when origin does not answer, start says that within 10 seconds, and the review still runs", () => {
    const p = new Project();
    const head = p.push("feat/cart", { from: "main" });
    p.script("ssh", "exec sleep 30");
    p.git("remote", "set-url", "origin", "ssh://git@example.com/repo.git");
    const from = performance.now();
    const r = p.run("reviewer", head, [], FAIL);
    expect(performance.now() - from).toBeLessThan(20_000);
    expect(r.code).toBe(0);
    expect(r.out).toContain("origin did not answer");
    expect(r.out).not.toContain("no branch on origin");
    expect(p.run("reviewer", head, ["--of", "feat/crat"], FAIL).err.message).toContain("origin did not answer");
  });

  test("--continue of a review keeps its branch, and with another read-only role it starts as before", () => {
    const p = new Project();
    p.push("feat/cart", { from: "main" });
    const id = p.review("feat/cart", FAIL);
    for (const role of ["reviewer", "researcher"]) {
      const r = p.crew(["start", "--role", role, "--brief", join(p.root, "brief.md"), "--continue", id]);
      expect({ role, code: r.code, error: r.err.code }).toEqual({ role, code: 0, error: "" });
      expect(r.out.includes("Review of: feat/cart\n")).toBe(role === "reviewer");
      p.crew(["wait", /Started job (\S+)/.exec(r.out)?.[1] ?? ""]);
    }
  });

  test("400 old reviews add less than half a second to a start", () => {
    const p = new Project();
    p.push("feat/cart", { from: "main" });
    const job = p.record(p.review("feat/cart", FAIL));
    // No brief: the start ends right after the count.
    const once = (): number => {
      const from = performance.now();
      expect(p.crew(["start", "--role", "builder", "--brief", "none.md", "--branch", "feat/cart"]).err.code).toBe("BRIEF_NOT_FOUND");
      return performance.now() - from;
    };
    const best = (): number => Math.min(once(), once(), once());
    const before = best();
    for (let n = 0; n < 400; n++) {
      const old = { ...job, id: `reviewer-old-${n}`, branch: `feat/old-${n}`, reviewOf: `feat/old-${n}`, ...(n % 2 ? { remotePath: "/srv/repo", machineTarget: "false", resultText: null } : {}) };
      writeFileSync(join(p.repo, ".crew", "jobs", `${old.id}.json`), JSON.stringify(old));
    }
    expect(best() - before).toBeLessThan(500);
  });
});

describe("jobs on another machine", () => {
  /** An ssh that logs each command and plays the remote runner; its review answers with `line`. */
  function remote(p: Project, line = "Verdict: FAIL HEAD"): () => string[] {
    const log = join(p.root, "ssh.log");
    p.script("ssh", `cmd="\${@: -1}"; head=$(git -C "${p.repo}" rev-parse feat/cart); line="${line}"
printf '%s\\n' "$cmd" | tr '\\n' ' ' >> "${log}"; echo >> "${log}"
[ -f "${p.root}/down" ] && { echo "no route to host" >&2; exit 255; }
case "$cmd" in
*"'start'"*) n=$(cat "${p.root}/n" 2>/dev/null || echo 0); echo $((n + 1)) > "${p.root}/n"
  role=reviewer-far; case "$cmd" in *builder-far*) role=builder-far;; esac
  echo "Started job $role-$n (role: $role, machine: local, branch: feat/cart)"; echo "Head: $head";;
*"'wait'"*) echo "Job done."; echo "\${line//HEAD/$head}";;
*"'status'"*) echo "Status: done"; echo "Head: $head"; echo "\${line//HEAD/$head}";;
*"'result'"*) echo "\${line//HEAD/$head}";;
esac`);
    return () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
  }
  const start = (p: Project, role: string, extra: string[] = []): Out => p.crew(["start", "--role", role, "--brief", join(p.root, "brief.md"), "--branch", "feat/cart", ...extra]);

  test("their verdict is kept when wait, status, result or run first sees them finished: counting asks no machine", () => {
    for (const command of ["wait", "status", "result", "run"]) {
      const p = new Project();
      p.push("feat/cart", { from: "main" });
      const calls = remote(p);
      for (const n of [0, 1]) {
        if (n === 1) p.next("feat/cart");
        if (command === "run") p.review("feat/cart", "", "reviewer-far");
        else {
          start(p, "reviewer-far");
          p.crew([command, `reviewer-far-${n}`]);
        }
        expect(p.record(`reviewer-far-${n}`).reviewOf).toBe("feat/cart");
      }
      const asked = calls().length;
      expect({ command, code: start(p, "builder").err.code }).toEqual({ command, code: "TWO_FAILED_REVIEWS" });
      expect(calls().length).toBe(asked);
    }
  });

  test("a finished review nobody read is fetched once, and only when it is of this branch", () => {
    const p = new Project();
    p.push("feat/cart", { from: "main" });
    p.push("feat/other", { from: "main" });
    const calls = remote(p, "Status: DONE");
    start(p, "reviewer-far");
    const asked = calls().length;
    expect(p.run("builder", "feat/other").code).toBe(0);
    expect(calls().length).toBe(asked);
    expect(p.run("builder", "feat/cart").code).toBe(0);
    const once = calls().length;
    expect(once).toBeGreaterThan(asked);
    expect(p.run("builder", "feat/cart").code).toBe(0);
    expect(calls().length).toBe(once);
  });

  test("a verdict in bold counts, from a local job and through the other machine's own commands", () => {
    const p = new Project();
    p.push("feat/cart", { from: "main" });
    const id = p.review("feat/cart", "**Verdict: FAIL HEAD_SHA**\nThe total is wrong.");
    const head = p.git("rev-parse", "feat/cart");
    expect(p.crew(["result", id]).out.split("\n")[0]).toBe(`**Verdict: FAIL ${head}**`);
    for (const command of ["wait", "status"]) expect(p.crew([command, id]).out).toContain(`Verdict: FAIL ${head}\n`);
    p.next("feat/cart");
    remote(p, "**Verdict: FAIL HEAD**");
    start(p, "reviewer-far");
    p.crew(["result", "reviewer-far-0"]);
    expect(start(p, "builder").err.code).toBe("TWO_FAILED_REVIEWS");
  });

  test("a machine that does not answer stops the start; a recorded new approach needs no answer", () => {
    const p = new Project();
    p.push("feat/cart", { from: "main" });
    remote(p);
    start(p, "reviewer-far");
    writeFileSync(join(p.root, "down"), "");
    const r = start(p, "builder");
    expect(r.err.code).toBe("REVIEWS_UNREADABLE");
    expect(r.err.message).toContain("no route to host");
    expect(start(p, "builder", ["--new-approach", "split in two"]).code).toBe(0);
  });

  test("this machine counts for a builder there: the reason goes with that job, and the other runner does not count again", () => {
    const p = new Project();
    p.push("feat/cart", { from: "main" });
    const calls = remote(p);
    p.failTwice("feat/cart");
    expect(start(p, "builder-far").err.code).toBe("TWO_FAILED_REVIEWS");
    expect(calls()).toEqual([]);
    expect(start(p, "builder-far", ["--new-approach", "it's split"]).code).toBe(0);
    expect(p.record("builder-far-0").newApproach).toBe("it's split");
    expect(start(p, "builder-far").code).toBe(0);
    const starts = calls().filter((c) => c.includes("'start'"));
    expect(starts.map((c) => c.includes(`'--new-approach' 'it'\\''s split'`))).toEqual([true, false]);

    // The command ssh was given, run in a repository that knows the failures but not the new approach.
    const there = new Project();
    there.push("feat/cart", { from: "main" });
    there.failTwice("feat/cart");
    const ran = there.shell((starts[1] ?? "").replace("/srv/repo", there.repo).replace(/'--brief' '[^']+'/, `'--brief' '${there.root}/brief.md'`));
    expect(ran).toContain("Started job builder-far");
  });
});
