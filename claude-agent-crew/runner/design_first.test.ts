import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { JobRecord } from "./types.ts";

const CREW_TS = resolve(import.meta.dir, "crew.ts");
const roots: string[] = [];
setDefaultTimeout(60_000); // each job is several processes; a busy machine needs longer than 5 s
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Env {
  root: string;
  repo: string;
  env: Record<string, string>;
}

const DESIGN = { screens: ["apps/web/**/*.tsx", "*.css"], designs: "design/" };
const SCREEN = "Change apps/web/cart.tsx.\n";

function put(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
}

function setup(design: unknown = DESIGN): Env {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "crew-design-")));
  roots.push(root);
  const repo = join(root, "repo");
  const env = { ...(process.env as Record<string, string>), HOME: join(root, "home"), PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`, GIT_CONFIG_GLOBAL: join(root, "gitconfig") };
  put(join(root, "gitconfig"), "[user]\nname=T\nemail=t@example.com\n[commit]\ngpgsign=false\n");
  const claude = { worker: "claude", machine: "local" };
  const roles = {
    builder: claude,
    "builder-strong": claude,
    cheap: { ...claude, agent: "builder" },
    designer: claude,
    researcher: claude,
    reviewer: claude,
    "design-check": claude,
    far: { ...claude, machine: "pc" },
  };
  put(join(repo, ".claude", "crew.json"), JSON.stringify({ roles, machines: { pc: "ssh u@pc" }, paths: { pc: "/srv/repo" }, design: design ?? undefined }));
  put(join(repo, "design", "README.md"), "# Which design governs which screen\n");
  put(join(repo, "design", "cart.html"), "<main></main>\n");
  put(join(repo, "design", "cart.css"), "main {}\n");
  put(join(repo, "apps", "web", "cart.tsx"), "export {};\n");
  put(join(repo, "apps", "api", "cart.ts"), "export {};\n");
  for (const args of [["init", "-q", "-b", "main"], ["add", "-A"], ["commit", "-q", "-m", "start"]]) {
    const r = Bun.spawnSync(["git", ...args], { cwd: repo, env, stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  }
  put(join(root, "bin", "claude"), `#!/usr/bin/env bash\ncat > "${root}/stdin"\necho '{"type":"result","is_error":false,"result":"Verdict: PASS aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}'\n`);
  put(join(root, "bin", "ssh"), `#!/usr/bin/env bash\ncat > /dev/null\nprintf '%s\\n' "$@" >> "${root}/ssh"\necho "Started job far-1 (role: far, machine: local)"\n`);
  for (const name of ["claude", "ssh"]) chmodSync(join(root, "bin", name), 0o755);
  return { root, repo, env };
}

interface Ran {
  code: number;
  out: string;
  err: { code: string; message: string; fix: string } | null;
}

function crew(t: Env, command: string, role: string, brief: string, extra: string[] = []): Ran {
  put(join(t.root, "brief.md"), brief);
  const p = Bun.spawnSync([process.execPath, CREW_TS, command, "--role", role, "--brief", join(t.root, "brief.md"), ...extra], {
    cwd: t.repo,
    env: t.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderr = p.stderr.toString().trim();
  return { code: p.exitCode ?? 1, out: p.stdout.toString(), err: stderr ? (JSON.parse(stderr) as Ran["err"]) : null };
}

function done(t: Env, role: string, brief: string, extra: string[] = []): { out: string; record: JobRecord; prompt: string } {
  const r = crew(t, "run", role, brief, extra);
  if (r.code !== 0) throw new Error(`crew run: ${JSON.stringify(r)}`);
  const id = /^Job: (\S+)/m.exec(r.out)?.[1] ?? "";
  const record = JSON.parse(readFileSync(join(t.repo, ".crew", "jobs", `${id}.json`), "utf8")) as JobRecord;
  return { out: r.out, record, prompt: readFileSync(join(t.root, "stdin"), "utf8") };
}

describe("no design, no screen work", () => {
  test("a builder job on a screen without a design is refused, with what to do in order, and nothing is left behind", () => {
    const t = setup();
    for (const role of ["builder", "builder-strong", "cheap"]) {
      const r = crew(t, "start", role, SCREEN, ["--branch", "feat/cart"]);
      expect(r.code).toBe(1);
      expect(r.err?.code).toBe("DESIGN_MISSING");
      expect(r.err?.message).toContain("apps/web/cart.tsx");
      const steps = ["design/README.md", "--design", "--role designer", "approv", "commit", "--no-design"].map((s) => r.err?.fix.indexOf(s) ?? -1);
      expect(steps.every((at) => at >= 0)).toBe(true);
      expect(steps).toEqual([...steps].sort((a, b) => a - b));
    }
    expect(existsSync(join(t.root, "stdin"))).toBe(false);
    expect(readdirSync(join(t.repo, ".crew", "jobs"))).toEqual([]);
    expect(readdirSync(join(t.repo, ".crew", "worktrees"))).toEqual([]);
  });

  test("--design names it: recorded, printed and put above the brief", () => {
    const t = setup();
    const r = done(t, "builder", SCREEN, ["--design", "design/cart.html#D12d"]);
    const file = join(r.record.worktree, "design", "cart.html");
    expect(r.record.design).toEqual({ files: [{ path: file, frame: "D12d" }], skipped: null });
    expect(r.out).toContain("Design: design/cart.html#D12d");
    expect(r.prompt.indexOf(file)).toBeGreaterThan(-1);
    expect(r.prompt).toContain("D12d");
    expect(r.prompt.indexOf(file)).toBeLessThan(r.prompt.indexOf(SCREEN.trim()));
  });

  test("a design file the brief names counts; the folder's index alone does not", () => {
    const t = setup();
    expect(done(t, "builder", `${SCREEN}Design: \`design/cart.html\`.\n`).out).toContain("Design: design/cart.html");
    expect(crew(t, "start", "builder", `${SCREEN}Read design/README.md.\n`).err?.code).toBe("DESIGN_MISSING");
    expect(crew(t, "start", "builder", `${SCREEN}Design: design/gone.html.\n`).err?.code).toBe("DESIGN_MISSING");
    expect(crew(t, "start", "builder", `${SCREEN}Design: somewhere in design/.\n`).err?.code).toBe("DESIGN_MISSING");
  });

  test("a --design file that is not in the worktree, or outside the repo, is refused", () => {
    const t = setup();
    put(join(t.repo, "design", "draft.html"), "not committed\n");
    for (const path of ["design/draft.html", "design", "../brief.md"]) {
      const r = crew(t, "start", "builder", SCREEN, ["--design", path]);
      expect(r.err?.code).toBe("DESIGN_UNREADABLE");
      expect(r.err?.fix).toContain("commit");
    }
  });

  test("--no-design with a reason lets a fix through, printed and recorded; without a reason it does not", () => {
    const t = setup();
    const r = done(t, "builder", SCREEN, ["--no-design", "crash on an empty cart, nothing looks different"]);
    expect(r.record.design).toEqual({ files: [], skipped: "crash on an empty cart, nothing looks different" });
    expect(r.out).toContain("Design: none (--no-design: crash on an empty cart, nothing looks different)");
    expect(r.prompt).toContain("must look the same");
    expect(crew(t, "start", "builder", SCREEN, ["--no-design", " "]).err?.code).toBe("NO_DESIGN_REASON");
  });

  test("other roles, other files, tests, the design folder itself and a project without the setting are not stopped", () => {
    const t = setup();
    for (const role of ["designer", "researcher", "reviewer", "design-check"]) done(t, role, SCREEN);
    done(t, "builder", "Change apps/api/cart.ts.\n");
    done(t, "builder", "Change apps/web/cart.test.tsx and design/cart.css.\n");
    const off = done(setup(null), "builder", SCREEN);
    expect(Object.keys(off.record)).not.toContain("design");
    expect(off.out).not.toContain("Design:");
    expect(off.prompt).toBe(SCREEN);
  });

  test("a builder job that names no path at all is not judged, and start says so", () => {
    expect(done(setup(), "builder", "Make the cart prettier.\n").out).toContain("Design: not checked");
  });

  test("the setting is the merge gate's own; a broken one stops the start", () => {
    for (const bad of ["x", { screens: [], designs: "design/" }, { screens: ["*.tsx"] }, { ...DESIGN, ignore: "x" }]) {
      expect(crew(setup(bad), "start", "builder", SCREEN).err?.code).toBe("CONFIG_INVALID");
    }
    expect(crew(setup({ ...DESIGN, ignore: [] }), "start", "builder", SCREEN).err?.code).toBe("DESIGN_MISSING");
    const t = setup({ ...DESIGN, ignore: ["apps/web/cart.tsx"] });
    done(t, "builder", SCREEN);
  });

  test("both flags reach a job on another machine", () => {
    const t = setup();
    expect(crew(t, "start", "far", SCREEN, ["--design", "design/cart.html", "--no-design", "it's a fix"]).code).toBe(0);
    expect(readFileSync(join(t.root, "ssh"), "utf8")).toContain(`'--design' 'design/cart.html' '--no-design' 'it'\\''s a fix'`);
  });
});

describe("what a design check gets", () => {
  const METHOD = resolve(import.meta.dir, "..", "design-check", "SKILL.md");
  const RUN = ["pnpm install --frozen-lockfile", "pnpm --filter web... build"];

  function configure(t: Env, change: (config: Record<string, unknown>) => void): void {
    const file = join(t.repo, ".claude", "crew.json");
    const config = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    change(config);
    writeFileSync(file, JSON.stringify(config));
  }

  test("the crew's own text and the project's build commands stand above the brief of a check, and of nobody else", () => {
    const t = setup({ ...DESIGN, run: RUN });
    configure(t, (c) => { c.roles = { ...(c.roles as object), screens: { worker: "claude", machine: "local", agent: "design-check" } }; });
    for (const role of ["design-check", "screens"]) {
      const r = done(t, role, SCREEN);
      expect(r.record.skills?.given.map((s) => s.path)).toEqual([METHOD]);
      expect(r.out).toContain("Skills: design-check@");
      expect(r.out).toContain("(2 commands to build and start the screen)");
      const at = [METHOD, ...RUN, SCREEN.trim()].map((part) => r.prompt.indexOf(part));
      expect(at.every((i) => i >= 0)).toBe(true);
      expect(at).toEqual([...at].sort((a, b) => a - b));
    }
    for (const role of ["reviewer", "builder"]) {
      const r = done(t, role, SCREEN, role === "builder" ? ["--design", "design/cart.html"] : []);
      expect(r.prompt).not.toContain(METHOD);
      expect(r.prompt).not.toContain(RUN[0] ?? "");
    }
  });

  test("a project's skill of that name is the builder's: a check gets the crew's instead, beside its other skills, and --without-skill takes it away", () => {
    const t = setup();
    for (const name of ["design-check", "house-style"]) put(join(t.repo, ".claude", "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: x\n---\n`);
    for (const args of [["add", "-A"], ["commit", "-q", "-m", "skills"]]) Bun.spawnSync(["git", ...args], { cwd: t.repo, env: t.env });
    configure(t, (c) => { c.skillRoutes = [{ roles: ["design-check*", "builder"], skills: ["design-check", "house-style"] }]; });
    const given = (r: { record: JobRecord }): string[] => (r.record.skills?.given ?? []).map((s) => (s.path.startsWith(r.record.worktree) ? `project ${s.name}` : s.path));
    expect(given(done(t, "design-check", SCREEN))).toEqual([METHOD, "project house-style"]);
    expect(given(done(t, "builder", SCREEN, ["--design", "design/cart.html"]))).toEqual(["project design-check", "project house-style"]);
    expect(given(done(t, "design-check", SCREEN, ["--without-skill", "design-check"]))).toEqual(["project house-style"]);
    const list = Bun.spawnSync([process.execPath, CREW_TS, "skills", "list", "--role", "design-check"], { cwd: t.repo, env: t.env, stdout: "pipe" }).stdout.toString();
    expect(list).toContain(METHOD);
    expect(list).not.toContain(join(t.repo, ".claude", "skills", "design-check"));
  });

  test("design.run must be a list of commands", () => {
    for (const run of ["pnpm build", [], [""], [3]]) {
      const { err } = crew(setup({ ...DESIGN, run }), "start", "design-check", SCREEN);
      expect([err?.code, err?.message.includes('"design.run"')]).toEqual(["CONFIG_INVALID", true]);
    }
  });
});
