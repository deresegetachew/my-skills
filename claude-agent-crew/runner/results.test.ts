import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type FakeGh, makeFakeGh } from "./gh_fake.ts";

// `crew results`, end to end: a real repository, job records, a merge through `merge-when-green` with a fake `gh`.

setDefaultTimeout(60_000);

const CREW_TS = join(import.meta.dir, "crew.ts");
const HOUR = 3_600_000;
const fakes: FakeGh[] = [];
afterEach(() => {
  while (fakes.length > 0) fakes.pop()?.remove();
});

interface Out {
  code: number;
  out: string;
  err: string;
}

class Project {
  readonly gh = makeFakeGh();
  readonly repo = join(this.gh.dir, "repo");
  readonly results = join(this.repo, ".crew", "results.jsonl");
  private made = 0;

  constructor(roles: Record<string, unknown> = {}) {
    fakes.push(this.gh);
    mkdirSync(join(this.repo, ".claude"), { recursive: true });
    writeFileSync(join(this.repo, ".claude", "crew.json"), JSON.stringify({ roles, machines: { pc: "ssh u@pc" }, paths: { pc: "/srv/repo" } }));
    this.git("init", "-q", "-b", "main");
    this.git("config", "user.email", "t@example.com");
    this.git("config", "user.name", "T");
    this.git("config", "commit.gpgsign", "false");
    this.git("add", ".");
    this.git("commit", "-qm", "start");
    this.gh.reply("pr merge", "");
  }

  git(...args: string[]): string {
    const r = Bun.spawnSync(["git", ...args], { cwd: this.repo, stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
    return r.stdout.toString().trim();
  }

  crew(...args: string[]): Out {
    const p = Bun.spawnSync([process.execPath, CREW_TS, ...args], { cwd: this.repo, env: { ...this.gh.env, HOME: this.gh.dir }, stdout: "pipe", stderr: "pipe" });
    return { code: p.exitCode ?? 1, out: p.stdout.toString(), err: p.stderr.toString() };
  }

  branch(name: string): string {
    this.git("checkout", "-q", "-B", name, "main");
    this.git("commit", "-q", "--allow-empty", "-m", name);
    return this.git("rev-parse", "HEAD");
  }

  /** A finished job's record, as the runner writes it. */
  job(role: string, over: Record<string, unknown> = {}): string {
    const id = `${role}-${++this.made}`;
    const record = { id, role, worker: "claude", model: "sonnet", machine: "local", machineTarget: "local", remotePath: null, branch: null, worktree: this.repo, briefFile: "", pid: 1, start: ago(1), end: ago(1), exit: 0, status: "done", conversationId: null, continuedFrom: null, logFile: "", stdoutFile: "", resultText: "Status: DONE", error: null, ...over };
    mkdirSync(join(this.repo, ".crew", "jobs"), { recursive: true });
    writeFileSync(join(this.repo, ".crew", "jobs", `${id}.json`), JSON.stringify(record));
    return id;
  }

  review(reviewOf: string, head: string, verdict: string, over: Record<string, unknown> = {}): string {
    return this.job("reviewer", { branch: head, head, reviewOf, resultText: `Verdict: ${verdict} ${head}`, ...over });
  }

  merge(pr: string, branch: string, head: string, view: Record<string, unknown> = {}): Out {
    const build = { __typename: "CheckRun", name: "build", workflowName: "CI", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-12-20T10:00:00Z" };
    this.gh.reply("pr view", { number: Number(pr), state: "OPEN", isDraft: false, headRefOid: head, headRefName: branch, statusCheckRollup: [build], ...view });
    return this.crew("merge-when-green", pr, "--require", "build");
  }

  /** The cells of the table's rows that start with this text. */
  row(start: string, out = this.crew("results").out): string[][] {
    return out.split("\n").filter((l) => l.startsWith(start)).map((l) => l.split(/ {2,}/));
  }
}

const ago = (hours: number): string => new Date(Date.now() - hours * HOUR).toISOString();
const minute = (iso: string): string => `${iso.slice(0, 16)}Z`;

describe("crew results", () => {
  test("a merge is recorded with its branch's jobs: rounds, failed reviews, hours, cost and what built it", () => {
    const p = new Project();
    const old = p.branch("feat/cart");
    p.job("builder", { branch: "feat/cart", start: ago(5), machine: "pc", costUsd: 1.5 });
    p.review("feat/cart", old, "FAIL", { start: ago(4), costUsd: 0.25 });
    p.review("feat/cart", old, "FAIL", { start: ago(4), costUsd: 0.25 });
    p.job("builder", { branch: "feat/cart", start: ago(3), machine: "pc", status: "error", costUsd: 0.25 });
    p.job("builder", { branch: "feat/cart", start: ago(3), machine: "pc", status: "attention", costUsd: 0.25 });
    p.review("feat/cart", old, "FAIL", { status: "running", resultText: null, costUsd: 0 });
    p.job("builder", { branch: "feat/cart", start: ago(2), machine: "pc", costUsd: 1 });
    p.job("researcher", { branch: "feat/cart", costUsd: 0.5 });
    p.job("builder", { branch: "feat/other", start: ago(50), costUsd: 9 });
    p.git("commit", "-q", "--allow-empty", "-m", "fix");
    const head = p.git("rev-parse", "HEAD");
    p.review("feat/cart", head, "PASS");
    p.review("feat/other", old, "FAIL");
    expect(p.merge("12", "feat/cart", head).code).toBe(0);

    expect(p.row("#12")).toEqual([["#12", "remote job, sonnet", "2", "3", "1", "5.0", "$4.00 + 1 not known", "0"]]);
  });

  test("setups are compared on their averages, and a job stays with the first pull request it was merged with", () => {
    const p = new Project();
    // The first was started 10 hours ago and merged 8 hours ago, the second started 4 hours ago and merged now.
    for (const [pr, start, costUsd] of [["1", 10, 1], ["2", 4, 2]] as const) {
      const head = p.branch("feat/again");
      p.job("builder", { branch: "feat/again", start: ago(start), machine: "pc", costUsd });
      p.review("feat/again", head, "PASS", { start: ago(start - 1), costUsd: 0.5 });
      expect(p.merge(pr, "feat/again", head).code).toBe(0);
      if (pr === "1") writeFileSync(p.results, readFileSync(p.results, "utf8").replace(/"at":"[^"]+"/, `"at":"${ago(8)}"`));
    }
    const head = p.branch("feat/sub");
    p.review("feat/sub", head, "PASS", { costUsd: 0.5 });
    p.merge("3", "feat/sub", head);
    p.crew("results", "add", "3", "--round", "build", "--model", "opus", "--start", minute(ago(10)), "--cost", "4");
    p.crew("results", "add", "3", "--round", "review", "--model", "opus", "--start", minute(ago(9)), "--failed");

    const { out } = p.crew("results");
    expect(p.row("#3", out)).toEqual([["#3", "subagent, opus", "1", "2", "1", "10.0", "$4.50 + 1 not known", "0"]]);
    expect(p.row("remote job, sonnet", out)).toEqual([["remote job, sonnet", "2", "1.0", "1.0", "0.0", "3.0", "$2.00", "0.0"]]);
    expect(p.row("subagent, opus", out)).toEqual([["subagent, opus", "1", "1.0", "2.0", "1.0", "10.0", "not known", "0.0"]]);
  });

  test("a mistake found after merging is counted and listed with who found it; adding it twice keeps one", () => {
    const p = new Project();
    const head = p.branch("feat/cart");
    p.review("feat/cart", head, "PASS");
    p.merge("12", "feat/cart", head);
    const add = ["results", "add", "#12", "--mistake", "the total is wrong\non an empty cart", "--found-by", "the human"];
    expect(p.crew(...add).out).toContain("Recorded for pull request 12");
    expect(p.crew(...add).out).toContain("Already recorded");

    const { out } = p.crew("results");
    expect(p.row("#12 ", out)[0]?.at(-1)).toBe("1");
    expect(out).toContain("#12: the total is wrong on an empty cart (found by the human)");
    const round = ["results", "add", "12", "--round", "build", "--model", "opus", "--start", minute(ago(3))];
    p.crew(...round);
    expect(p.crew(...round).out).toContain("Already recorded");
    expect(p.row("#12 ")[0]?.slice(1, 3)).toEqual(["subagent, opus", "1"]);
  });

  test("what cannot be recorded is refused, and nothing is written", () => {
    const p = new Project();
    const round = ["--round", "build", "--model", "opus"];
    for (const args of [
      [], ["--mistake", "x"], ["--mistake", " ", "--found-by", "me"], ["--mistake", "x", "--found-by", "me", "--model", "opus"],
      round, [...round, "--start", "yesterday"], [...round, "--start", "2999-01-01T10:00"], [...round, "--start", "2026-12-01T10:00", "--cost", "cheap"],
      [...round, "--start", "2026-12-01T10:00", "--failed"], ["--round", "fix", "--model", "opus", "--start", "2026-12-01T10:00"], ["--round", "build", "--start", "2026-12-01T10:00"],
    ]) {
      const err = JSON.parse(p.crew("results", "add", "12", ...args).err) as { code: string; fix: string };
      expect({ args, code: err.code }).toEqual({ args, code: "INVALID_RESULT" });
      expect(err.fix.length).toBeGreaterThan(0);
    }
    expect(p.crew("results", "add", "twelve", "--mistake", "x", "--found-by", "me").err).toContain("INVALID_PR");
    expect(existsSync(join(p.repo, ".crew", "results.jsonl"))).toBe(false);
    expect(p.crew("results").out).toContain("No results yet");
  });

  test("a finished review whose report nobody fetched is not known, never no failure; seen or averaged, it is said", () => {
    const p = new Project();
    const head = p.branch("feat/cart");
    p.review("feat/cart", head, "PASS");
    const far = { machine: "pc", machineTarget: "false", remotePath: "/srv/repo", resultText: null };
    p.review("feat/cart", "a".repeat(40), "", far);
    p.review("feat/cart", "b".repeat(40), "", { ...far, verdict: `Verdict: FAIL ${"b".repeat(40)}` });
    p.job("builder", { branch: "feat/cart" });
    p.merge("12", "feat/cart", head);
    const { out } = p.crew("results");
    expect(p.row("#12", out)[0]?.[4]).toBe("1 + 1 not known");
    expect(p.row("local job", out)[0]?.[4]).toBe("not known");
  });

  test("jobs that name no branch are said under the table, for the pull requests they may belong to", () => {
    const p = new Project();
    const head = p.branch("feat/cart");
    p.job("builder", { branch: "feat/cart", start: ago(3) });
    p.review("feat/cart", head, "PASS", { start: ago(1) });
    p.job("reviewer", { branch: head, head, start: ago(2) }); // from before reviewOf
    p.job("auditor", { branch: head, head, start: ago(2) }); // started by a commit
    p.job("auditor", { branch: "origin/feat/cart", start: ago(2), costUsd: 2 }); // named: counted
    p.job("reviewer", { start: ago(2) }); // the check of a brief names no version
    p.job("reviewer", { branch: head, head, start: ago(30) }); // before this pull request
    p.merge("12", "feat/cart", head);
    p.review("feat/quiet", p.branch("feat/quiet"), "PASS", { start: ago(0) });
    p.crew("results", "add", "13", "--mistake", "x", "--found-by", "me");
    const { out } = p.crew("results");
    expect(p.row("#12", out)[0]?.[6]).toBe("$2.00 + 2 not known");
    const line = out.split("\n").find((l) => l.includes("not counted")) ?? "";
    expect(line).toStartWith("2 jobs are ");
    expect(line).toContain("#12");
    expect(line).not.toContain("#13");
  });

  test("with every job on a branch, nothing is said about others", () => {
    const p = new Project();
    const head = p.branch("feat/cart");
    p.review("feat/cart", head, "PASS");
    p.merge("12", "feat/cart", head);
    expect(p.crew("results").out).not.toContain("not counted");
  });

  test("a refused merge records nothing, and one that cannot be recorded still merges and says so", () => {
    const p = new Project();
    const head = p.branch("feat/cart");
    p.review("feat/cart", head, "PASS");
    p.gh.reply("pr merge", "", { exit: 1, stderr: "the rule on main refused it" });
    expect(p.merge("12", "feat/cart", head).err).toContain("MERGE_FAILED");
    expect(existsSync(p.results)).toBe(false);

    p.gh.reply("pr merge", "", { exit: 0 });
    mkdirSync(p.results);
    const res = p.merge("12", "feat/cart", head);
    expect(res.code).toBe(0);
    expect(res.out).toContain("Merged #12");
    expect(res.err).toContain("not recorded");
  });

  test("a half-written last line does not swallow the next record, and a line that is there twice counts once", () => {
    const p = new Project();
    const mistake = ["results", "add", "13", "--mistake", "x", "--found-by", "me"];
    expect(p.crew(...mistake).out).toContain("No merge of pull request 13");
    writeFileSync(p.results, `${readFileSync(p.results, "utf8").repeat(2)}{"kind":"mer`);
    p.crew(...mistake.with(4, "y"));
    const shown = p.crew("results");
    expect(p.row("#13 ", shown.out)[0]?.slice(5)).toEqual(["no merge", "not known", "2"]);
    expect(shown.out.match(/^#13: .*$/gm)).toEqual(["#13: x (found by me)", "#13: y (found by me)"]);
    expect(shown.err).toContain("1 line(s)");
  });
});

describe("what a job cost", () => {
  const script = (p: Project, name: string, body: string): void => {
    writeFileSync(join(p.gh.dir, "bin", name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(p.gh.dir, "bin", name), 0o755);
  };
  const record = (p: Project, id: string): { costUsd?: number } => JSON.parse(readFileSync(join(p.repo, ".crew", "jobs", `${id}.json`), "utf8")) as { costUsd?: number };

  test("is kept with the job and printed by wait and status, also for a job on another machine", () => {
    const p = new Project({ builder: { worker: "claude", machine: "local" } });
    script(p, "claude", `cat > /dev/null; echo '{"type":"result","result":"Status: DONE","total_cost_usd":0.4217}'`);
    writeFileSync(join(p.gh.dir, "brief.md"), "Fix it.\n");
    const id = /Started job (\S+)/.exec(p.crew("start", "--role", "builder", "--brief", join(p.gh.dir, "brief.md")).out)?.[1] ?? "";
    expect(p.crew("wait", id).out).toContain("Cost: $0.4217");
    expect(p.crew("status", id).out).toContain("Cost: $0.4217");
    expect(record(p, id).costUsd).toBe(0.4217);

    script(p, "ssh", `case "\${@: -1}" in *"'status'"*) echo "Status: done";; esac; echo "Cost: $1.2000"`.replace("$1.2", "\\$1.2").replace("esac;", "esac; [[ \"\${@: -1}\" == *\"'result'\"* ]] && exec >&2;"));
    for (const command of ["wait", "status", "result"]) {
      const far = p.job("builder", { machine: "pc", machineTarget: "ssh u@pc", remotePath: "/srv/repo", status: "running" });
      p.crew(command, far);
      expect(record(p, far).costUsd).toBe(1.2);
    }
  });

  test("a runner there that is older than a flag: update the skill, not the ssh connection", () => {
    const p = new Project({ builder: { worker: "claude", machine: "pc" } });
    writeFileSync(join(p.gh.dir, "brief.md"), "Fix it.\n");
    script(p, "ssh", `[[ "\${@: -1}" == *"'start'"* ]] || exit 0; echo '{"code":"UNKNOWN_FLAG","message":"Unknown flag."}' >&2; exit 1`);
    const err = JSON.parse(p.crew("start", "--role", "builder", "--brief", join(p.gh.dir, "brief.md"), "--branch", "feat/a", "--new-approach", "split").err) as { code: string; fix: string };
    expect(err.code).toBe("REMOTE_SKILL_OLD");
    expect(err.fix).toContain("Update the skill on pc");
    expect(err.fix).toContain("`ssh u@pc 'git -C ~/.claude/skills/claude-agent-crew pull --ff-only'`");
  });
});
