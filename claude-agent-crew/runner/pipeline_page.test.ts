import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Piece, Step } from "./pipeline.ts";

// The live page (page/pipeline.html), run with a small stand-in for the browser's document and for the artifact's database.

const HTML = readFileSync(resolve(import.meta.dir, "..", "page", "pipeline.html"), "utf8");
const SCRIPT = /<script type="module">([^]*)<\/script>/.exec(HTML)?.[1] ?? "";

/** An element: what the page uses of one, and no more. */
class El {
  children: Array<El | string> = [];
  id = "";
  className = "";
  hidden = false;
  open = false;
  href = "";
  onclick: (() => void) | null = null;
  style: Record<string, string> = {};
  attributes: Record<string, string> = {};
  readonly clientWidth = 900;
  readonly offsetWidth = 100;
  readonly offsetHeight = 20;
  constructor(readonly tag: string) {}
  append(...more: Array<El | string>): void { this.children.push(...more); }
  replaceChildren(...all: Array<El | string>): void { this.children = all; }
  setAttribute(name: string, value: unknown): void { this.attributes[name] = String(value); }
  addEventListener(): void {}
  scrollIntoView(): void {}
  focus(): void {}
  set textContent(text: string) { this.children = [text]; }
  get textContent(): string { return this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join(" "); }
  all(): El[] { return [this, ...this.children.flatMap((c) => (typeof c === "string" ? [] : c.all()))]; }
}

type Snapshot = { exists: boolean; data: () => unknown; docs: Array<{ id: string; data: () => unknown }> };
interface Stored { data?: object; jobs?: object[]; notes?: Record<string, { text: string }>; now?: object }

class Page {
  readonly body = new El("body");
  private timers: Array<() => void> = [];

  /** Opens the page on what the database holds; null: there is no database here. */
  static async open(stored: Stored | null): Promise<Page> {
    const page = new Page();
    for (const [, tag = "", id = "", rest = ""] of HTML.slice(0, HTML.indexOf("<script")).matchAll(/<(\w+)[^>]*? id="(\w+)"([^>]*)>/g)) {
      page.body.append(Object.assign(new El(tag), { id, hidden: rest.includes("hidden") }));
    }
    const document = {
      getElementById: (id: string) => page.body.all().find((e) => e.id === id) ?? null,
      createElement: (tag: string) => new El(tag),
      createElementNS: (_: string, tag: string) => new El(tag),
      querySelector: () => null,
      activeElement: null,
    };
    const one = (value: unknown) => ({ onSnapshot: (take: (s: Snapshot) => void) => take({ exists: value !== undefined, data: () => value, docs: [] }) });
    const many = (docs: Array<[string, object]>) => ({ onSnapshot: (take: (s: Snapshot) => void) => take({ exists: true, data: () => null, docs: docs.map(([id, d]) => ({ id, data: () => d })) }) });
    const db = stored && {
      doc: (path: string) => one(path === "pipeline/latest" ? stored.data : stored.now),
      collection: (path: string) => many(path === "jobs" ? (stored.jobs ?? []).map((j, i) => [String(i), j]) : Object.entries(stored.notes ?? {})),
    };
    const later = (run: () => void): number => page.timers.push(run);
    const AsyncFunction = (async () => {}).constructor as new (...args: string[]) => (...values: unknown[]) => Promise<void>;
    await new AsyncFunction("document", "window", "innerWidth", "addEventListener", "setTimeout", "clearTimeout", "setInterval", SCRIPT)(document, { claude: { use: async () => db } }, 1000, () => {}, later, () => {}, () => 0);
    return page;
  }

  wait(): void { for (const run of this.timers) run(); }
  el(id: string): El {
    const found = this.body.all().find((e) => e.id === id);
    if (!found) throw new Error(`No element ${id}`);
    return found;
  }
  text(id: string): string { return this.el(id).textContent.replace(/\s+/g, " ").trim(); }
  click(id: string): void { this.el(id).onclick?.(); }
  /** The titles of the rows, and the ids of those that are opened. */
  rows(): string[] { return this.el("rows").children.flatMap((c) => (typeof c !== "string" && c.className === "row" ? [c.id] : [])); }
  opened(): string[] { return this.body.all().filter((e) => e.className === "row" && e.attributes["aria-expanded"] === "true").map((e) => e.id); }
}

const now = Date.now();
const ago = (minutes: number): string => new Date(now - minutes * 60_000).toISOString();
const step = (k: Step["k"], from: number, to: number | null, more: Partial<Step> = {}): Step => ({ k, s: ago(from), e: to === null ? null : ago(to), m: "mac", v: "", ...more });
const piece = (n: number | null, more: Partial<Piece> = {}): Piece => ({ n, t: `Piece ${n}`, u: n === null ? null : `https://example.com/pull/${n}`, st: "open", c: ago(500), g: null, s: [], now: null, ...more });
const data = (prs: Piece[], more: object = {}): object => ({ at: ago(5), prs, ...more });
const run = { ms: { mac: 2, "pc-2": 5 }, busy: 40, active: 8, ln: "API tests", jobs: 7, at: 1, v: "pass" };
const cart = piece(7, { t: "Cart (Part of #3)", s: [step("build", 300, 280, { m: "pc-2" }), step("review", 270, 260, { v: "fail" }), step("ci", 250, 216, run)], now: { k: "tests", s: ago(216), w: "about to merge" } });
const merged = piece(70, { st: "merged", g: ago(100), s: [step("build", 200, 190), step("review", 180, 175, { v: "pass" }), step("design", 180, 170, { v: "pass" }), step("ci", 170, 130, { ...run, at: 2 }), step("deploy", 100, 90, { m: "GitHub", v: "pass" })] });

describe("the crew's live page", () => {
  test("the steps with what is in each now, the tests opened with their longest job and their waiting, and every piece", async () => {
    const page = await Page.open({ data: data([cart, merged]) });
    expect(page.text("steps")).toMatch(/Build 0 .*Review 0 .*Tests 1 here now · usually 37 min .*Cart about to merge · 3.6 h.*Staging 0/);
    for (const words of ["37 min usually", "8 min of it, the longest job; the rest is waiting", "0 of 2 runs thrown away", "Of that, waiting for a free machine", "pc-2 10 jobs"]) expect(page.text("panel")).toContain(words);
    expect(page.text("merge")).toContain("1.7 h from start to merge");
    expect(page.text("panel")).toContain("half are 37 min or less");
    expect(page.rows()).toEqual(["r-7"]);
    page.click("r-7");
    expect(page.text("rows")).toContain("34 min: longest job 8 min (API tests), the rest waiting. 7 jobs, 40 min of machine time");
    expect(page.el("rows").all().find((e) => e.tag === "a")).toMatchObject({ href: "https://example.com/pull/7", textContent: "Pull request 7 on GitHub" });
    page.click("f-merged");
    page.click("r-70");
    expect(page.text("rows")).toContain("of machine time, ran 2 times");
    page.click("s-review");
    expect(page.text("panel")).toContain("half are 10 min or less");
    expect(page.text("panel")).toContain("33% sent back to Build");
    page.click("s-review");
    expect(page.el("panel").hidden).toBe(true);
  });

  test("a machine has the name crew.json gives it, and a second machine is not needed", async () => {
    const page = await Page.open({ data: data([cart, merged]), now: { machines: [{ name: "pc-2", doing: "one build" }] } });
    page.click("s-build");
    expect(page.text("panel")).toMatch(/By machine .*(mac|pc-2).*1 done/);
    expect(page.text("machbox")).toBe("");
    expect(page.text("mach")).toBe("pc-2 one build");
    const alone = await Page.open({ data: data([merged]) });
    alone.click("s-build");
    expect(alone.text("panel")).not.toContain("By machine");
    expect(alone.el("machbox").hidden).toBe(true);
  });

  test("when GitHub could not be read the page says since when and why; an old page says so too", async () => {
    const page = await Page.open({ data: data([cart], { old: { at: ago(60), why: "API rate limit exceeded" } }) });
    expect(page.el("stale").hidden).toBe(false);
    expect(page.text("stale")).toMatch(/GitHub could not be read \(API rate limit exceeded\)\. Pull requests and tests are as they were at .*\d\d:\d\d\./);
    const fine = await Page.open({ data: data([cart]) });
    expect([fine.el("stale").hidden, fine.el("fresh").className]).toEqual([true, "muted"]);
    const late = await Page.open({ data: { at: ago(50), prs: [cart, piece(9, { s: [step("build", 5000, 4990)], now: { k: "review", s: ago(4990), w: "waiting for its review" } })] } });
    expect(late.text("steps")).toContain("waiting for its review · 3 days");
    expect([late.text("fresh").includes("50 min ago"), late.el("fresh").className]).toEqual([true, "old"]);
  });

  test("without GitHub: a piece is its branch, opens alone and has no link; no tests, no deploy, no nonsense numbers", async () => {
    const branch = (t: string, from: number): Piece => piece(null, { t, s: [step("build", from, from - 10)] });
    const page = await Page.open({ data: data([branch("feat/a", 50), branch("feat/b", 40)], { old: { at: null, why: "no git remotes found" } }) });
    expect(page.text("stale")).toContain("GitHub was never read (no git remotes found). Only the crew's own sessions are shown, by branch.");
    expect(page.rows()).toEqual(["r-feat/a", "r-feat/b"]);
    expect(page.opened()).toEqual([]);
    page.click("r-feat/b");
    expect(page.opened()).toEqual(["r-feat/b"]);
    expect(page.el("rows").all().filter((e) => e.tag === "a")).toEqual([]);
    expect(page.text("steps")).not.toMatch(/Tests|Staging/);
    expect(page.text("panel")).toContain("10 min usually");
    page.click("s-review");
    expect(page.text("panel")).toContain("Nothing finished here yet.");
    expect(page.body.textContent).not.toMatch(/NaN|Infinity|Invalid|undefined|null/);
  });

  test("the first minute of a project: nothing yet, and nothing breaks", async () => {
    for (const prs of [[], [piece(1)], [piece(1, { s: [step("build", 3, null)], now: { k: "build", s: ago(3), w: "being built on mac" } })]]) {
      const page = await Page.open({ data: data(prs) });
      for (const id of ["f-all", "s-build", "s-review"]) page.click(id);
      expect(page.body.textContent).not.toMatch(/NaN|Infinity|Invalid|undefined|null/);
    }
  });

  test("a run without tests is a quick check in its piece, and in no test number", async () => {
    const quick = step("check", 210, 208, { ms: { mac: 1 }, busy: 1, active: 1, ln: "Draft", jobs: 1, at: 1, v: "pass" });
    const page = await Page.open({ data: data([{ ...cart, s: [...cart.s, quick] }]) });
    expect(page.text("panel")).toContain("34 min usually");
    expect(page.text("panel")).toContain("of 1 runs thrown away");
    page.click("r-7");
    expect(page.text("rows")).toMatch(/Quick check mac .*✓ passed 2 min: longest job 1 min \(Draft\), the rest waiting\. 1 job, 1 min of machine time/);
    expect(page.text("rows")).toContain("Review 10 min");
    const only = await Page.open({ data: data([piece(1, { s: [quick] })]) });
    expect(only.text("steps")).not.toContain("Tests");
  });

  test("what the data leaves out is said", async () => {
    const page = await Page.open({ data: data([cart], { left: [{ why: "crew jobs of no known pull request", n: 14 }, { why: "test runs of no known pull request", n: 2 }] }) });
    expect(page.text("left")).toBe("Not shown: 14 crew jobs of no known pull request, 2 test runs of no known pull request.");
    expect((await Page.open({ data: data([cart]) })).el("left").hidden).toBe(true);
  });

  test("a build without a pull request yet stands beside those that have one", async () => {
    const page = await Page.open({ data: data([cart, piece(null, { t: "feat/new", s: [step("build", 30, 20)], now: { k: "build", s: ago(20), w: "no pull request yet" } })]) });
    expect(page.text("steps")).toContain("feat/new no pull request yet · 20 min");
    expect(page.rows()).toEqual(["r-7", "r-feat/new"]);
  });

  test("titles, notes and other work come from the database, matched by the link", async () => {
    const page = await Page.open({
      data: data([cart, merged]),
      notes: { tests: { text: "Two machines were off." } },
      jobs: [
        { title: "The cart shows the total", link: "https://example.com/pull/7#top", note: "Waits for you.", state: "open" },
        { title: "Move the server", link: "javascript:alert(1)", stage: "Build", stageAt: ago(30), state: "open" },
        { title: "Old thing", state: "done" },
      ],
    });
    page.click("r-7");
    expect(page.text("rows")).toMatch(/^The cart shows the total .*Waits for you\./);
    expect(page.text("panel")).toContain("Two machines were off.");
    expect(page.text("other")).toBe("Move the server Build, 30 min");
    expect(page.el("other").all().filter((e) => e.tag === "a")).toEqual([]);
    page.click("f-merged");
    expect(page.text("rows")).toContain("Piece 70");
  });

  test("text from the data stays text", async () => {
    const page = await Page.open({ data: data([piece(1, { t: "<img src=x onerror=alert(1)>", s: [step("build", 9, 5)] })]) });
    expect(page.text("rows")).toContain("<img src=x onerror=alert(1)>");
    expect(SCRIPT).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write/);
  });

  test("with no data and with no database it says so after a while", async () => {
    for (const stored of [{}, null]) {
      const page = await Page.open(stored);
      expect(page.text("fresh")).toBe("");
      page.wait();
      expect(page.text("fresh")).toContain("There are no numbers yet, or they did not load.");
    }
  });

  test("the page names no project: the only addresses in it are those of its fonts and of SVG", () => {
    const hosts = [...HTML.matchAll(/https?:\/\/([\w.-]+)/g)].map((m) => m[1]);
    expect([...new Set(hosts)].sort()).toEqual(["fonts.googleapis.com", "www.w3.org"]);
  });
});
