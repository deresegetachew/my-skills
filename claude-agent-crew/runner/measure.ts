#!/usr/bin/env bun
// Measures what is drawn: a design board beside the built page, element by element, in a real browser.
// It uses the project's own Playwright; the crew brings none. How to use it: runner/README.md, "measure".
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const USAGE = "bun measure.ts --board <file or URL> --build <URL or file> --map <json> [--size 1280x800 ...] [--out <dir>] [--project <dir with Playwright>] [--state <storage state json>] [--tolerance 1]";
const ZOOM = 3;
const STYLES = ["fontFamily", "fontSize", "fontWeight", "color", "backgroundColor", "borderTopWidth", "borderTopColor", "borderTopLeftRadius"];

class MeasureError extends Error {
  constructor(readonly code: string, message: string, readonly fix: string) {
    super(message);
  }
}

interface Side { board: string; build: string }
/** `in` names the box the element sits in on screen; left out, it is the nearest painted box behind it. */
interface Entry extends Side { name: string; in?: Side }
interface Box { x: number; y: number; width: number; height: number }
interface Drawn { box: Box; container: Box | null; cut: string; style: Record<string, string> }

// The few Playwright calls used here, typed by hand: the package is the project's, not ours.
interface Handle { evaluate<A, R>(fn: (el: Element, arg: A) => R, arg: A): Promise<R> }
interface Locator { count(): Promise<number>; first(): Locator; waitFor(o: { state: string; timeout: number }): Promise<void>; elementHandle(): Promise<Handle>; scrollIntoViewIfNeeded(): Promise<void> }
interface Page { goto(url: string): Promise<unknown>; locator(selector: string): Locator; setContent(html: string): Promise<void>; screenshot(o: Record<string, unknown>): Promise<Buffer> }
interface Browser { newContext(o: Record<string, unknown>): Promise<{ newPage(): Promise<Page> }>; close(): Promise<void> }

async function launch(project: string): Promise<Browser> {
  // Look for the installed package first: Bun would otherwise download one for a folder that has none.
  for (const name of ["playwright", "@playwright/test", "playwright-core"]) {
    let dir = resolve(project);
    while (!existsSync(join(dir, "node_modules", name)) && dirname(dir) !== dir) dir = dirname(dir);
    if (!existsSync(join(dir, "node_modules", name))) continue;
    const path = createRequire(join(dir, "package.json")).resolve(name);
    const loaded = (await import(pathToFileURL(path).href)) as { chromium?: { launch(): Promise<Browser> }; default?: { chromium: { launch(): Promise<Browser> } } };
    const chromium = loaded.chromium ?? loaded.default?.chromium;
    if (chromium) return chromium.launch();
  }
  throw new MeasureError("PLAYWRIGHT_MISSING", `No Playwright found from ${resolve(project)}.`, "Pass --project <the folder whose package.json has Playwright>, after installing the project's packages.");
}

/** Runs in the page. The container is what the eye sees around the element, which need not be its parent. */
function look(el: Element, arg: { container: string; styles: string[] }): Drawn {
  const box = (e: Element): Box => {
    const r = e.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  };
  const painted = (e: Element): boolean => {
    const s = getComputedStyle(e);
    const clear = /^(transparent|rgba\(.*, 0\))$/.test(s.backgroundColor) && s.backgroundImage === "none";
    return !clear || (parseFloat(s.borderTopWidth) > 0 && s.borderTopStyle !== "none") || s.boxShadow !== "none";
  };
  const own = box(el);
  const behind = document.elementsFromPoint(own.x + own.width / 2, own.y + own.height / 2);
  const container = arg.container ? document.querySelector(arg.container) : behind.find((e) => e !== el && !el.contains(e) && painted(e));
  const cut: string[] = [];
  if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) cut.push("content wider than its box");
  if (el.scrollHeight > el.clientHeight + 1 && el.clientHeight > 0) cut.push("content taller than its box");
  if (own.x < 0 || own.x + own.width > document.documentElement.clientWidth + 1) cut.push("past the screen's side");
  const all = getComputedStyle(el);
  const style = Object.fromEntries(arg.styles.map((k) => [k, String(all[k as keyof CSSStyleDeclaration])]));
  return { box: own, container: container ? box(container) : null, cut: cut.join(", ") || "no", style };
}

async function drawn(page: Page, selector: string, container: string): Promise<Drawn | string> {
  const found = page.locator(selector);
  try {
    await found.first().waitFor({ state: "visible", timeout: 10_000 });
  } catch {
    return "not on screen";
  }
  const count = await found.count();
  if (count !== 1) return `${count} elements match`;
  await found.scrollIntoViewIfNeeded();
  const d = await (await found.elementHandle()).evaluate(look, { container, styles: STYLES });
  return container && !d.container ? `container ${container} not on screen` : d;
}

type Row = [what: string, board: string, build: string, different: boolean];

/** The rows of one element: its size, its gap to the container on all four sides, what is cut off, then its style. */
function compare(board: Drawn | string, build: Drawn | string, tolerance: number): Row[] {
  if (typeof board === "string" || typeof build === "string") {
    return [["drawn", typeof board === "string" ? board : "yes", typeof build === "string" ? build : "yes", true]];
  }
  const numbers = (d: Drawn): Record<string, number> => {
    const { box: b, container: c } = d;
    const gaps = c && { "gap top": b.y - c.y, "gap right": c.x + c.width - b.x - b.width, "gap bottom": c.y + c.height - b.y - b.height, "gap left": b.x - c.x };
    return { width: b.width, height: b.height, ...gaps };
  };
  const [a, z] = [numbers(board), numbers(build)];
  const px = (n: number | undefined): string => (n === undefined ? "no container" : `${Math.round(n * 10) / 10}${n < -0.5 ? " (outside)" : ""}`);
  const rows = [...new Set([...Object.keys(a), ...Object.keys(z)])].map((k): Row => {
    const [x, y] = [a[k], z[k]];
    return [k, px(x), px(y), x === undefined || y === undefined || Math.abs(x - y) > tolerance];
  });
  rows.push(["cut off", board.cut, build.cut, board.cut !== build.cut]);
  return [...rows, ...STYLES.map((k): Row => [k, board.style[k] ?? "", build.style[k] ?? "", board.style[k] !== build.style[k]])];
}

/** A zoomed crop of the element with its container, or a note when it is not drawn. */
async function crop(page: Page, d: Drawn | string): Promise<string> {
  if (typeof d === "string") return `<p>${d}</p>`;
  const c = d.container ?? d.box;
  const x = Math.max(0, Math.min(c.x, d.box.x) - 8);
  const y = Math.max(0, Math.min(c.y, d.box.y) - 8);
  const clip = { x, y, width: Math.max(c.x + c.width, d.box.x + d.box.width) + 8 - x, height: Math.max(c.y + c.height, d.box.y + d.box.height) + 8 - y };
  return `<img src="data:image/png;base64,${(await page.screenshot({ clip, animations: "disabled" })).toString("base64")}">`;
}

async function measure(browser: Browser, o: { board: string; build: string; entries: Entry[]; sizes: string[]; out: string; tolerance: number; state?: string }): Promise<boolean> {
  const at = (target: string): string => (/^[a-z]+:\/\//.test(target) ? target : pathToFileURL(resolve(target)).href);
  let same = true;
  for (const size of o.sizes) {
    const [width, height] = size.split("x").map(Number);
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: ZOOM, ...(o.state ? { storageState: o.state } : {}) });
    const [board, build, sheet] = [await context.newPage(), await context.newPage(), await (await browser.newContext({})).newPage()];
    await board.goto(at(o.board));
    await build.goto(at(o.build));
    for (const [n, e] of o.entries.entries()) {
      const [a, z] = [await drawn(board, e.board, e.in?.board ?? ""), await drawn(build, e.build, e.in?.build ?? "")];
      const rows = compare(a, z, o.tolerance);
      const file = join(o.out, `${size}-${n + 1}-${e.name.replace(/[^A-Za-z0-9]+/g, "-")}.png`);
      await sheet.setContent(`<style>body{font:14px sans-serif}img{border:1px dashed #999;max-width:none}</style><h3>Board</h3>${await crop(board, a)}<h3>Build</h3>${await crop(build, z)}`);
      await sheet.screenshot({ path: file, fullPage: true });
      console.log(`\n${e.name} at ${size}, crops ${file}\n| what | board | build | |\n| --- | --- | --- | --- |`);
      for (const [what, x, y, different] of rows) console.log(`| ${what} | ${x} | ${y} | ${different ? "DIFFERENT" : ""} |`);
      if (rows.some((r) => r[3])) same = false;
    }
  }
  return same;
}

function readMap(path: string): Entry[] {
  const text = (v: unknown): boolean => typeof v === "string" && v !== "";
  const side = (v: unknown): boolean => typeof v === "object" && v !== null && text((v as Side).board) && text((v as Side).build);
  let map: unknown;
  try {
    map = JSON.parse(readFileSync(path, "utf8"));
  } catch { /* said below */ }
  if (Array.isArray(map) && map.length > 0 && map.every((e) => side(e) && text((e as Entry).name) && ((e as Entry).in === undefined || side((e as Entry).in)))) return map as Entry[];
  throw new MeasureError("MAP_INVALID", `${path} is not a list of elements to compare.`, 'Write [{"name": "Send", "board": ".send", "build": "[aria-label=Send]"}]; add "in": {"board": "...", "build": "..."} to name the box it sits in.');
}

async function main(): Promise<number> {
  const text = { type: "string" } as const;
  const { values: v } = parseArgs({ options: { board: text, build: text, map: text, size: { type: "string", multiple: true }, out: text, project: text, state: text, tolerance: text, help: { type: "boolean" } } });
  if (v.help) return console.log(USAGE), 0;
  const sizes = v.size ?? ["1280x800", "390x844"];
  const tolerance = Number(v.tolerance ?? 1);
  if (!v.board || !v.build || !v.map || !sizes.every((s) => /^[1-9]\d*x[1-9]\d*$/.test(s)) || !(tolerance >= 0)) throw new MeasureError("USAGE", "Missing or invalid flags.", USAGE);
  const entries = readMap(v.map);
  const out = v.out ?? join(tmpdir(), "design-measure");
  if (!existsSync(out)) mkdirSync(out, { recursive: true });
  const browser = await launch(v.project ?? ".");
  try {
    const same = await measure(browser, { board: v.board, build: v.build, entries, sizes, out, tolerance, state: v.state });
    console.log(`\nMeasured: ${same ? "PASS, nothing differs" : "FAIL, see DIFFERENT above"} (tolerance ${tolerance} px)`);
    return same ? 0 : 3;
  } finally {
    await browser.close();
  }
}

try {
  process.exit(await main());
} catch (e) {
  const known = e instanceof MeasureError;
  console.error(JSON.stringify({ code: known ? e.code : "MEASURE_FAILED", message: e instanceof Error ? e.message : String(e), fix: known ? e.fix : `Check that both pages open in a browser. ${USAGE}` }));
  process.exit(1);
}
