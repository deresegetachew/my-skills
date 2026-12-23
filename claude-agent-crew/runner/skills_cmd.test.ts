import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const CREW_TS = resolve(import.meta.dir, "crew.ts");
const roots: string[] = [];
setDefaultTimeout(60_000);
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Env {
  root: string;
  repo: string;
  env: Record<string, string>;
}

function put(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
}

function skill(dir: string, name: string, description: string, body = "Do it.\n"): string {
  const file = join(dir, name, "SKILL.md");
  put(file, `---\nname: ${name}\ndescription: ${description}\n---\n${body}`);
  return file;
}

function setup(config?: Record<string, unknown>): Env {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "crew-find-")));
  roots.push(root);
  const t: Env = { root, repo: join(root, "repo"), env: { ...(process.env as Record<string, string>), HOME: join(root, "home") } };
  delete t.env.CLAUDE_CONFIG_DIR;
  mkdirSync(t.repo, { recursive: true });
  Bun.spawnSync(["git", "init", "-q", "-b", "main"], { cwd: t.repo });
  const claude = { worker: "claude", machine: "local" };
  if (config) put(join(t.repo, ".claude", "crew.json"), JSON.stringify({ roles: { builder: claude, "design-check": claude }, ...config }));
  return t;
}

const project = (t: Env): string => join(t.repo, ".claude", "skills");
const user = (t: Env): string => join(t.root, "home", ".claude", "skills");

function skills(t: Env, args: string[], env: Record<string, string> = {}, cwd = t.repo): { code: number; out: string; err: string } {
  const p = Bun.spawnSync([process.execPath, CREW_TS, "skills", ...args], { cwd, env: { ...t.env, ...env }, stdout: "pipe", stderr: "pipe" });
  return { code: p.exitCode ?? 1, out: p.stdout.toString(), err: p.stderr.toString() };
}

describe("skills find", () => {
  test("names the matching skills with one line and a path, our own before synced and plugin ones", () => {
    const t = setup();
    const own = skill(project(t), "invoice-rules", "How we number an invoice. Use for billing code.");
    skill(user(t), "gardening", "Grow tomatoes.");
    const folded = skill(user(t), "receipts", ">\n  Invoice receipts,\n  sent by mail.");
    const plugin = join(t.root, "home", ".claude", "plugins", "cache", "m", "pay", "1.0");
    skill(join(plugin, "skills"), "invoice-invoice", "Invoice, invoices and more invoice billing.");
    put(join(t.root, "home", ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "pay@m": [{ installPath: plugin }] } }));
    skill(join(user(t), "synced", "acct"), "sheets", "Invoice spreadsheets.");
    const r = skills(t, ["find", "invoices"]);
    expect(r.code).toBe(0);
    const names = [...r.out.matchAll(/^(\S+): /gm)].map((m) => m[1]);
    expect(names.slice(0, 2).sort()).toEqual(["invoice-rules", "receipts"]);
    expect(names.slice(2).sort()).toEqual(["invoice-invoice", "sheets"]);
    expect(r.out).toContain(own);
    expect(r.out).toContain(folded);
    expect(r.out).toContain("receipts: Invoice receipts, sent by mail.");
    expect(r.out).not.toContain("gardening");
  });

  test("a skill that matches more of the words comes first; at most five are shown", () => {
    const t = setup();
    for (const n of ["a", "b", "c", "d", "e", "f"]) skill(user(t), `chart-${n}`, "Draws a chart.");
    skill(user(t), "zebra", "Draws a stacked chart with axis labels.");
    const names = [...skills(t, ["find", "stacked", "axis", "chart"]).out.matchAll(/^(\S+): /gm)].map((m) => m[1]);
    expect(names[0]).toBe("zebra");
    expect(skills(t, ["find", "chart"]).out.match(/^chart-/gm)?.length).toBe(5);
  });

  test("no match, no words, and a skill switched off for this job", () => {
    const t = setup();
    skill(user(t), "charts", "Draws a chart.");
    expect(skills(t, ["find", "kubernetes"]).out).toContain("No installed skill matches");
    expect(skills(t, ["find"]).err).toContain("MISSING_WORDS");
    expect(skills(t, ["find", "chart"], { CREW_WITHOUT_SKILLS: "charts" }).out).toContain("No installed skill matches");
    expect(skills(t, ["find", "chart"], {}, t.root).out).toContain("charts: "); // works outside a repo too
  });
});

const ROUTES = { skillRoutes: [{ roles: ["builder"], paths: ["apps/api/**"], skills: ["api-style"] }, { roles: ["design-check"], skills: ["gone"] }] };

describe("skills list", () => {
  test("shows what a job would get and why, without starting anything", () => {
    const t = setup(ROUTES);
    const file = skill(project(t), "api-style", "API rules.");
    const r = skills(t, ["list", "--role", "builder", "--paths", "apps/api/cart.ts"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`api-style (role builder, path apps/api/cart.ts): ${file}`);
    expect(skills(t, ["list", "--role", "builder", "--paths", "docs/a.md"]).out).toContain("none routed");
    expect(skills(t, ["list", "--role", "design-check"]).out).toContain("cannot be read");
    expect(skills(t, ["list", "--role", "nobody"]).err).toContain("UNKNOWN_ROLE");
    expect(skills(setup({}), ["list", "--role", "builder"]).out).toContain("no skillRoutes");
  });
});

describe("skills check", () => {
  test("reports broken, unrouted and oversized skills and routes for no role; broken ones make it exit 3", () => {
    const t = setup({ skillRoutes: [...ROUTES.skillRoutes, { roles: ["bilder"], skills: ["api-style"] }] });
    skill(project(t), "api-style", "API rules.");
    skill(project(t), "lonely", "Nobody routes to me.");
    symlinkSync("../../vendor/x", join(project(t), "linked"));
    skill(user(t), "wordy", "word ".repeat(200), "line\n".repeat(501));
    const r = skills(t, ["check"]);
    expect(r.code).toBe(3);
    expect(r.out).toMatch(/^broken: linked .*vendor\/x/m);
    expect(r.out).toMatch(/^broken: gone \(route 2\)/m);
    expect(r.out).toMatch(/^unrouted: lonely/m);
    expect(r.out).toMatch(/^no such role: route 3 .*bilder/m);
    expect(r.out).toMatch(/^long description: wordy, about 250 tokens/m);
    expect(r.out).toMatch(/^long body: wordy, 50\d lines/m);
    expect(r.out).not.toMatch(/api-style/);
  });

  test("nothing wrong: says so and exits 0, also in a project without routes", () => {
    const t = setup({});
    skill(project(t), "api-style", "API rules.");
    const r = skills(t, ["check"]);
    expect([r.code, r.out.trim()]).toEqual([0, "1 skill checked, nothing to report. No skillRoutes in .claude/crew.json: every worker sees every installed skill."]);
  });
});

describe("skills usage", () => {
  test("per skill: jobs given, jobs that opened it, average cost, and the same with it switched off", () => {
    const t = setup({});
    const line = (given: string[], opened: string[] | null, cost?: number, without: string[] = []): string =>
      JSON.stringify({ usage: { total_cost_usd: cost }, skills: { given: given.map((name) => ({ name, version: "1" })), without, opened } });
    put(
      join(t.repo, ".crew", "usage.jsonl"),
      `${[
        line(["api"], ["api"], 0.4),
        line(["api"], [], 0.2),
        line(["api"], null),
        line([], ["found"], 1, ["api"]),
        JSON.stringify({ usage: { total_cost_usd: 9 } }), // from before the routes
        "not json",
      ].join("\n")}\n`,
    );
    const rows = skills(t, ["usage"]).out.split("\n").map((l) => l.trim().split(/\s{2,}/));
    expect(rows[0]).toEqual(["skill", "given", "opened", "not known", "avg cost", "switched off", "avg cost then"]);
    expect(rows[1]).toEqual(["api", "3", "1", "1", "$0.30", "1", "$1.00"]);
    expect(rows[2]).toEqual(["found", "0", "1", "0", "-", "0", "-"]);
    expect(skills(setup({}), ["usage"]).out).toContain("No job has recorded its skills yet");
  });
});
