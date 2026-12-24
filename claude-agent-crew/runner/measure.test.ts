import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// The crew has no Playwright of its own, so CI runs `measure.ts` with a stand-in that answers with the rectangles
// a real Chromium gave for measure-fixture/. With CREW_PLAYWRIGHT_FROM=<a folder whose package has Playwright> the
// same tests run in that real browser instead.

setDefaultTimeout(60_000);

const MEASURE = resolve(import.meta.dir, "measure.ts");
const FIXTURE = resolve(import.meta.dir, "measure-fixture");
const REAL = process.env.CREW_PLAYWRIGHT_FROM;

const FAKE = `
const field = { x: 40, y: 40, width: 320, height: 36 };
const send = (y) => ({ x: 330, y, width: 26, height: 26 });
const Y = { "board.html": 46, "build-wrong.html": 53, "build-fixed.html": 46 };
// What the survey gave in a real Chromium for look.html, before and after the click that makes the window small.
const SEEN = ${JSON.stringify([
  [`cut off: "Back" (button), 120x28 of 120x34 px is drawn`, `covered: "Turn" (button.under) is behind div.window`, `out of reach: "Far" (button.far) ends 60 px past the right side, and the page does not scroll there`, "in front of a picture: div.window covers 38% of canvas; is what it is about still in view?"],
  [`cut off: "Back" (button), 120x28 of 120x34 px is drawn`, `out of reach: "Far" (button.far) ends 60 px past the right side, and the page does not scroll there`],
])};
const page = () => {
  let y = 0, clicked = 0, name = "nobody";
  return {
    goto: async (url) => { y = Y[url.split("/").pop()]; },
    route: async (url, answer) => { if (url === "https://api.example/me") await answer({ fulfill: async (o) => { name = o.json.name; } }); },
    waitForSelector: async (s) => { if (s !== "text=" + name) throw new Error("timeout"); },
    waitForTimeout: async () => {},
    click: async (s) => { if (s !== ".next") throw new Error("no " + s); clicked = 1; },
    evaluate: async () => SEEN[clicked],
    close: async () => {},
    locator: (selector) => {
      const l = {
        count: async () => (selector === ".many" ? 2 : 1),
        first: () => l,
        waitFor: async () => { if (selector === ".gone") throw new Error("timeout"); },
        scrollIntoViewIfNeeded: async () => {},
        elementHandle: async () => ({ evaluate: async (fn, arg) => ({ box: send(y), container: field, cut: "no", style: Object.fromEntries(arg.styles.map((s) => [s, "same"])) }) }),
      };
      return l;
    },
    setContent: async () => {},
    screenshot: async (o) => { if (o.path) require("node:fs").writeFileSync(o.path, "png"); return Buffer.from("png"); },
  };
};
exports.chromium = { launch: async () => ({ newContext: async () => ({ newPage: async () => page() }), close: async () => {} }) };
`;

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop() ?? "", { recursive: true, force: true });
});

function measure(build: string, map: unknown, opts: { playwright?: boolean; flags?: string[] } = {}): { exitCode: number; stdout: string; stderr: string; dir: string } {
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
    [process.execPath, MEASURE, ...compared, "--build", join(FIXTURE, build), "--size", "1280x800", "--out", join(dir, "out"), "--project", from, ...(opts.flags ?? [])],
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
    const map = measure("build-fixed.html", []);
    expect([map.exitCode, (JSON.parse(map.stderr) as { code: string }).code]).toEqual([1, "MAP_INVALID"]);
  });

  test("without a map it is for looking: a whole picture for each state, and what is cut off, covered or out of reach", () => {
    const res = measure("look.html", null, { flags: ["--scene", join(FIXTURE, "scene.ts")] });
    expect(res.exitCode).toBe(0);
    const [first = "", second = ""] = res.stdout.split("window small at 1280x800");
    expect(first).toContain("as opened at 1280x800");
    for (const line of ['cut off: "Back" (button), 120x28 of 120x34 px', 'covered: "Turn" (button.under) is behind div.window', 'out of reach: "Far" (button.far)', "div.window covers 38% of canvas"]) expect(first).toContain(line);
    expect(res.stdout).not.toMatch(/"(One|Two|Three|Next|Below the bar|Under the bar)"/); // in view, or a scroll away
    expect(second).toContain('"Back"');
    expect(second).not.toMatch(/covered|picture:/);
    for (const name of ["1280x800-build.png", "1280x800-window-small-build.png"]) expect(existsSync(join(res.dir, "out", name))).toBe(true);
  });

  test("a state is chosen with --show, also to measure in; one that is unknown or cannot be reached says so", () => {
    const scene = ["--scene", join(FIXTURE, "scene.ts")];
    const one = measure("look.html", null, { flags: [...scene, "--show", "window small"] });
    expect(one.stdout).not.toContain("as opened");
    const unknown = measure("look.html", null, { flags: [...scene, "--show", "menu"] });
    expect([unknown.exitCode, unknown.stderr]).toEqual([1, expect.stringContaining('"code":"STATE_UNKNOWN"')]);
    expect(unknown.stderr).toContain("as opened, window small");
    const mapped = measure("build-fixed.html", MAP, { flags: ["--scene", join(FIXTURE, "scene.ts"), "--board-size", "1400x900"] });
    expect([mapped.exitCode, mapped.stdout]).toEqual([0, expect.stringContaining("Measured: PASS")]);

    const bad = join(mkdtempSync(join(tmpdir(), "crew-scene-")), "scene.ts");
    dirs.push(resolve(bad, ".."));
    writeFileSync(bad, 'export const states = { menu: async () => { throw new Error("no menu"); } };');
    expect(measure("look.html", null, { flags: ["--scene", bad] }).stderr).toContain('"code":"STATE_FAILED","message":"The page did not reach \\"menu\\" at 1280x800: no menu"');
    writeFileSync(bad, "export const states = { menu: 5 };");
    expect(measure("look.html", null, { flags: ["--scene", bad] }).stderr).toContain('"code":"SCENE_INVALID"');
  });
});
