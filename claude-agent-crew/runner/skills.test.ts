import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { JobRecord, SkillRoute, UsageRecord } from "./types.ts";

const CREW_TS = resolve(import.meta.dir, "crew.ts");
const roots: string[] = [];
setDefaultTimeout(60_000); // each job is several processes; a busy machine needs longer than 5 s
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Env {
  root: string;
  repo: string;
  home: string;
  env: Record<string, string>;
}

const ROUTES: SkillRoute[] = [
  { roles: ["design-check"], skills: ["screen-check"] },
  { roles: ["builder", "*-reviewer"], paths: ["apps/api/**"], skills: ["api-style"] },
  { paths: ["*.tsx"], skills: ["screen-check"] },
];

function put(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
}

function skill(dir: string, name: string, description = `About ${name}.`): void {
  put(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`);
}

function git(t: Env, args: string[], cwd = t.repo): string {
  const r = Bun.spawnSync(["git", ...args], { cwd, env: t.env, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

function commitAll(t: Env, cwd = t.repo): void {
  git(t, ["add", "-A"], cwd);
  git(t, ["commit", "-q", "-m", "change"], cwd);
}

function writeConfig(t: Env, skillRoutes: unknown): void {
  const claude = { worker: "claude", machine: "local" };
  const roles = {
    builder: claude,
    "builder-cheap": { ...claude, agent: "builder" },
    "api-reviewer": claude,
    "design-check": claude,
    researcher: claude,
    agyist: { worker: "agy", machine: "local", agent: "builder" },
    far: { ...claude, machine: "pc" },
  };
  const config = { roles, machines: { pc: "ssh u@pc" }, paths: { pc: "/srv/repo" }, skillRoutes };
  put(join(t.repo, ".claude", "crew.json"), JSON.stringify(config));
}

/** A repo with two skills (null: no `skillRoutes` in its config), a fake `claude` and `agy` that record what they were given, and an API and a screen file. */
function setup(skillRoutes: unknown = ROUTES): Env {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "crew-skills-")));
  roots.push(root);
  const t: Env = {
    root,
    repo: join(root, "repo"),
    home: join(root, "home"),
    env: {
      ...(process.env as Record<string, string>),
      HOME: join(root, "home"),
      PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
      GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
    },
  };
  delete t.env.CLAUDE_CONFIG_DIR;
  put(join(root, "gitconfig"), "[user]\nname=T\nemail=t@example.com\n[commit]\ngpgsign=false\n[protocol \"file\"]\nallow=always\n");
  mkdirSync(t.home, { recursive: true });
  mkdirSync(t.repo, { recursive: true });
  git(t, ["init", "-q", "-b", "main"]);
  writeConfig(t, skillRoutes ?? undefined);
  skill(join(t.repo, ".claude", "skills"), "api-style");
  skill(join(t.repo, ".claude", "skills"), "screen-check");
  put(join(t.repo, "apps", "api", "cart.ts"), "export {};\n");
  put(join(t.repo, "apps", "web", "cart.tsx"), "export {};\n");
  commitAll(t);
  fakeWorker(t, "");
  put(join(root, "bin", "agy"), `#!/usr/bin/env bash\nprintf '%s\\0' "$@" > "${root}/args"\necho '{"result":"Status: DONE","conversation_id":"c","num_turns":2}'\n`);
  chmodSync(join(root, "bin", "agy"), 0o755);
  return t;
}

/** `transcript` is what the fake session leaves in ~/.claude/projects, one JSON line per tool call. */
function fakeWorker(t: Env, transcript: string): void {
  put(join(t.root, "transcript"), transcript);
  put(
    join(t.root, "bin", "claude"),
    `#!/usr/bin/env bash
printf '%s\\0' "$@" > "${t.root}/args"
cat > "${t.root}/stdin"
printf '%s' "$CREW_WITHOUT_SKILLS" > "${t.root}/without"
while [ $# -gt 0 ]; do [ "$1" = --session-id ] && sid=$2; shift; done
if [ -s "${t.root}/transcript" ]; then
  mkdir -p "$HOME/.claude/projects/p" && sed "s#WT#$PWD#g" "${t.root}/transcript" > "$HOME/.claude/projects/p/$sid.jsonl"
fi
echo '{"type":"result","is_error":false,"result":"Verdict: PASS aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","session_id":"'$sid'","num_turns":7,"total_cost_usd":0.5,"usage":{"input_tokens":3}}'
`,
  );
  chmodSync(join(t.root, "bin", "claude"), 0o755);
}

function toolCall(id: string, name: string, input: Record<string, string>): string {
  return `${JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } })}\n`;
}

interface Ran {
  code: number;
  out: string;
  err: { code: string; message: string; fix: string } | null;
}

function crew(t: Env, args: string[], cwd = t.repo): Ran {
  const p = Bun.spawnSync([process.execPath, CREW_TS, ...args], { cwd, env: t.env, stdout: "pipe", stderr: "pipe" });
  const stderr = p.stderr.toString().trim();
  return { code: p.exitCode ?? 1, out: p.stdout.toString(), err: stderr ? (JSON.parse(stderr) as Ran["err"]) : null };
}

/** Runs a job to its end with `crew run` and returns its record, what it printed and what the worker was sent. */
function job(t: Env, role: string, brief: string, extra: string[] = []): { out: string; record: JobRecord; prompt: string; args: string[] } {
  put(join(t.root, "brief.md"), brief);
  const r = crew(t, ["run", "--role", role, "--brief", join(t.root, "brief.md"), ...extra]);
  if (r.code !== 0) throw new Error(`crew run: ${JSON.stringify(r)}`);
  const id = /^Job: (\S+)/m.exec(r.out)?.[1] ?? "";
  const record = JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${id}.json`), "utf8")) as JobRecord;
  const args = readFileSync(join(t.root, "args"), "utf8").split("\0");
  const stdin = join(t.root, "stdin");
  return { out: r.out, record, args, prompt: existsSync(stdin) ? readFileSync(stdin, "utf8") : "" };
}

function start(t: Env, role: string, brief = "Do it.\n", extra: string[] = []): Ran {
  put(join(t.root, "brief.md"), brief);
  return crew(t, ["start", "--role", role, "--brief", join(t.root, "brief.md"), ...extra]);
}

const given = (r: JobRecord): string[] => (r.skills?.given ?? []).map((s) => s.name);

function lastUsage(t: Env): UsageRecord {
  const lines = readFileSync(join(t.repo, ".crew", "usage.jsonl"), "utf8").trim().split("\n");
  return JSON.parse(lines.at(-1) ?? "") as UsageRecord;
}

/** Moves api-style into another repository, linked back through a git submodule. */
function linkThroughSubmodule(t: Env): string {
  const lib = join(t.root, "lib");
  skill(lib, "api-style");
  git(t, ["init", "-q", "-b", "main"], lib);
  commitAll(t, lib);
  git(t, ["submodule", "--quiet", "add", lib, "vendor/lib"]);
  rmSync(join(t.repo, ".claude", "skills", "api-style"), { recursive: true });
  symlinkSync("../../vendor/lib/api-style", join(t.repo, ".claude", "skills", "api-style"));
  commitAll(t);
  return lib;
}

describe("skill routes", () => {
  test("no routes in the config: the worker gets exactly the brief, and nothing new is recorded", () => {
    const t = setup(null);
    const r = job(t, "design-check", "Look at apps/web/cart.tsx.\n");
    expect(r.prompt).toBe("Look at apps/web/cart.tsx.\n");
    expect(r.args).not.toContain("Skill");
    expect(r.out).not.toContain("Skills:");
    expect(Object.keys(r.record)).not.toContain("skills");
    expect(Object.keys(lastUsage(t)).sort()).toEqual(["jobId", "machine", "model", "role", "timestamp", "usage", "worker"]);
    // The flags that act on routes say so instead of doing nothing.
    expect(start(t, "builder", "x", ["--paths", "apps/api"]).err?.code).toBe("NO_SKILL_ROUTES");
  });

  test("a role route: the skill's file is named above the brief, the listing is switched off, and both are recorded", () => {
    const t = setup();
    const r = job(t, "design-check", "Check the page.\n");
    const file = join(r.record.worktree, ".claude", "skills", "screen-check", "SKILL.md");
    expect(r.prompt.indexOf(file)).toBeGreaterThan(-1);
    expect(r.prompt.indexOf(file)).toBeLessThan(r.prompt.indexOf("Check the page."));
    expect(r.prompt).not.toContain("api-style");
    const denied = r.args.slice(r.args.indexOf("--disallowedTools") + 1);
    expect(denied.slice(0, 4)).toEqual(["Edit", "Write", "NotebookEdit", "Skill"]);
    const version = git(t, ["rev-parse", "HEAD:.claude/skills/screen-check"]).slice(0, 12);
    expect(r.record.skills?.given).toEqual([{ name: "screen-check", path: file, version, why: "role design-check" }]);
    expect(r.out).toContain(`Skills: screen-check@${version} (role design-check)`);
  });

  test("a path route uses the paths the brief names, a folder standing for its files", () => {
    const t = setup();
    expect(given(job(t, "api-reviewer", "Read `apps/api/cart.ts:12`, please.\n").record)).toEqual(["api-style"]);
    expect(given(job(t, "api-reviewer", "Everything in apps/api and/or docs.\n").record)).toEqual(["api-style"]);
    expect(given(job(t, "api-reviewer", "A new file apps/api/new/order.ts.\n").record)).toEqual(["api-style"]);
    expect(given(job(t, "researcher", "Read apps/web/cart.tsx.\n").record)).toEqual(["screen-check"]);
    const none = job(t, "api-reviewer", "Read https://example.com/apps/api/cart.ts.\n");
    expect(given(none.record)).toEqual([]);
    expect(none.out).toContain("Skills: none");
    expect(none.args).toContain("Skill"); // the others are hidden even when nothing is routed
    expect(none.prompt).toContain("skills find"); // and can still be found
  });

  test("a path route uses the branch's changed files, and --paths replaces both", () => {
    const t = setup();
    git(t, ["checkout", "-q", "-b", "feat/api"]);
    put(join(t.repo, "apps", "api", "cart.ts"), "export const a = 1;\n");
    commitAll(t);
    git(t, ["checkout", "-q", "main"]);
    expect(given(job(t, "api-reviewer", "Review it.\n", ["--branch", "feat/api"]).record)).toEqual(["api-style"]);
    const both = job(t, "builder", "Fix the review of apps/web/cart.tsx.\n", ["--branch", "feat/api"]);
    expect(given(both.record)).toEqual(["api-style", "screen-check"]);
    const told = job(t, "builder", "Fix it.\n", ["--branch", "feat/api", "--paths", "docs/a.md,apps/web/**"]);
    expect(given(told.record)).toEqual(["screen-check"]);
  });

  test("a role that reuses another role's agent gets that role's routes", () => {
    const t = setup();
    expect(given(job(t, "builder-cheap", "Change apps/api/cart.ts.\n").record)).toEqual(["api-style"]);
  });

  test("a skill missing in the project is taken from the user's own skills", () => {
    const t = setup([{ skills: ["mine"] }]);
    skill(join(t.home, ".claude", "skills"), "mine");
    const s = job(t, "builder", "Go.\n").record.skills?.given[0];
    expect(s?.path).toBe(join(t.home, ".claude", "skills", "mine", "SKILL.md"));
    expect(s?.version).toBeNull();
  });

  test("a bad route is refused with the config's name in the fix", () => {
    for (const bad of [{}, [{ roles: ["builder"] }], [{ skills: [] }], [{ skills: ["../x"] }], [{ skills: ["a"], path: ["x"] }]]) {
      const r = start(setup(bad), "builder");
      expect(r.err?.code).toBe("CONFIG_INVALID");
      expect(r.err?.message).toContain("skillRoutes");
    }
  });

  test("the agy worker is pointed at the same files", () => {
    const t = setup();
    const r = job(t, "agyist", "Change apps/api/cart.ts.\n");
    expect(r.args[0]).toBe("-p");
    expect(r.args[1]).toContain(join(r.record.worktree, ".claude", "skills", "api-style", "SKILL.md"));
    expect(r.args[1]).toContain("Change apps/api/cart.ts.");
    expect(lastUsage(t).skills?.opened).toBeNull(); // its transcript is not read
    expect(lastUsage(t).turns).toBe(2);
  });
});

describe("a skill that cannot be read stops the start", () => {
  test("a broken link: code, message and fix, no job, no worker, and no worktree or branch left behind", () => {
    const t = setup();
    rmSync(join(t.repo, ".claude", "skills", "api-style"), { recursive: true });
    symlinkSync("../../vendor/lib/api-style", join(t.repo, ".claude", "skills", "api-style"));
    commitAll(t);
    for (const role of ["builder", "api-reviewer"]) {
      const r = start(t, role, "Change apps/api/cart.ts.\n", role === "builder" ? ["--branch", "feat/x"] : []);
      expect(r.code).toBe(1);
      expect(r.err?.code).toBe("SKILL_UNREADABLE");
      expect(r.err?.message).toContain("api-style");
      expect(r.err?.message).toContain("vendor/lib/api-style");
      expect(r.err?.fix).toBeTruthy();
    }
    expect(existsSync(join(t.root, "args"))).toBe(false);
    expect(readdirSync(join(t.repo, ".crew", "jobs"))).toEqual([]);
    expect(readdirSync(join(t.repo, ".crew", "worktrees"))).toEqual([]);
    expect(git(t, ["branch", "--list", "feat/x"])).toBe("");
    // A job that does not need the broken skill still starts.
    expect(given(job(t, "design-check", "Check.\n").record)).toEqual(["screen-check"]);
  });

  test("a branch that was there before stays when the start is refused", () => {
    const t = setup([{ skills: ["gone"] }]);
    git(t, ["branch", "feat/old"]);
    expect(start(t, "builder", "Go.\n", ["--branch", "feat/old"]).err?.code).toBe("SKILL_UNREADABLE");
    expect(git(t, ["branch", "--list", "feat/old"])).toContain("feat/old");
  });
});

describe("skills linked into a submodule", () => {
  test("a new worktree initialises it, and clean can still remove the worktree", () => {
    const t = setup();
    linkThroughSubmodule(t);
    const r = job(t, "api-reviewer", "Read apps/api/cart.ts.\n");
    expect(given(r.record)).toEqual(["api-style"]);
    expect(readFileSync(r.record.skills?.given[0]?.path ?? "", "utf8")).toContain("name: api-style");
    expect(r.record.skills?.given[0]?.version).toBe(git(t, ["rev-parse", "HEAD:api-style"], join(t.root, "lib")).slice(0, 12));
    expect(crew(t, ["clean"]).out).toContain("Removed 1 worktree(s)");
    expect(existsSync(r.record.worktree)).toBe(false);
  });

  test("clean keeps a worktree whose submodule holds a commit that is nowhere else", () => {
    const t = setup();
    linkThroughSubmodule(t);
    const wt = job(t, "api-reviewer", "Read apps/api/cart.ts.\n").record.worktree;
    const sub = join(wt, "vendor", "lib");
    git(t, ["checkout", "-q", "-b", "work"], sub);
    put(join(sub, "new.md"), "x\n");
    commitAll(t, sub);
    git(t, ["checkout", "-q", "--detach", "origin/main"], sub);
    const r = crew(t, ["clean"]);
    expect(r.out).toContain("Removed 0 worktree(s)");
    expect(r.out).toContain("vendor/lib");
    expect(existsSync(wt)).toBe(true);
  });

  test("a submodule that cannot be fetched stops the start and names the command to try", () => {
    const t = setup();
    const lib = linkThroughSubmodule(t);
    rmSync(lib, { recursive: true });
    rmSync(join(t.repo, ".git", "modules"), { recursive: true });
    const r = start(t, "api-reviewer", "Read apps/api/cart.ts.\n");
    expect(r.err?.code).toBe("SUBMODULE_INIT_FAILED");
    expect(r.err?.message).toContain("vendor/lib");
    expect(r.err?.fix).toContain("git -C");
    expect(readdirSync(join(t.repo, ".crew", "worktrees"))).toEqual([]);
  });

  test("a submodule no skill links into is left alone", () => {
    const t = setup();
    linkThroughSubmodule(t);
    rmSync(join(t.repo, ".claude", "skills", "api-style"));
    commitAll(t);
    const wt = job(t, "design-check", "Check.\n").record.worktree;
    expect(readdirSync(join(wt, "vendor", "lib"))).toEqual([]);
  });
});

describe("what was opened", () => {
  test("the usage log has the skills given, the ones opened, versions, turns and result, and no prompt text", () => {
    const t = setup([{ skills: ["api-style", "screen-check"] }]);
    skill(join(t.home, ".claude", "skills"), "found");
    skill(join(t.home, ".claude", "skills"), "refused");
    fakeWorker(
      t,
      toolCall("1", "Read", { file_path: "WT/.claude/skills/api-style/SKILL.md" }) +
        toolCall("2", "Bash", { command: "cat ~/.claude/skills/found/SKILL.md | head" }) +
        toolCall("3", "Read", { file_path: join(t.home, ".claude/skills/refused/SKILL.md") }) +
        `${JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "3", is_error: true }] } })}\n`,
    );
    const r = job(t, "builder", "A secret brief.\n");
    expect(r.record.skills?.opened).toEqual(["api-style", "found"]);
    const usage = lastUsage(t);
    expect(usage.skills?.given.map((s) => s.name)).toEqual(["api-style", "screen-check"]);
    expect(Object.keys(usage.skills?.given[0] ?? {}).sort()).toEqual(["name", "version"]);
    expect(usage.skills?.opened).toEqual(["api-style", "found"]);
    expect([usage.turns, usage.result, usage.usage.total_cost_usd]).toEqual([7, "done", 0.5]);
    expect(JSON.stringify(usage)).not.toContain("secret");
  });

  test("no transcript: opened is unknown, not empty", () => {
    const t = setup();
    expect(job(t, "design-check", "Check.\n").record.skills?.opened).toBeNull();
  });
});

describe("--without-skill", () => {
  test("runs the same job without that skill and records it; a skill the job would not get is refused", () => {
    const t = setup([{ skills: ["api-style", "screen-check"] }]);
    const r = job(t, "builder", "Go.\n", ["--without-skill", "api-style"]);
    expect(given(r.record)).toEqual(["screen-check"]);
    expect(r.prompt).not.toContain("api-style");
    expect(r.out).toContain("without api-style");
    expect(readFileSync(join(t.root, "without"), "utf8")).toBe("api-style"); // so `skills find` leaves it out too
    expect(lastUsage(t).skills?.without).toEqual(["api-style"]);
    const typo = start(t, "builder", "Go.\n", ["--without-skill", "api-stile"]);
    expect(typo.err?.code).toBe("SKILL_NOT_ROUTED");
    expect(typo.err?.fix).toContain("api-style, screen-check");
  });

  test("both flags reach a job on another machine", () => {
    const t = setup();
    put(join(t.root, "bin", "ssh"), `#!/usr/bin/env bash\ncat > /dev/null\nprintf '%s\\n' "$@" >> "${t.root}/ssh"\necho "Started job far-1 (role: far, machine: local)"\n`);
    chmodSync(join(t.root, "bin", "ssh"), 0o755);
    expect(start(t, "far", "Go.\n", ["--paths", "apps/api", "--without-skill", "api-style"]).code).toBe(0);
    expect(readFileSync(join(t.root, "ssh"), "utf8")).toContain("'--paths' 'apps/api' '--without-skill' 'api-style'");
  });
});
