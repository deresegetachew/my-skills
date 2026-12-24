#!/usr/bin/env bun
// Shows and measures what is drawn, in a real browser, at each size and in each state of a page.
// Without --map it is for looking: a picture of the whole screen, and what stands in the way on it. With --map it
// compares a design board with the built page, element by element.
// It uses the project's own Playwright; the crew brings none. How to use it: runner/README.md, "measure".
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const USAGE = "bun measure.ts --build <URL or file> [--board <file or URL>] [--map <json>, with --board] [--scene <file.ts>] [--show <state of the scene> ...] [--size 1280x800 ...] [--board-size 1400x900] [--out <dir>] [--project <dir with Playwright>] [--state <storage state json>] [--tolerance 1] [--show-errors]\n--show-errors also prints the text of an error, which can hold what was typed, such as a password.";
const ZOOM = 3;
const STYLES = ["fontFamily", "fontSize", "fontWeight", "color", "backgroundColor", "borderTopWidth", "borderTopColor", "borderTopLeftRadius"];

class MeasureError extends Error {
  constructor(readonly code: string, message: string, readonly fix: string) {
    super(message);
  }
}

const SHOW_ERRORS = process.argv.includes("--show-errors");

/**
 * What went wrong, from a fixed list. No word of the error itself: one from the page, the browser or a scene can hold a
 * password or a token, in more forms than a filter can know.
 */
function why(e: unknown): string {
  const text = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  const kind = /strict mode violation/.test(text) ? "more than one element matches"
    : /timeout/i.test(text) ? "it took too long"
    : /Executable doesn't exist/.test(text) ? "the project's Playwright has no browser yet (`npx playwright install chromium`)"
    : /net::|navigat/i.test(text) ? "the address could not be opened"
    : /closed/i.test(text) ? "the page was closed"
    : "another error";
  return SHOW_ERRORS ? `${kind}. The error itself: ${text}` : kind;
}

/** An address as far as it may be printed: the host, and the first part of the path when it is a plain word. */
function place(address: string): string {
  if (!URL.canParse(address)) return "the page";
  const { host, pathname } = new URL(address);
  const first = pathname.split("/")[1] ?? "";
  return `${host}/${/^[a-z-]{0,20}$/i.test(first) ? first : "..."}`;
}

interface Side { board: string; build: string }
/** `in` names the box the element sits in on screen; left out, it is the nearest painted box behind it. */
interface Entry extends Side { name: string; in?: Side }
interface Box { x: number; y: number; width: number; height: number }
/** What a scene file may export: what to do before the page opens (mock an API, sign in) and how to reach each state. */
interface Scene { prepare?: (page: Page) => Promise<void>; states?: Record<string, (page: Page) => Promise<void>> }
interface Drawn { box: Box; container: Box | null; cut: string; style: Record<string, string> }

// The few Playwright calls used here, typed by hand: the package is the project's, not ours.
interface Handle { evaluate<A, R>(fn: (el: Element, arg: A) => R, arg: A): Promise<R> }
interface Locator { count(): Promise<number>; first(): Locator; waitFor(o: { state: string; timeout: number }): Promise<void>; elementHandle(): Promise<Handle>; scrollIntoViewIfNeeded(): Promise<void> }
interface Page { goto(url: string): Promise<{ ok(): boolean; status(): number } | null>; evaluate<R>(fn: () => R): Promise<R>; waitForTimeout(ms: number): Promise<void>; close(): Promise<void>; locator(selector: string): Locator; setContent(html: string): Promise<void>; screenshot(o: Record<string, unknown>): Promise<Buffer> }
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

/** Runs in the page. What a person would stumble over: controls cut off, covered or out of reach, and what lies over a picture. */
function survey(): string[] {
  const found: string[] = [];
  const tag = (e: Element): string => e.tagName.toLowerCase() + (e.classList[0] ? `.${e.classList[0]}` : "");
  const name = (e: Element): string => `"${(e.getAttribute("aria-label") ?? (/INPUT|SELECT|TEXTAREA/.test(e.tagName) ? e.getAttribute("name") : e.textContent) ?? "").replace(/\s+/g, " ").trim().slice(0, 40)}" (${tag(e)})`;
  /** The outermost box over `e` that does not hold it, or null when nothing is in front at this point. */
  const over = (e: Element, x: number, y: number): Element | null => {
    let top = document.elementFromPoint(x, y);
    if (!top || top === e || top.contains(e) || e.contains(top)) return null;
    while (top.parentElement && !top.parentElement.contains(e)) top = top.parentElement;
    return top;
  };
  /** The part of an element that the boxes around it leave, and the nearest of them a person can scroll. */
  const visible = (e: Element): { x: number; y: number; w: number; h: number; scroller: Element | null; hiddenBy: Element | null } => {
    const r = e.getBoundingClientRect();
    let [left, top, right, bottom] = [r.left, r.top, r.right, r.bottom];
    let [scroller, hiddenBy]: [Element | null, Element | null] = [null, null];
    let position = getComputedStyle(e).position;
    for (let p = e.parentElement; p && p !== document.body && position !== "fixed"; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (position === "absolute" && s.position === "static") continue; // its box does not cut this one
      position = s.position;
      const b = p.getBoundingClientRect();
      const [x, y] = [s.overflowX !== "visible" && (left < b.left - 0.5 || right > b.right + 0.5), s.overflowY !== "visible" && (top < b.top - 0.5 || bottom > b.bottom + 0.5)];
      const scrolls = (/auto|scroll/.test(s.overflowY) && p.scrollHeight > p.clientHeight) || (/auto|scroll/.test(s.overflowX) && p.scrollWidth > p.clientWidth);
      if (scrolls) scroller ??= p;
      if (scrolls && (x || y)) hiddenBy ??= p;
      if (x) [left, right] = [Math.max(left, b.left), Math.min(right, b.right)];
      if (y) [top, bottom] = [Math.max(top, b.top), Math.min(bottom, b.bottom)];
    }
    return { x: left, y: top, w: Math.max(0, right - left), h: Math.max(0, bottom - top), scroller, hiddenBy };
  };
  const further = new Set<string>();
  const root = document.documentElement;
  const turns = (axis: "overflowX" | "overflowY"): boolean => [root, document.body].every((b) => !/hidden|clip/.test(getComputedStyle(b)[axis]));
  /** Where an element is, after the page has scrolled to it when it lies above or below the window. */
  const bring = (e: Element): DOMRect => {
    const r = e.getBoundingClientRect();
    if ((r.top < innerHeight && r.bottom > 0) || !turns("overflowY")) return r;
    window.scrollTo({ top: r.top + window.scrollY - innerHeight / 2, behavior: "instant" });
    return e.getBoundingClientRect();
  };
  for (const e of document.querySelectorAll("a[href], button, input, select, textarea, [role=button], [tabindex='0']")) {
    const r = bring(e);
    const own = getComputedStyle(e);
    if (r.width < 2 || r.height < 2 || own.visibility !== "visible" || own.opacity === "0") continue;
    const seen = visible(e);
    if (seen.hiddenBy) further.add(tag(seen.hiddenBy)); // a person can scroll it into view
    if (seen.hiddenBy) continue;
    if (seen.w < r.width - 1 || seen.h < r.height - 1) {
      found.push(`cut off: ${name(e)}, ${Math.round(seen.w)}x${Math.round(seen.h)} of ${Math.round(r.width)}x${Math.round(r.height)} px is drawn`);
      continue;
    }
    if (r.right > innerWidth + 1 && !(root.scrollWidth > innerWidth && turns("overflowX"))) found.push(`out of reach: ${name(e)} ends ${Math.round(r.right - innerWidth)} px past the right side, and the page does not scroll there`);
    if (r.bottom > innerHeight + 1 && !(root.scrollHeight > innerHeight && turns("overflowY"))) found.push(`out of reach: ${name(e)} ends ${Math.round(r.bottom - innerHeight)} px below the window, and the page does not scroll`);
    const front = over(e, r.left + r.width / 2, r.top + r.height / 2);
    if (front && seen.scroller?.contains(front)) further.add(tag(seen.scroller)); // under a bar that stays while the rest scrolls
    else if (front) found.push(`covered: ${name(e)} is behind ${tag(front)}`);
  }
  for (const e of document.querySelectorAll("canvas, iframe, img, video, svg")) {
    bring(e);
    const seen = visible(e);
    if (seen.w * seen.h < 20_000) continue;
    const covers = new Map<string, number>();
    let points = 0;
    for (let i = 0; i < 400; i++) {
      const [x, y] = [seen.x + (seen.w * ((i % 20) + 0.5)) / 20, seen.y + (seen.h * (Math.floor(i / 20) + 0.5)) / 20];
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
      points++;
      const front = over(e, x, y);
      if (front) covers.set(tag(front), (covers.get(tag(front)) ?? 0) + 1);
    }
    for (const [front, n] of covers) if (n / points >= 0.1) found.push(`in front of a picture: ${front} covers ${Math.round((100 * n) / points)}% of ${tag(e)}; is what it is about still in view?`);
  }
  if (further.size > 0) found.push(`not looked at: what is further down in ${[...further].join(", ")}; scroll there in a state of the scene`);
  const inside = [...document.querySelectorAll("*")].filter((e) => e.shadowRoot || (e.tagName === "IFRAME" && e.getBoundingClientRect().width > 2)).map(tag);
  if (inside.length > 0) found.push(`not looked at: the controls inside ${[...new Set(inside)].join(", ")}, a page or component of its own; try them yourself`);
  window.scrollTo({ top: 0, behavior: "instant" });
  return found;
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

const AT_REST = "as opened";
interface Job { board?: string; build: string; entries?: Entry[]; sizes: string[]; boardSize?: string; scene: Scene; show: string[]; out: string; tolerance: number; state?: string }

/** Opens the pages for each size and state, and prints what is to be seen or measured there. False when something differs. */
async function run(browser: Browser, o: Job): Promise<boolean> {
  const at = (target: string): string => (/^[a-z]+:\/\//.test(target) ? target : pathToFileURL(resolve(target)).href);
  const looking = o.entries === undefined;
  const pageOf = async (size: string): Promise<Page> => {
    const [width, height] = size.split("x").map(Number);
    return (await browser.newContext({ viewport: { width, height }, deviceScaleFactor: looking ? 1 : ZOOM, reducedMotion: "reduce", ...(o.state ? { storageState: o.state } : {}) })).newPage();
  };
  const open = async (page: Page, target: string): Promise<void> => {
    const answer = await page.goto(at(target));
    if (answer && !answer.ok()) console.log(`\nWarning: ${place(at(target))} answered ${answer.status()}: this is not the screen.`);
  };
  let same = true;
  for (const size of o.sizes) {
    const board = o.board === undefined ? undefined : await pageOf(o.boardSize ?? size);
    if (board && o.board !== undefined) await open(board, o.board);
    if (looking && board) await board.screenshot({ path: join(o.out, `${size}-board.png`), fullPage: true });
    for (const state of o.show) {
      const build = await pageOf(size);
      const nth = Object.keys(o.scene.states ?? {}).indexOf(state) + 1; // two names may differ only in signs a file name can't hold
      const file = (name: string): string => join(o.out, [size, ...(state === AT_REST ? [] : [`state${nth}`, state]), name].join("-").replace(/[^A-Za-z0-9.]+/g, "-") + ".png");
      try {
        await o.scene.prepare?.(build);
        await open(build, o.build);
        await o.scene.states?.[state]?.(build);
      } catch (e) {
        throw new MeasureError("STATE_FAILED", `The page did not reach "${state}" at ${size}: ${why(e)}.`, "Mend that step in the scene file, or name the states that work with --show. --show-errors prints the error itself, and with it what was typed.");
      }
      if (looking) {
        await build.waitForTimeout(500);
        await build.screenshot({ path: file("build"), animations: "disabled", fullPage: true });
        const found = await build.evaluate(survey);
        console.log(`\n${state} at ${size}: open ${file("build")}\n${[...(found.some((f) => !f.startsWith("not looked at")) ? [] : ["no control is cut off, covered or out of reach"]), ...found].map((f) => `- ${f}`).join("\n")}`);
      }
      if (board && o.entries && !(await compareAll(browser, board, build, o.entries, `${size}${state === AT_REST ? "" : `, ${state}`}`, file, o.tolerance))) same = false;
      await build.close();
    }
  }
  return same;
}

async function compareAll(browser: Browser, board: Page, build: Page, entries: Entry[], where: string, file: (name: string) => string, tolerance: number): Promise<boolean> {
  const sheet = await (await browser.newContext({})).newPage();
  let same = true;
  for (const [n, e] of entries.entries()) {
    const [a, z] = [await drawn(board, e.board, e.in?.board ?? ""), await drawn(build, e.build, e.in?.build ?? "")];
    const rows = compare(a, z, tolerance);
    const path = file(`${n + 1}-${e.name}`);
    await sheet.setContent(`<style>body{font:14px sans-serif}img{border:1px dashed #999;max-width:none}</style><h3>Board</h3>${await crop(board, a)}<h3>Build</h3>${await crop(build, z)}`);
    await sheet.screenshot({ path, fullPage: true });
    console.log(`\n${e.name} at ${where}, crops ${path}\n| what | board | build | |\n| --- | --- | --- | --- |`);
    for (const [what, x, y, different] of rows) console.log(`| ${what} | ${x} | ${y} | ${different ? "DIFFERENT" : ""} |`);
    if (rows.some((r) => r[3])) same = false;
  }
  return same;
}

async function readScene(path: string | undefined): Promise<Scene> {
  if (path === undefined) return {};
  const wrong = (what: string): MeasureError => new MeasureError("SCENE_INVALID", `${path} is not a scene: ${what}.`, "Export `async function prepare(page)` and `const states = { \"menu open\": async (page) => { ... } }`; both may be left out. See runner/README.md, \"measure\".");
  let scene: Scene;
  try {
    scene = (await import(pathToFileURL(resolve(path)).href)) as Scene;
  } catch (e) {
    throw wrong(`it could not be loaded, ${why(e)}`);
  }
  if (scene.prepare !== undefined && typeof scene.prepare !== "function") throw wrong('"prepare" is no function');
  if (scene.states !== undefined && !Object.values(scene.states).every((f) => typeof f === "function")) throw wrong('"states" must hold functions');
  return scene;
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

const usage = (): MeasureError => new MeasureError("USAGE", "Missing or invalid flags.", USAGE);

function readFlags() {
  const text = { type: "string" } as const;
  const list = { type: "string", multiple: true } as const;
  const flag = { type: "boolean" } as const;
  try {
    return parseArgs({ options: { board: text, build: text, map: text, scene: text, show: list, size: list, "board-size": text, out: text, project: text, state: text, tolerance: text, "show-errors": flag, help: flag } }).values;
  } catch {
    throw usage();
  }
}

async function main(): Promise<number> {
  const v = readFlags();
  if (v.help) return console.log(USAGE), 0;
  const sizes = [...new Set(v.size ?? ["1280x800", "390x844"])];
  const tolerance = Number(v.tolerance ?? 1);
  const boardSize = v["board-size"];
  if (!v.build || (v.map && !v.board) || ![...sizes, ...(boardSize ? [boardSize] : [])].every((s) => /^[1-9]\d*x[1-9]\d*$/.test(s)) || !(tolerance >= 0)) throw usage();
  const entries = v.map === undefined ? undefined : readMap(v.map);
  const scene = await readScene(v.scene);
  const known = [...new Set([AT_REST, ...Object.keys(scene.states ?? {})])];
  const unknown = v.show?.find((s) => !known.includes(s));
  if (unknown !== undefined) throw new MeasureError("STATE_UNKNOWN", `The scene has no state "${unknown}".`, `Use one of: ${known.join(", ")}.`);
  const show = v.show ? [...new Set(v.show)] : entries ? [AT_REST] : known;
  const browser = await launch(v.project ?? ".");
  try {
    const out = v.out ?? mkdtempSync(join(tmpdir(), "design-measure-")); // its own: two checks may run at once
    mkdirSync(out, { recursive: true });
    const same = await run(browser, { board: v.board, build: v.build, entries, sizes, boardSize, scene, show, out, tolerance, state: v.state });
    console.log(entries ? `\nMeasured: ${same ? "PASS, nothing differs" : "FAIL, see DIFFERENT above"} (tolerance ${tolerance} px)` : "\nThis lists what a script can see. Open every picture and look yourself, then use the page.");
    return same ? 0 : 3;
  } finally {
    await browser.close();
  }
}

function fail(e: unknown): never {
  const known = e instanceof MeasureError;
  console.error(JSON.stringify({ code: known ? e.code : "MEASURE_FAILED", message: known ? e.message : `Stopped: ${why(e)}.`, fix: known ? e.fix : `Check that both pages open in a browser. ${USAGE}` }));
  process.exit(1);
}

// What a scene leaves running can fail too, and would be printed whole.
process.on("unhandledRejection", fail);
process.on("uncaughtException", fail);
main().then((code) => process.exit(code), fail);
