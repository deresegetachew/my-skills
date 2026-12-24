import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

// The crew has no Playwright of its own, so CI runs `measure.ts` with a stand-in that answers with the rectangles
// a real Chromium gave for measure-fixture/; what the script makes of them is its own code. With CREW_PLAYWRIGHT_FROM=<a folder whose package has Playwright> the
// same tests run in that real browser instead.

setDefaultTimeout(60_000);

const MEASURE = resolve(import.meta.dir, "measure.ts");
const FIXTURE = resolve(import.meta.dir, "measure-fixture");
const REAL = process.env.CREW_PLAYWRIGHT_FROM;

/** Runs in the child process, in place of Playwright. look.html is rebuilt from the boxes a real Chromium gave for it. */
function standIn(): unknown {
  type Box = [x: number, y: number, w: number, h: number];
  const field = { x: 40, y: 40, width: 320, height: 36 };
  const Y: Record<string, number> = { "board.html": 46, "build-wrong.html": 53, "build-fixed.html": 46 };
  let scrolled = 0;
  class El {
    shadowRoot = null;
    children: El[] = [];
    tagName: string;
    classList: string[];
    constructor(readonly kind: string, readonly box: Box, readonly parentElement: El | null, readonly css: Record<string, string> = {}, readonly textContent = "", readonly scrollHeight = box[3]) {
      const [tag = "", ...rest] = kind.split(".");
      this.tagName = tag.toUpperCase();
      this.classList = rest;
      parentElement?.children.push(this);
    }
    get clientHeight(): number { return this.box[3]; }
    get clientWidth(): number { return this.box[2]; }
    get scrollWidth(): number { return this.kind === "html" ? 1340 : this.box[2]; }
    getAttribute(): null { return null; }
    contains(o: El | null): boolean { return o !== null && (o === this || this.contains(o.parentElement)); }
    getBoundingClientRect(): object {
      const [x, y, width, height] = this.box;
      return { x, y: y - scrolled, left: x, top: y - scrolled, right: x + width, bottom: y - scrolled + height, width, height };
    }
    has(x: number, y: number): boolean {
      const [a, b, w, h] = this.box;
      const inside = x >= a && x < a + w && y >= b - scrolled && y < b - scrolled + h;
      const held = this.parentElement?.css.overflowY !== undefined && !(this.css.position === "absolute" && this.parentElement.css.position === undefined);
      return inside && (!held || (this.parentElement?.has(x, y) ?? true));
    }
    all(): El[] { return [this, ...this.children.flatMap((c) => c.all())]; }
  }
  const lookPage = (small: boolean): void => {
    const root = new El("html", [0, 0, 1280, 800], null, { overflowX: "hidden" }, "", 1560);
    const body = new El("body", [0, 0, 1280, 800], root, { overflowX: "hidden" });
    const cut = { position: "relative", overflowX: "hidden", overflowY: "hidden" };
    const turns = { overflowX: "auto", overflowY: "auto" };
    const over = { position: "absolute" };
    const add = (parent: El, kind: string, box: Box, css = {}, text = "", inner?: number): El => new El(kind, box, parent, css, text, inner);
    const stage = add(body, "div.stage", [0, 0, 800, 400], cut, "", 406);
    add(stage, "canvas", [0, 0, 800, 400], over);
    add(add(stage, "div.nav", [12, 372, 120, 34], over), "button", [12, 372, 120, 34], {}, "Back");
    add(stage, "button.half", [200, 394, 120, 34], over, "Half");
    add(stage, "button.under", [500, 150, 120, 34], over, "Turn");
    const window_ = add(stage, "div.window", small ? [670, 300, 130, 100] : [400, 100, 400, 300], over);
    add(window_, "button.next", small ? [670, 348, 120, 34] : [400, 148, 120, 34], {}, "Next");
    const list = add(body, "div.list", [0, 400, 1280, 60], turns, "", 222);
    ["One", "Two", "Three"].forEach((text, n) => add(list, "button", [0, 400 + 74 * n, 120, 34], {}, text));
    const card = add(body, "div.card", [0, 460, 300, 120], { ...turns, position: "relative" }, "", 242);
    add(card, "button", [0, 460, 120, 34], {}, "Below the bar");
    add(card, "button", [0, 527.5, 120, 34], {}, "Under the bar");
    add(card, "div.pinned", [0, 520, 300, 60], { position: "sticky" });
    add(add(body, "div.small", [0, 580, 1280, 0], { overflowX: "hidden", overflowY: "hidden" }), "button.free", [400, 500, 120, 34], over, "Free");
    add(body, "button.far", [1220, 20, 120, 34], over, "Far");
    add(body, "iframe", [0, 580, 100, 40]);
    const low = add(body, "div.low", [0, 1500, 300, 60], over);
    add(low, "button", [0, 1500, 120, 34], {}, "Low");
    add(low, "div.lid", [0, 1500, 300, 60], over);
    scrolled = 0;
    Object.assign(globalThis, {
      innerWidth: 1280,
      innerHeight: 800,
      window: { get scrollY() { return scrolled; }, scrollTo: (o: { top: number }) => { scrolled = Math.min(Math.max(0, o.top), 760); } },
      getComputedStyle: (e: El) => ({ position: "static", overflowX: "visible", overflowY: "visible", visibility: "visible", opacity: "1", ...e.css }),
      document: {
        documentElement: root,
        body,
        querySelectorAll: (s: string) => root.all().filter((e) => s === "*" || s.split(", ").includes(e.tagName.toLowerCase())),
        elementFromPoint: (x: number, y: number) => (x < 0 || y < 0 || x >= 1280 || y >= 800 ? null : (root.all().filter((e) => e.has(x, y)).at(-1) ?? null)), // the later one is in front
      },
    });
  };
  const page = (): unknown => {
    const files = require("node:fs") as { writeFileSync(path: string, text: string): void };
    let [y, small, name] = [0, false, "nobody"];
    return {
      goto: async (url: string) => {
        y = Y[url.split("/").pop() ?? ""] ?? 0;
        if (url.includes("/refused")) throw new Error(`goto: net::ERR_CONNECTION_REFUSED at ${url}\nCall log:\n  - navigating to "${url}"`);
        return url.includes("/gone") ? { ok: () => false, status: () => 404 } : null;
      },
      route: async (url: string, answer: (r: unknown) => Promise<void>) => {
        if (url === "https://api.example/me") await answer({ fulfill: async (o: { json: { name: string } }) => { name = o.json.name; } });
      },
      waitForSelector: async (s: string) => { if (s !== `text=${name}`) throw new Error("timeout"); },
      waitForTimeout: async () => {},
      click: async (s: string) => { if (s !== ".next") throw new Error(`no ${s}`); small = true; },
      // The words of a real Chromium for a field that is disabled.
      fill: async (s: string, value: string) => { throw new Error(`fill: Timeout 500ms exceeded.\nCall log:\n  - waiting for locator('${s}')\n    - fill("${value}")\n      - element is not enabled\n`); },
      evaluate: async (fn: () => unknown) => { lookPage(small); return fn(); },
      close: async () => {},
      locator: (selector: string) => {
        const l = {
          count: async () => (selector === ".many" ? 2 : 1),
          first: () => l,
          waitFor: async () => { if (selector === ".gone") throw new Error("timeout"); },
          scrollIntoViewIfNeeded: async () => {},
          elementHandle: async () => ({ evaluate: async (_: unknown, arg: { styles: string[] }) => ({ box: { x: 330, y, width: 26, height: 26 }, container: field, cut: "no", style: Object.fromEntries(arg.styles.map((k) => [k, "same"])) }) }),
        };
        return l;
      },
      setContent: async () => {},
      screenshot: async (o: { path?: string; fullPage?: boolean }) => { if (o.path) files.writeFileSync(o.path, o.fullPage ? "whole page" : "window"); return Buffer.from("png"); },
    };
  };
  return { launch: async () => ({ newContext: async () => ({ newPage: async () => page() }), close: async () => {} }) };
}
const FAKE = `exports.chromium = (${standIn.toString()})();`;

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop() ?? "", { recursive: true, force: true });
});

function measure(build: string, map: unknown, opts: { playwright?: boolean; flags?: string[]; out?: false } = {}): { exitCode: number; stdout: string; stderr: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "crew-measure-"));
  dirs.push(dir);
  const pkg = join(dir, "node_modules", "playwright");
  if (opts.playwright !== false && !REAL) {
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "package.json"), '{"name":"playwright","version":"0.0.0","main":"index.js"}');
    writeFileSync(join(pkg, "index.js"), FAKE);
  }
  writeFileSync(join(dir, "map.json"), JSON.stringify(map));
  const from = REAL && opts.playwright !== false ? REAL : dir;
  const compared = map === null ? [] : ["--board", join(FIXTURE, "board.html"), "--map", join(dir, "map.json")];
  const p = Bun.spawnSync(
    [process.execPath, MEASURE, ...compared, "--build", build.includes("://") ? build : join(FIXTURE, build), "--size", "1280x800", ...(opts.out === false ? [] : ["--out", join(dir, "out")]), "--project", from, ...(opts.flags ?? [])],
    { cwd: dir, stdout: "pipe", stderr: "pipe" },
  );
  return { exitCode: p.exitCode ?? 1, stdout: p.stdout.toString(), stderr: p.stderr.toString(), dir };
}

const MAP: unknown = JSON.parse(readFileSync(join(FIXTURE, "map.json"), "utf8"));

describe("measure", () => {
  test("the same CSS values with a wrong picture fail: the button is drawn outside its field", () => {
    for (const file of ["board.html", "build-wrong.html"]) {
      expect(readFileSync(join(FIXTURE, file), "utf8")).toContain(".send { position: absolute; right: 4px; bottom: 4px;");
    }
    const res = measure("build-wrong.html", MAP);
    expect(res.exitCode).toBe(3);
    expect(res.stdout).toContain("| gap bottom | 4 | -3 (outside) | DIFFERENT |");
    expect(res.stdout).toContain("| gap right | 4 | 4 |  |");
    expect(res.stdout).toContain("Measured: FAIL");
    expect(existsSync(join(res.dir, "out", "1280x800-1-Send-button.png"))).toBe(true);
  });

  test("the fixed page passes", () => {
    const res = measure("build-fixed.html", MAP);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).not.toContain("DIFFERENT");
    expect(res.stdout).toContain("Measured: PASS");
  });

  test("an element that is not drawn, or a selector that fits several, is a difference, not a pass", () => {
    const gone = measure("build-fixed.html", [{ name: "Send", board: ".send", build: ".gone" }]);
    expect(gone.exitCode).toBe(3);
    expect(gone.stdout).toContain("| drawn | yes | not on screen | DIFFERENT |");
    if (REAL) return; // `.many` exists only in the stand-in
    expect(measure("build-fixed.html", [{ name: "Send", board: ".send", build: ".many" }]).stdout).toContain("2 elements match");
  });

  test("no Playwright, or a map it cannot use, says what to do", () => {
    const none = measure("build-fixed.html", MAP, { playwright: false });
    expect([none.exitCode, (JSON.parse(none.stderr) as { code: string }).code]).toEqual([1, "PLAYWRIGHT_MISSING"]);
    expect(existsSync(join(none.dir, "out"))).toBe(false); // no empty folder is left
    const map = measure("build-fixed.html", []);
    expect([map.exitCode, (JSON.parse(map.stderr) as { code: string }).code]).toEqual([1, "MAP_INVALID"]);
  });

  const SCENE = ["--scene", join(FIXTURE, "scene.ts")];
  /** A scene file of a test's own. */
  function sceneOf(code: string): string[] {
    const dir = mkdtempSync(join(tmpdir(), "crew-scene-"));
    dirs.push(dir);
    writeFileSync(join(dir, "scene.ts"), code);
    return ["--scene", join(dir, "scene.ts")];
  }

  test("without a map it is for looking: a whole picture for each state, and what is cut off, covered or out of reach", () => {
    const res = measure("look.html", null, { flags: SCENE });
    expect(res.exitCode).toBe(0);
    const [first = "", second = ""] = res.stdout.split("window small at 1280x800");
    expect(first).toContain("as opened at 1280x800");
    expect(first.split("\n").filter((l) => l.startsWith("- "))).toEqual([
      '- cut off: "Back" (button), 120x28 of 120x34 px is drawn',
      '- cut off: "Half" (button.half), 120x6 of 120x34 px is drawn', // once, although its middle is behind the list
      '- covered: "Turn" (button.under) is behind div.window',
      '- out of reach: "Far" (button.far) ends 60 px past the right side, and the page does not scroll there',
      '- covered: "Low" (button) is behind div.lid', // far below the first window
      "- in front of a picture: div.window covers 38% of canvas; is what it is about still in view?",
      "- not looked at: what is further down in div.list, div.card; scroll there in a state of the scene",
      "- not looked at: the controls inside iframe, a page or component of its own; try them yourself",
    ]);
    // One, Two, Three and the two in the card are in view, or a scroll away; Free stands outside a box that does not cut it.
    expect(second).toContain('"Back"');
    expect(second).not.toMatch(/"Turn"|picture:/);
    const files = readdirSync(join(res.dir, "out")).sort();
    expect(files).toEqual(["1280x800-build.png", "1280x800-state1-window-small-build.png"]);
    if (!REAL) for (const f of files) expect(readFileSync(join(res.dir, "out", f), "utf8")).toBe("whole page");
  });

  test("a state is chosen with --show, also to measure in; one that is unknown or cannot be reached says so", () => {
    const one = measure("look.html", null, { flags: [...SCENE, "--show", "window small"] });
    expect(one.stdout).not.toContain("as opened");
    const unknown = measure("look.html", null, { flags: [...SCENE, "--show", "menu"] });
    expect([unknown.exitCode, unknown.stderr]).toEqual([1, expect.stringContaining('"code":"STATE_UNKNOWN"')]);
    expect(unknown.stderr).toContain("as opened, window small");
    const mapped = measure("build-fixed.html", MAP, { flags: [...SCENE, "--board-size", "1400x900"] });
    expect([mapped.exitCode, mapped.stdout]).toEqual([0, expect.stringContaining("Measured: PASS")]);
    const failing = sceneOf('export const states = { menu: async () => { throw new Error("no menu"); } };');
    expect(measure("look.html", null, { flags: failing }).stderr).toContain('"code":"STATE_FAILED","message":"The page did not reach \\"menu\\" at 1280x800: another error."');
    expect(measure("look.html", null, { flags: sceneOf("export const states = { menu: 5 };") }).stderr).toContain('"code":"SCENE_INVALID"');
  });

  // Quotes of every kind and a line break: no filter for quoted values holds against this one.
  const SECRET = 'ab"Hunter2 Sec\'ret`x\nTail9';
  const LEAK = /Hunter2|ret`x|Tail9|T0k3n/;
  const STEPS: Array<[kind: string, step: string]> = [
    ["it took too long", 'await page.fill("#pw", SECRET, { timeout: 500 });'], // the field is disabled
    ["more than one element matches", 'throw new Error(`locator.click: Error: strict mode violation: getByText(${SECRET}) resolved to 2 elements`);'],
    ["the address could not be opened", 'throw new Error("goto: net::ERR_FAILED at https://dana:" + encodeURIComponent(SECRET) + "@app.example/invite/T0k3n");'],
    ["the page was closed", 'throw new Error("Target page, context or browser has been closed " + SECRET);'],
    ["another error", "throw new Error(JSON.stringify({ password: SECRET }));"],
    ["another error", "throw SECRET;"],
    ["another error", "void Promise.reject(new Error(SECRET)); await new Promise((done) => setTimeout(done, 200));"], // left running
  ];
  const signIn = (step: string): string[] => sceneOf(`const SECRET = ${JSON.stringify(SECRET)};\nexport const states = { "signed in": async (page: { fill(...o: unknown[]): Promise<void> }) => { ${step} } };`);

  test("no word of an error is printed, only what kind it was: a password or a token never comes out", () => {
    for (const [kind, step] of STEPS) {
      const res = measure("look.html", null, { flags: signIn(step) });
      const { code, message } = JSON.parse(res.stderr) as { code: string; message: string };
      expect({ step, exit: res.exitCode, said: `${code}: ${message}` }).toEqual({ step, exit: 1, said: step.startsWith("void") ? `MEASURE_FAILED: Stopped: ${kind}.` : `STATE_FAILED: The page did not reach "signed in" at 1280x800: ${kind}.` });
      expect(res.stdout + res.stderr).not.toMatch(LEAK);
      for (const f of readdirSync(join(res.dir, "out"))) expect(f + readFileSync(join(res.dir, "out", f), "latin1")).not.toMatch(LEAK);
    }
    const broken = measure("look.html", null, { flags: sceneOf(`throw new Error(${JSON.stringify(SECRET)});`) });
    expect(broken.stderr).toContain("is not a scene: it could not be loaded, another error.");
    const flag = measure("look.html", null, { flags: [`--pasword=${SECRET}`] });
    expect([broken.stderr, flag.stderr].join()).not.toMatch(LEAK);
    expect((JSON.parse(flag.stderr) as { code: string }).code).toBe("USAGE");
  });

  test("an address is printed as its host and the first word of its path", () => {
    if (REAL) return; // nothing answers there
    const login = `http://dana:${encodeURIComponent(SECRET)}@app.example`;
    for (const [address, shown] of [[`${login}/invite/T0k3n/gone?token=T0k3n#T0k3n`, "app.example/invite"], [`${login}/T0k3n/gone`, "app.example/..."]] as const) {
      const gone = measure(address, null);
      expect(gone.stdout).toContain(`Warning: ${shown} answered 404: this is not the screen.`);
      expect(gone.stdout + gone.stderr).not.toMatch(LEAK);
    }
    const refused = measure(`${login}/invite/refused?token=T0k3n`, null);
    expect(refused.stderr).toContain('at 1280x800: the address could not be opened.');
    expect(refused.stdout + refused.stderr).not.toMatch(LEAK);
  });

  test("--show-errors prints the error itself, and its help says what that can hold", () => {
    const res = measure("look.html", null, { flags: [...signIn(STEPS[0]?.[1] ?? ""), "--show-errors"] });
    expect((JSON.parse(res.stderr) as { message: string }).message).toContain("Hunter2");
    const help = measure("look.html", null, { flags: ["--help"] }).stdout;
    expect(help).toMatch(/--show-errors .*what was typed, such as a password/);
  });

  test("each run has a folder of its own, and two states never share a picture", () => {
    const pictures = (out: string): string[] => [...out.matchAll(/: open (.+\.png)$/gm)].map((m) => m[1] ?? "");
    const alike = sceneOf('const none = async () => {}; export const states = { "menu open": none, "menu-open": none, "Menu open": none, "菜单": none, "as opened": none };');
    const runs = [measure("look.html", null, { flags: alike, out: false }), measure("look.html", null, { flags: alike, out: false })].map((r) => pictures(r.stdout));
    for (const run of runs) dirs.push(dirname(run[0] ?? ""));
    expect(runs.map((r) => r.length)).toEqual([5, 5]);
    expect(new Set(runs.flat().map((f) => f.toLowerCase())).size).toBe(10);
    for (const f of runs.flat()) expect(existsSync(f)).toBe(true);
  });
});
