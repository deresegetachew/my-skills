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
const page = () => {
  let y = 0;
  return {
    goto: async (url) => { y = Y[url.split("/").pop()]; },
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

function measure(build: string, map: unknown, opts: { playwright?: boolean } = {}): { exitCode: number; stdout: string; stderr: string; dir: string } {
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
  const p = Bun.spawnSync(
    [process.execPath, MEASURE, "--board", join(FIXTURE, "board.html"), "--build", join(FIXTURE, build), "--map", join(dir, "map.json"), "--size", "1280x800", "--out", join(dir, "out"), "--project", from],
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
});
