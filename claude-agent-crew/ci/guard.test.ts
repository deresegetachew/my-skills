// The crew's pull-request guard, tested as CI runs it: a small git repository with a base commit and a branch,
// the guard run as a command, and its exit code and output checked.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const GUARD = resolve(import.meta.dir, "guard.ts");
const roots: string[] = [];
setDefaultTimeout(60_000); // each test builds repositories and starts the guard a few times

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Files = Record<string, string | null>;

const ENV: Record<string, string> = {
  PATH: process.env.PATH ?? "",
  HOME: tmpdir(),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
};

function git(dir: string, args: string[], stdin?: string, enc: BufferEncoding = "utf8"): void {
  const p = Bun.spawnSync(["git", ...args], { cwd: dir, env: ENV, stdin: stdin === undefined ? "ignore" : Buffer.from(stdin, enc) });
  if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
}

const TEST = 'import { expect, test } from "bun:test";\ntest("adds", () => {\n  expect(1 + 1).toBe(2);\n});\n';

/** One commit for `git fast-import`: the files written, or for null deleted. */
function commit(ref: string, message: string, files: Files, from = "", enc: BufferEncoding = "utf8"): string {
  const data = (text: string): string => `data ${Buffer.byteLength(text, enc)}\n${text}\n`;
  const changes = Object.entries(files).map(([path, text]) =>
    text === null ? `D ${JSON.stringify(path)}\n` : `M 100644 inline ${JSON.stringify(path)}\n${data(text)}`);
  return `commit refs/heads/${ref}\nmark :1\ncommitter t <t@example.com> 0 +0000\n${data(message)}${from}${changes.join("")}\n`;
}

/** A repository whose `main` holds `base` (plus a source file) and whose current branch `work` adds `change`.
 * Two git commands, so the commits are written without checking the files out: the guard reads only commits.
 * With `latin1`, each character of a file is written as one byte, so a file need not be UTF-8. */
function pr(base: Files, change: Files, enc: BufferEncoding = "utf8"): string {
  const dir = mkdtempSync(join(tmpdir(), "crew-guard-"));
  roots.push(dir);
  git(dir, ["init", "-q", "-b", "work"]);
  const stream = commit("main", "base", { "src/app.ts": "export const a = 1;\n", ...base }, "", enc) + commit("work", "change", change, "from :1\n", enc);
  git(dir, ["fast-import", "--quiet"], stream, enc);
  return dir;
}

interface Result {
  code: number;
  out: string;
  err: string;
}

function guard(dir: string, labels: unknown = [], opts: { script?: string; env?: Record<string, string>; args?: string[] } = {}): Result {
  const args = opts.args ?? ["--base", "main", "--branch", "work", "--labels", JSON.stringify(labels)];
  // As the job runs it: without the checked project's bunfig.toml or .env.
  const p = Bun.spawnSync(["bun", "--config=/dev/null", "--no-env-file", opts.script ?? GUARD, ...args], { cwd: dir, env: { ...ENV, ...opts.env } });
  return { code: p.exitCode ?? -1, out: p.stdout.toString(), err: p.stderr.toString() };
}

/** Fails without the label, naming it and the finding; passes with it. */
function needsLabel(dir: string, label: string, finding: string): void {
  const without = guard(dir);
  expect(without.out).toContain(finding);
  expect(without.out).toContain(`needs the \`${label}\` label`);
  expect(without.code).toBe(1);
  const other = guard(dir, [label === "tests-reviewed" ? "deps-reviewed" : "tests-reviewed"]);
  expect(other.code, other.out).toBe(1);
  const withLabel = guard(dir, [label]);
  expect(withLabel.out).toContain("no blocking findings");
  expect(withLabel.out).toContain("reviewed by label");
  expect(withLabel.code).toBe(0);
}

function passes(dir: string): void {
  const r = guard(dir);
  expect(r.out).toBe("## Crew guard\n\n- ✅ no blocking findings\n");
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
}

describe("existing tests weakened", () => {
  test("a deleted test file needs tests-reviewed", () => {
    needsLabel(pr({ "src/app.test.ts": TEST }, { "src/app.test.ts": null }), "tests-reviewed", "deleted existing test `src/app.test.ts`");
  });

  test("a rewritten assertion needs tests-reviewed", () => {
    const dir = pr({ "src/app.test.ts": TEST }, { "src/app.test.ts": TEST.replace("toBe(2)", "toBeGreaterThan(0)") });
    needsLabel(dir, "tests-reviewed", "removes or changes 1 line(s) in `src/app.test.ts`, e.g. `expect(1 + 1).toBe(2);`");
  });

  test("a removed test case needs tests-reviewed", () => {
    const two = TEST + 'test("subtracts", () => {\n  expect(2 - 1).toBe(1);\n});\n';
    needsLabel(pr({ "tests/app.test.ts": two }, { "tests/app.test.ts": TEST }), "tests-reviewed", 'removes or changes 3 line(s) in `tests/app.test.ts`, e.g. `test("subtracts", () => {`');
  });

  test("Python and Go tests count too", () => {
    const py = "def test_adds():\n    assert 1 + 1 == 2\n";
    needsLabel(pr({ "pkg/test_math.py": py }, { "pkg/test_math.py": py.replace("== 2", "> 0") }), "tests-reviewed", "in `pkg/test_math.py`");
    const go = 'package m\nfunc TestAdd(t *testing.T) {\n\tif 1+1 != 2 {\n\t\tt.Fatal("no")\n\t}\n}\n';
    needsLabel(pr({ "m/math_test.go": go }, { "m/math_test.go": null }), "tests-reviewed", "deleted existing test `m/math_test.go`");
  });

  test("adding tests and assertions passes", () => {
    const more = TEST.replace("});", "  expect(2 + 2).toBe(4);\n});") + 'test("subtracts", () => {\n  expect(2 - 1).toBe(1);\n});\n';
    passes(pr({ "src/app.test.ts": TEST }, { "src/app.test.ts": more, "src/new.test.ts": TEST, "tests/helper.ts": "export const h = 1;\n" }));
  });

  test("a change outside the tests passes", () => {
    passes(pr({ "src/app.test.ts": TEST }, { "src/app.ts": "export const a = 2;\n", "README.md": "expect(nothing)\n" }));
  });

  const LONG = 'import { expect, test } from "bun:test";\nconst LIMIT = 10;\n// checks the shape\ntest("shape", () => {\n  expect(shape()).toEqual({\n' +
    '    a: 1,\n    b: 2,\n  });\n  expect(text()).toMatchInlineSnapshot(`"one"`);\n  expect(LIMIT).toBe(10);\n});\n';
  const weakened: [string, string, string][] = [
    ["an expected value inside a multi-line toEqual", "b: 2,", "b: 3,"],
    ["a constant", "LIMIT = 10", "LIMIT = 11"],
    ["an inline snapshot", '`"one"`', '`"two"`'],
    ["an assertion commented out", "  expect(LIMIT)", "  // expect(LIMIT)"],
  ];
  for (const [name, from, to] of weakened) {
    test(`${name} changed in an existing test file needs tests-reviewed`, () => {
      needsLabel(pr({ "src/app.test.ts": LONG }, { "src/app.test.ts": LONG.replace(from, to) }), "tests-reviewed", "removes or changes 1 line(s) in `src/app.test.ts`");
    });
  }

  test("changed line endings, blank lines and spaces at the end of a line pass", () => {
    const next = LONG.replace("// checks the shape", "\n// checks the shape  \n").replace(/\n/g, "\r\n");
    expect(next).not.toBe(LONG);
    passes(pr({ "src/app.test.ts": LONG }, { "src/app.test.ts": next + "/* a closed note */\n" }));
  });

  test("a re-indent needs tests-reviewed: a test indented under another, an assert moved into an except", () => {
    const tabs = pr({ "src/app.test.ts": LONG }, { "src/app.test.ts": LONG.replace(/^ {2}/gm, "\t\t") });
    needsLabel(tabs, "tests-reviewed", "removes or changes 6 line(s) in `src/app.test.ts`, e.g. `expect(shape()).toEqual({`");
    const two = "def test_a():\n    assert a() == 1\ndef test_b():\n    assert b() == 2\n";
    const nested = "def test_a():\n    assert a() == 1\n    def test_b():\n        assert b() == 2\n";
    needsLabel(pr({ "tests/test_x.py": two }, { "tests/test_x.py": nested }), "tests-reviewed", "removes or changes 2 line(s) in `tests/test_x.py`, e.g. `def test_b():`");
    const tried = "def test_a():\n    try:\n        a()\n    except ValueError:\n        pass\n    assert a() == 1\n";
    const caught = tried.replace("    assert", "        assert");
    needsLabel(pr({ "tests/test_x.py": tried }, { "tests/test_x.py": caught }), "tests-reviewed", "removes or changes 1 line(s) in `tests/test_x.py`, e.g. `assert a() == 1`");
  });

  test("a changed byte that is not UTF-8 needs tests-reviewed, and a line that is UTF-8 is shown as written", () => {
    const body = (byte: string): string => `def test_name():\n    expect(name).toBe("caf${byte}")\n`;
    const dir = pr({ "tests/test_a.py": body("\xE9") }, { "tests/test_a.py": body("\xE8") }, "latin1");
    needsLabel(dir, "tests-reviewed", "removes or changes 1 line(s) in `tests/test_a.py`");
    needsLabel(pr({ "tests/test_a.py": body("é") }, { "tests/test_a.py": body("è") }), "tests-reviewed", 'e.g. `expect(name).toBe("café")`');
  });

  const counted: [string, string, string][] = [
    ["a comment", "// checks the shape", "// checks it"],
    ["an import", 'import { expect, test } from "bun:test";', 'import { describe, expect, test } from "bun:test";'],
    ["the spacing inside a line", "a: 1,", "a:  1 ,"],
  ];
  for (const [name, from, to] of counted) {
    test(`${name} changed in an existing test file needs tests-reviewed: no line is exempt`, () => {
      needsLabel(pr({ "src/app.test.ts": LONG }, { "src/app.test.ts": LONG.replace(from, to) }), "tests-reviewed", `removes or changes 1 line(s) in \`src/app.test.ts\`, e.g. \`${from}\``);
    });
  }

  test("an import changed from the source to a stub needs tests-reviewed", () => {
    const body = 'import { f } from "../src/f";\ntest("f", () => {\n  expect(f()).toBe(1);\n});\n';
    const dir = pr({ "tests/f.test.ts": body }, { "tests/f.test.ts": body.replace('"../src/f"', '"./f.stub"') });
    needsLabel(dir, "tests-reviewed", 'removes or changes 1 line(s) in `tests/f.test.ts`, e.g. `import { f } from "../src/f";`');
  });

  test("a name added to an import by a new import line passes", () => {
    passes(pr({ "src/app.test.ts": LONG }, { "src/app.test.ts": LONG.replace("const LIMIT", 'import { describe } from "bun:test";\nconst LIMIT') }));
  });

  test("the closing of a header comment moved below a test needs tests-reviewed", () => {
    const header = `/*\n * what this file checks\n */\n${TEST}`;
    const closedLater = `/*\n * what this file checks\n${TEST} */\n`;
    expect(closedLater.split("\n").length).toBe(header.split("\n").length);
    needsLabel(pr({ "src/app.test.ts": header }, { "src/app.test.ts": closedLater }), "tests-reviewed", "removes or changes 1 line(s) in `src/app.test.ts`, e.g. `*/`");
  });

  test("an assertion deleted and added again inside an unused function needs tests-reviewed", () => {
    const body = 'test("r", () => {\n  const r = f();\n  expect(r).toBe(1);\n});\n';
    const unused = 'test("r", () => {\n  const r = f();\n});\nfunction unused(r: number) {\n  expect(r).toBe(1);\n}\n';
    needsLabel(pr({ "src/r.test.ts": body }, { "src/r.test.ts": unused }), "tests-reviewed", "removes or changes 1 line(s) in `src/r.test.ts`");
  });

  test("two expected values swapped between two toEqual blocks need tests-reviewed", () => {
    const two = 'test("one", () => {\n  expect(one()).toEqual({\n    a: 1,\n  });\n});\ntest("seven", () => {\n  expect(seven()).toEqual({\n    a: 7,\n  });\n});\n';
    const swapped = two.replace("a: 1,", "a: X,").replace("a: 7,", "a: 1,").replace("a: X,", "a: 7,");
    needsLabel(pr({ "src/two.test.ts": two }, { "src/two.test.ts": swapped }), "tests-reviewed", "removes or changes 2 line(s) in `src/two.test.ts`, e.g. `a: 1,`");
  });

  test("a changed region too large to compare counts whole, so even additions at both ends ask for the label", () => {
    const body = Array.from({ length: 4100 }, (_, i) => `expect(v${i}).toBe(${i});\n`).join("");
    const dir = pr({ "src/big.test.ts": body }, { "src/big.test.ts": `// top\n${body}// bottom\n` });
    needsLabel(dir, "tests-reviewed", "removes or changes 4100 line(s) in `src/big.test.ts`");
    const small = body.split("\n").slice(0, 3000).join("\n") + "\n";
    expect(guard(pr({ "src/big.test.ts": small }, { "src/big.test.ts": `// top\n${small}// bottom\n` }), [], { args: ["--base", "main"] }).out).toContain("no blocking findings");
  });

  test("added lines that stop a test running pass: the guard cannot see them", () => {
    passes(pr({ "src/app.test.ts": LONG }, { "src/app.test.ts": LONG.replace('test("shape", () => {\n', 'test("shape", () => {\n  return;\n') }));
  });

  test("a test file moved with the same content is not a deletion", () => {
    const skipped = `${LONG}test.todo("more");\n`;
    passes(pr({ "src/app.test.ts": skipped }, { "src/app.test.ts": null, "src/lib/app.test.ts": skipped }));
  });

  test("a rename does not hide a deletion: moved and changed, or moved out of the tests", () => {
    const less = LONG.replace("  expect(LIMIT).toBe(10);\n", "");
    needsLabel(pr({ "src/app.test.ts": LONG }, { "src/app.test.ts": null, "src/lib/app.test.ts": less }), "tests-reviewed", "deleted existing test `src/app.test.ts`");
    needsLabel(pr({ "src/app.test.ts": LONG }, { "src/app.test.ts": null, "src/app.txt": LONG }), "tests-reviewed", "deleted existing test `src/app.test.ts`");
    needsLabel(pr({ "tests/app.ts": LONG }, { "tests/app.ts": null, "src/app.ts": LONG }), "tests-reviewed", "deleted existing test `tests/app.ts`");
  });

  const renames: [string, string][] = [["tests/a.test.ts", "tests/a.test.ts.off"], ["tests/test_a.py", "tests/disabled_a.txt"], ["a.test.ts", "tests/helpers/a.ts"]];
  for (const [from, to] of renames) {
    test(`${from} moved to ${to} with the same content is a deleted test: the file name changed`, () => {
      needsLabel(pr({ [from]: TEST }, { [from]: null, [to]: TEST }), "tests-reviewed", `deleted existing test \`${from}\``);
    });
  }

  test("of two copies of a test deleted, one arriving elsewhere covers only one", () => {
    const r = guard(pr({ "a/x.test.ts": TEST, "b/x.test.ts": TEST }, { "a/x.test.ts": null, "b/x.test.ts": null, "c/x.test.ts": TEST }));
    expect(r.out).toContain("deleted existing test `b/x.test.ts`");
    expect(r.out).not.toContain("`a/x.test.ts`");
    expect(r.code).toBe(1);
  });

  test("a file name with a quote, a tab and a newline is handled", () => {
    const odd = 'src/we"ird\tna\nme.test.ts';
    needsLabel(pr({ [odd]: TEST }, { [odd]: null }), "tests-reviewed", `deleted existing test \`${odd}\``);
    needsLabel(pr({ [odd]: TEST }, { [odd]: TEST.replace("toBe(2)", "toBe(3)") }), "tests-reviewed", `removes or changes 1 line(s) in \`${odd}\``);
  });

  test("the default paths cover other languages, and tests folders in any case", () => {
    const tests = ["spec/models/a.rb", "lib/a_spec.rb", "src/FooTest.java", "src/a_test.rs", "pkg/a.test.py", "src/A.spec.vue", "cypress/a.cy.ts",
      "pkg/conftest.py", "Tests/a.cs", "src/TESTS/a.py"];
    const golden = ["src/a.snap", "pkg/expected/a.txt", "pkg/testdata/a.json"];
    const notTests = ["src/Latest.java", "tests/README.md", "src/TESTS/notes.txt"]; // under a tests folder, .md and .txt are not test files
    const all = [...tests, ...golden, ...notTests];
    const r = guard(pr(Object.fromEntries(all.map((f) => [f, `${f}\n`])), Object.fromEntries(all.map((f) => [f, null]))));
    for (const f of tests) expect(r.out).toContain(`deleted existing test \`${f}\``);
    for (const f of golden) expect(r.out).toContain(`deleted existing expected output \`${f}\``);
    for (const f of notTests) expect(r.out).not.toContain(f);
    expect(r.code).toBe(1);
  });
});

describe("skip, only and todo", () => {
  const cases: [string, string][] = [
    ["test.skip", 'test.skip("adds", () => {'],
    ["it.only", 'it.only("adds", () => {'],
    ["describe.skip", 'describe.skip("math", () => {'],
    ["xit", 'xit("adds", () => {'],
    ["xdescribe", 'xdescribe("math", () => {'],
    ["test.todo", 'test.todo("subtracts");'],
    ["bracket skip", "it['skip'](\"adds\", () => {"],
    ["describe.skip.each", 'describe.skip.each([1])("math", () => {'],
    ["it.skip.each", 'it.skip.each([1])("adds", () => {'],
    ["test.skipIf", 'test.skipIf(true)("adds", () => {'],
    ["test.if", 'test.if(false)("adds", () => {'],
    ["test.failing", 'test.failing("adds", () => {'],
    ["it.concurrent.skip", 'it.concurrent.skip("adds", () => {'],
    ["fdescribe", 'fdescribe("math", () => {'],
    ["fit", 'fit("adds", () => {'],
    ["xtest", 'xtest("adds", () => {'],
    ["spaced skip", 'it . skip("adds", () => {'],
    ["skip held in a variable", "const t = it.skip;"],
    ["fixme", 'test.fixme("adds", () => {'],
    ["pytest xfail", "@pytest.mark.xfail"],
    ["bare @skip", '@skip("later")'],
    ["pytest.skip in a body", 'pytest.skip("later")'],
    ["pytestmark", "pytestmark = pytest.mark.skip"],
    ["Go t.Skip", 't.Skip("later")'],
  ];
  for (const [name, line] of cases) {
    test(`a new ${name} needs tests-reviewed`, () => {
      const dir = pr({ "src/app.test.ts": TEST }, { "src/app.test.ts": `${TEST}${line}\n` });
      needsLabel(dir, "tests-reviewed", `adds a skip/only/todo in \`src/app.test.ts\`: \`${line}\``);
    });
  }

  test("words that only look like a marker pass", () => {
    const more = `${TEST}test("returns only what fit, and skips the rest", () => {\n  expect(model.fit(skipped)).toBe(todo);\n});\n`;
    passes(pr({ "src/app.test.ts": TEST }, { "src/app.test.ts": more }));
  });

  test("a marker that was already on the base, or outside a test file, passes", () => {
    const skipped = `${TEST}test.todo("subtracts");\n`;
    passes(pr({ "src/app.test.ts": skipped }, { "src/app.test.ts": `${skipped}// a note\n`, "src/app.ts": 'it.skip("x");\n' }));
  });
});

describe("golden and expected outputs", () => {
  test("a changed one needs tests-reviewed", () => {
    const dir = pr({ "src/__snapshots__/app.snap": "one\n" }, { "src/__snapshots__/app.snap": "two\n" });
    needsLabel(dir, "tests-reviewed", "changed existing expected output `src/__snapshots__/app.snap`");
  });

  test("a deleted one needs tests-reviewed", () => {
    const dir = pr({ "tests/fixtures/in.json": "{}\n", "golden-set/a.txt": "a\n" }, { "tests/fixtures/in.json": null, "golden-set/a.txt": null });
    needsLabel(dir, "tests-reviewed", "deleted existing expected output `tests/fixtures/in.json`");
    expect(guard(dir).out).toContain("deleted existing expected output `golden-set/a.txt`");
  });

  const moves: [string, string][] = [["src/__snapshots__/a.test.ts.snap", "src/__snapshots__/old/a.test.ts.snap"], ["src/a.snap", "attic/a.snap"]];
  for (const [from, to] of moves) {
    test(`${from} moved to ${to} with the same name and content needs tests-reviewed: no move is exempt`, () => {
      needsLabel(pr({ [from]: "one\n" }, { [from]: null, [to]: "one\n" }), "tests-reviewed", `deleted existing expected output \`${from}\``);
    });
  }

  test("a new one passes", () => {
    passes(pr({ "tests/fixtures/in.json": "{}\n" }, { "tests/fixtures/more.json": "{}\n", "src/__snapshots__/new.snap": "x\n" }));
  });
});

describe("dependencies", () => {
  const pkg = (deps: object, dev: object = {}): string => JSON.stringify({ name: "x", dependencies: deps, devDependencies: dev }, null, 2) + "\n";
  const PKG = "which decides what is installed or what runs on install";

  test("package.json: a new one needs deps-reviewed", () => {
    const dir = pr({ "package.json": pkg({ a: "1.0.0" }) }, { "package.json": pkg({ a: "1.0.0", zed: "2.0.0" }, { left: "1.0.0" }) });
    needsLabel(dir, "deps-reviewed", `\`package.json\` changes \`dependencies\`, ${PKG}`);
    expect(guard(dir).out).toContain(`\`package.json\` changes \`devDependencies\`, ${PKG}`);
  });

  test("package.json: a changed version of an existing one needs deps-reviewed, and so does a removal", () => {
    needsLabel(pr({ "package.json": pkg({ a: "1.0.0" }) }, { "package.json": pkg({ a: "1.0.1" }) }), "deps-reviewed", "`package.json` changes `dependencies`");
    for (const next of [pkg({ a: "^1.0.0" }), pkg({ a: "npm:evil@1.0.0" }), pkg({ a: "file:../a" }), pkg({})]) {
      const r = guard(pr({ "package.json": pkg({ a: "1.0.0" }) }, { "package.json": next }));
      expect(r.out).toContain("`package.json` changes `dependencies`");
      expect(r.code).toBe(1);
    }
  });

  test("package.json: version, description or another field changed, or the same dependencies and scripts in another order, passes", () => {
    const was = JSON.stringify({ name: "x", version: "1.0.0", description: "one", dependencies: { a: "1.0.0", b: "1.0.0" }, scripts: { build: "a", lint: "c" } });
    const next = JSON.stringify({ name: "y", version: "1.0.1", description: "two", scripts: { lint: "c", build: "a" }, dependencies: { b: "1.0.0", a: "1.0.0" } }, null, 2);
    passes(pr({ "package.json": was }, { "package.json": next }));
  });

  test("a new manifest in a subfolder with dependencies needs deps-reviewed", () => {
    const dir = pr({}, { "apps/web/package.json": pkg({ react: "19.0.0" }) });
    needsLabel(dir, "deps-reviewed", "`apps/web/package.json` changes `dependencies`");
  });

  const lists = ["workspaces", "trustedDependencies", "bundleDependencies", "bundledDependencies"];
  for (const part of ["peerDependencies", "optionalDependencies", "overrides", "resolutions", "pnpm", "patchedDependencies", "packageManager", ...lists]) {
    test(`package.json: a difference under ${part} needs deps-reviewed`, () => {
      const value = (v: string): unknown => (part === "pnpm" ? { overrides: { b: v } } : part === "packageManager" ? `pnpm@${v}` : lists.includes(part) ? [v] : { b: v });
      const body = (v: string): string => JSON.stringify({ dependencies: { a: "1.0.0" }, [part]: value(v) });
      needsLabel(pr({ "package.json": body("1.0.0") }, { "package.json": body("1.0.1") }), "deps-reviewed", `\`package.json\` changes \`${part}\``);
      const without = JSON.stringify({ dependencies: { a: "1.0.0" } });
      for (const [was, next] of [[without, body("1.0.0")], [body("1.0.0"), without]] as const) {
        const r = guard(pr({ "package.json": was }, { "package.json": next }));
        expect(r.out).toContain(`\`package.json\` changes \`${part}\`, ${PKG} (needs the \`deps-reviewed\` label`);
      }
    });
  }

  test("package.json: a new, changed or removed install script needs deps-reviewed as well as tests-reviewed; another script only tests-reviewed", () => {
    const scripts = (s: object): string => JSON.stringify({ name: "x", scripts: s });
    const both = (dir: string, name: string): void => {
      const r = guard(dir, ["tests-reviewed"]);
      expect(r.out).toContain(`\`package.json\` changes \`scripts.${name}\`, ${PKG} (needs the \`deps-reviewed\` label`);
      expect(r.code).toBe(1);
      expect(guard(dir, ["deps-reviewed"]).out).toContain(`\`package.json\` changes \`scripts.${name}\`, which decides how the tests run (needs the \`tests-reviewed\` label`);
      expect(guard(dir, ["deps-reviewed"]).code).toBe(1);
      expect(guard(dir, ["tests-reviewed", "deps-reviewed"]).code).toBe(0);
    };
    for (const name of ["preinstall", "install", "postinstall", "prepare"]) both(pr({ "package.json": scripts({}) }, { "package.json": scripts({ [name]: "node x.js" }) }), name);
    both(pr({ "package.json": scripts({ prepare: "a" }) }, { "package.json": scripts({ prepare: "b" }) }), "prepare");
    both(pr({ "package.json": scripts({ prepare: "a", build: "a" }) }, { "package.json": scripts({ build: "a" }) }), "prepare");
    const other = pr({ "package.json": scripts({ prepare: "a", build: "a" }) }, { "package.json": scripts({ prepare: "a", build: "b" }) });
    needsLabel(other, "tests-reviewed", "`package.json` changes `scripts.build`");
    expect(guard(other).out).not.toContain("deps-reviewed");
  });

  const manifests = ["pnpm-workspace.yaml", "requirements-dev.txt", "pyproject.toml", "setup.py", "go.mod", "go.work", "Cargo.toml", ".cargo/config.toml",
    "crates/a/.cargo/config.toml", "Gemfile", "deno.json", "pom.xml", "apps/a/build.gradle.kts", ".npmrc", "Pipfile", "composer.json", "deno.jsonc", ".yarnrc.yml"];
  const counts = (file: string): string => `changed package manifest \`${file}\` (any change to it counts) (needs the \`deps-reviewed\` label`;
  for (const file of manifests) {
    test(`${file}: every change needs deps-reviewed`, () => {
      needsLabel(pr({ [file]: "one\n" }, { [file]: "two\n" }), "deps-reviewed", `changed package manifest \`${file}\` (any change to it counts)`);
    });
  }

  test("a manifest added or deleted needs deps-reviewed too", () => {
    const added = guard(pr({}, Object.fromEntries(manifests.map((f) => [f, "one\n"]))));
    const deleted = guard(pr(Object.fromEntries(manifests.map((f) => [f, "one\n"])), Object.fromEntries(manifests.map((f) => [f, null]))));
    for (const file of manifests) {
      expect(added.out).toContain(counts(file));
      expect(deleted.out).toContain(counts(file));
    }
    expect([added.code, deleted.code]).toEqual([1, 1]);
  });

  test("setup.cfg holds both dependencies and test settings, so it needs both labels", () => {
    const dir = pr({ "setup.cfg": "one\n" }, { "setup.cfg": "two\n" });
    expect(guard(dir, ["tests-reviewed"]).out).toContain("changed package manifest `setup.cfg`");
    expect(guard(dir, ["deps-reviewed"]).out).toContain("changed test runner configuration `setup.cfg`");
    expect(guard(dir, ["deps-reviewed"]).code).toBe(1);
    expect(guard(dir, ["tests-reviewed", "deps-reviewed"]).code).toBe(0);
  });

  const locks = ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb", "Cargo.lock", "go.sum", "poetry.lock", "apps/a/uv.lock",
    "npm-shrinkwrap.json", "Gemfile.lock", "Pipfile.lock", "deno.lock", "composer.lock", "apps/a/gradle.lockfile"];
  for (const file of locks) {
    test(`${file}: every change needs deps-reviewed, whatever else changes`, () => {
      needsLabel(pr({ [file]: "one\n" }, { [file]: "two\n" }), "deps-reviewed", `changed lockfile \`${file}\``);
    });
  }

  test("a lockfile changed needs deps-reviewed whatever else changes: only a version bump of the package, or a bumped dependency", () => {
    const versioned = (version: string): string => JSON.stringify({ name: "x", version, dependencies: { a: "1.0.0" } });
    const dir = pr({ "package.json": versioned("1.0.0"), "bun.lock": "one\n" }, { "package.json": versioned("1.0.1"), "bun.lock": "two\n" });
    needsLabel(dir, "deps-reviewed", "changed lockfile `bun.lock`");
    expect(guard(dir).out).not.toContain("`package.json`");
    const bumped = guard(pr({ "package.json": pkg({ a: "1.0.0" }), "bun.lock": "one\n" }, { "package.json": pkg({ a: "1.0.1" }), "bun.lock": "two\n" }));
    expect(bumped.out).toContain("changed lockfile `bun.lock`");
    expect(bumped.out).toContain("`package.json` changes `dependencies`");
  });

  test("a manifest that does not parse fails whatever the labels", () => {
    const r = guard(pr({ "package.json": pkg({}) }, { "package.json": "{ not json" }), ["deps-reviewed", "tests-reviewed"]);
    expect(r.out).toContain("`package.json` can't be read as a package manifest");
    expect(r.code).toBe(1);
  });
});

describe("test runner configuration", () => {
  const configs = ["vitest.config.ts", "vite.config.ts", "apps/web/jest.config.js", "playwright.config.mts", "cypress.config.ts", "karma.conf.js", ".mocharc.json",
    "pytest.ini", "tox.ini", "bunfig.toml", "vitest.workspace.ts", "Jest.config.js", "apps/web/VITEST.CONFIG.TS", "Pytest.INI"];
  for (const file of configs) {
    test(`${file}: every change needs tests-reviewed`, () => {
      needsLabel(pr({ [file]: "one\n" }, { [file]: "two\n" }), "tests-reviewed", `changed test runner configuration \`${file}\``);
    });
  }

  test("a new bunfig.toml or tox.ini, and a deleted configuration, need it too", () => {
    needsLabel(pr({}, { "bunfig.toml": '[test]\npreload = ["./mock.ts"]\n' }), "tests-reviewed", "changed test runner configuration `bunfig.toml`");
    needsLabel(pr({}, { "tox.ini": "[pytest]\naddopts = --ignore=tests\n" }), "tests-reviewed", "changed test runner configuration `tox.ini`");
    needsLabel(pr({ "jest.config.js": "one\n" }, { "jest.config.js": null }), "tests-reviewed", "changed test runner configuration `jest.config.js`");
  });

  test("vite.config.ts gaining test.exclude needs tests-reviewed", () => {
    const vite = 'import { defineConfig } from "vite";\nexport default defineConfig({});\n';
    const dir = pr({ "vite.config.ts": vite }, { "vite.config.ts": vite.replace("{}", '{ test: { exclude: ["**/*.test.ts"] } }') });
    needsLabel(dir, "tests-reviewed", "changed test runner configuration `vite.config.ts`");
  });

  const scripts = (s: object, more: object = {}): string => JSON.stringify({ name: "x", scripts: s, ...more });
  const RUNS = "which decides how the tests run";

  test("package.json: a changed test script needs tests-reviewed, and so does any other script: the test script may call it", () => {
    const dir = pr({ "package.json": scripts({ test: "bun test", build: "a" }) }, { "package.json": scripts({ test: "true", build: "a" }) });
    needsLabel(dir, "tests-reviewed", `\`package.json\` changes \`scripts.test\`, ${RUNS}`);
    const called = pr({ "package.json": scripts({ test: "bun run check", check: "bun test" }) }, { "package.json": scripts({ test: "bun run check", check: "true" }) });
    needsLabel(called, "tests-reviewed", `\`package.json\` changes \`scripts.check\`, ${RUNS}`);
    expect(guard(called).out).not.toContain("scripts.test");
  });

  test("package.json: test:unit set to true needs tests-reviewed, and so does every script added, changed or removed", () => {
    const dir = pr({ "package.json": scripts({ "test:unit": "vitest run" }) }, { "package.json": scripts({ "test:unit": "true" }) });
    needsLabel(dir, "tests-reviewed", `\`package.json\` changes \`scripts.test:unit\`, ${RUNS}`);
    const all = { test: "a", "test:e2e": "a", tests: "a", pretest: "a", posttest: "a", attest: "a", same: "a" };
    const r = guard(pr({ "package.json": scripts(all) }, { "apps/new/package.json": scripts({ test: "a" }), "package.json": scripts({ attest: "b", lint: "c", same: "a" }) }));
    for (const name of ["test", "test:e2e", "tests", "pretest", "posttest", "attest", "lint"]) expect(r.out).toContain(`\`package.json\` changes \`scripts.${name}\`, ${RUNS}`);
    expect(r.out).toContain("`apps/new/package.json` changes `scripts.test`");
    expect(r.out).not.toContain("scripts.same");
    expect(r.code).toBe(1);
  });

  for (const runner of ["jest", "vitest", "mocha", "ava"]) {
    test(`package.json: a ${runner} key added or changed needs tests-reviewed`, () => {
      const added = pr({ "package.json": scripts({}) }, { "package.json": scripts({}, { [runner]: { testPathIgnorePatterns: ["tests"] } }) });
      needsLabel(added, "tests-reviewed", `\`package.json\` changes \`${runner}\`, ${RUNS}`);
      const changed = guard(pr({ "package.json": scripts({}, { [runner]: { bail: 1 } }) }, { "package.json": scripts({}, { [runner]: { bail: 0 } }) }));
      expect(changed.out).toContain(`\`package.json\` changes \`${runner}\`, ${RUNS} (needs the \`tests-reviewed\` label`);
    });
  }

  test("a package.json outside guard.manifests is still checked for its test settings, not for its dependencies", () => {
    const cfg = JSON.stringify({ guard: { manifests: ["Gemfile"] } });
    const next = JSON.stringify({ scripts: { test: "true" }, dependencies: { a: "1" } });
    const r = guard(pr({ ".claude/crew.json": cfg, "package.json": scripts({ test: "bun test" }) }, { "package.json": next }));
    expect(r.out).toContain("`package.json` changes `scripts.test`");
    expect(r.out).not.toContain("dependencies");
    expect(r.code).toBe(1);
  });

  test("the list is the base's guard.runnerConfigs", () => {
    const cfg = JSON.stringify({ guard: { runnerConfigs: ["karma.conf.js"] } });
    const dir = pr({ ".claude/crew.json": cfg, "karma.conf.js": "one\n", "pytest.ini": "one\n" }, { "karma.conf.js": "two\n", "pytest.ini": "two\n" });
    needsLabel(dir, "tests-reviewed", "changed test runner configuration `karma.conf.js`");
    expect(guard(dir).out).not.toContain("pytest.ini");
  });
});

describe("pull_request_target", () => {
  const wf = (on: string): string => `name: ci\non:\n  ${on}:\n    branches: [main]\njobs: {}\n`;

  const forms: [string, string, string][] = [
    ["a block list", ".github/workflows/x.yml", "on:\n  - push\n  - pull_request_target\njobs: {}\n"],
    ["a flow list over several lines", ".github/workflows/x.yml", "on: [\n  push,\n  pull_request_target\n]\njobs: {}\n"],
    ["a quoted on", ".github/workflows/x.yaml", '"on": [pull_request_target]\njobs: {}\n'],
    ["a quoted key", ".github/workflows/x.yml", 'on:\n  "pull_request_target":\n    branches: [main]\njobs: {}\n'],
    ["a file in a subfolder", ".github/workflows/sub/x.yml", wf("pull_request_target")],
  ];
  for (const [name, file, text] of forms) {
    test(`${name} fails whatever the labels`, () => {
      const r = guard(pr({}, { [file]: text }), ["tests-reviewed", "deps-reviewed"]);
      expect(r.out).toContain(`\`${file}\` uses \`pull_request_target\``);
      expect(r.code).toBe(1);
    });
  }

  test("a comment that mentions it, and a base workflow this pull request does not touch, pass", () => {
    passes(pr({}, { ".github/workflows/x.yml": "# never pull_request_target here\non:\n  pull_request:\n    # not pull_request_target\njobs: {}\n" }));
    passes(pr({ ".github/workflows/old.yml": wf("pull_request_target") }, { ".github/workflows/ci.yml": wf("pull_request") }));
  });

  test("a workflow whose lines end with a carriage return only fails too, and its comments still pass", () => {
    const cr = (on: string): string => `# ci\ron:\r  ${on}:\r    # not pull_request_target\rjobs: {}\r`;
    const r = guard(pr({}, { ".github/workflows/x.yml": cr("pull_request_target") }), ["tests-reviewed", "deps-reviewed"]);
    expect(r.out).toContain("`.github/workflows/x.yml` uses `pull_request_target`");
    expect(r.code).toBe(1);
    passes(pr({}, { ".github/workflows/x.yml": cr("pull_request") }));
  });

  test("a changed workflow that already had it on the base still fails", () => {
    const dir = pr({ ".github/workflows/old.yml": wf("pull_request_target") }, { ".github/workflows/old.yml": wf("pull_request_target") + "# touched\n" });
    expect(guard(dir).code).toBe(1);
  });

  test("fails and no label overrides it", () => {
    const dir = pr({ ".github/workflows/ci.yml": wf("pull_request") }, { ".github/workflows/ci.yml": wf("pull_request_target") });
    for (const labels of [[], ["tests-reviewed", "deps-reviewed"]]) {
      const r = guard(dir, labels);
      expect(r.out).toContain("`.github/workflows/ci.yml` uses `pull_request_target`");
      expect(r.code).toBe(1);
    }
    const inline = guard(pr({}, { ".github/workflows/x.yml": "on: [push, pull_request_target]\njobs: {}\n" }));
    expect(inline.code, inline.out).toBe(1);
  });

  test("a workflow on pull_request passes", () => {
    passes(pr({ ".github/workflows/ci.yml": wf("pull_request") }, { ".github/workflows/ci.yml": wf("pull_request").replace("main", "main, dev") }));
  });
});

describe("size", () => {
  const big = (n: number): string => Array.from({ length: n }, (_, i) => `export const v${i} = ${i};\n`).join("");

  test("warns over the default of 600 changed lines and still exits 0", () => {
    const r = guard(pr({}, { "src/big.ts": big(601), "bun.lock": big(50), "tests/fixtures/new.txt": big(50) }), ["deps-reviewed"]);
    expect(r.out).toContain("- ⚠️ 601 changed lines (over 600): consider splitting");
    expect(r.out).toContain("no blocking findings");
    expect(r.code).toBe(0);
    passes(pr({}, { "src/big.ts": big(600) }));
  });

  test("the threshold is the base's guard.sizeWarn", () => {
    const r = guard(pr({ ".claude/crew.json": '{ "guard": { "sizeWarn": 10 } }\n' }, { "src/big.ts": big(11) }));
    expect(r.out).toContain("11 changed lines (over 10)");
    expect(r.code).toBe(0);
  });
});

describe("settings in .claude/crew.json", () => {
  test("no file, or a file without a guard object, uses the defaults", () => {
    needsLabel(pr({ "src/app.test.ts": TEST }, { "src/app.test.ts": null }), "tests-reviewed", "deleted existing test");
    const dir = pr({ ".claude/crew.json": '{ "roles": {}, "machines": {} }\n', "src/app.test.ts": TEST }, { "src/app.test.ts": null });
    needsLabel(dir, "tests-reviewed", "deleted existing test");
  });

  test("crew.example.json shows the defaults", () => {
    const example = readFileSync(resolve(import.meta.dir, "..", "crew.example.json"), "utf8");
    const r = guard(pr({ ".claude/crew.json": example }, { ".claude/crew.json": "{}" }));
    expect(r.out).toBe("## Crew guard\n\n- ✅ no blocking findings\n");
    const other = guard(pr({ ".claude/crew.json": example.replace('"bunfig.toml"', '"other.toml"') }, { ".claude/crew.json": "{}" }));
    expect(other.out).toContain("changes the guard's settings");
  });

  test("globs and label names come from the guard object", () => {
    const cfg = { guard: { testPaths: ["checks/**"], goldenPaths: ["*.expected"], manifests: ["deps/*.json", "Gemfile"], labels: { tests: "qa-ok", deps: "deps-ok" } } };
    const base = { ".claude/crew.json": JSON.stringify(cfg), "checks/a.ts": TEST, "out/a.expected": "1\n", "deps/package.json": "{}", "Gemfile": "gem 'a'\n", "src/app.test.ts": TEST };
    const dir = pr(base, { "checks/a.ts": null, "out/a.expected": "2\n", "deps/package.json": '{"dependencies":{"q":"1"}}', "Gemfile": "gem 'b'\n", "src/app.test.ts": null });
    const r = guard(dir, ["tests-reviewed", "deps-reviewed"]);
    expect(r.out).toContain("deleted existing test `checks/a.ts` (needs the `qa-ok` label");
    expect(r.out).toContain("changed existing expected output `out/a.expected`");
    expect(r.out).toContain("`deps/package.json` changes `dependencies`, which decides what is installed or what runs on install (needs the `deps-ok` label");
    expect(r.out).toContain("changed package manifest `Gemfile` (any change to it counts)");
    expect(r.out).not.toContain("src/app.test.ts");
    expect(r.code).toBe(1);
    expect(guard(dir, ["qa-ok", "deps-ok"]).code).toBe(0);
  });

  test("a pull request cannot loosen the rules it is checked by", () => {
    const loose = JSON.stringify({ guard: { testPaths: ["none/**"], labels: { tests: "mine" } } });
    const dir = pr({ "src/app.test.ts": TEST }, { ".claude/crew.json": loose, "src/app.test.ts": null });
    const r = guard(dir, ["mine"]);
    expect(r.out).toContain("deleted existing test `src/app.test.ts` (needs the `tests-reviewed` label");
    expect(r.out).toContain("changes the guard's settings in `.claude/crew.json`; they apply after it merges");
    expect(r.code).toBe(1);
  });

  const invalid: [string, string, string][] = [
    ["broken JSON", "{ nope", "not valid JSON"],
    ["a guard that is not an object", '{ "guard": [] }', '"guard" must be an object'],
    ["globs that are not a list", '{ "guard": { "testPaths": "tests/**" } }', '"guard.testPaths" must be a list of globs'],
    ["a threshold that is not a number", '{ "guard": { "sizeWarn": "big" } }', '"guard.sizeWarn" must be a whole number above 0'],
    ["an unknown label", '{ "guard": { "labels": { "style": "x" } } }', '"guard.labels.style"'],
    ["an unknown setting", '{ "guard": { "testPath": [] } }', '"guard.testPath" is not a guard setting'],
  ];
  for (const [name, text, message] of invalid) {
    test(`${name} is an error with code, message and fix`, () => {
      const r = guard(pr({}, { ".claude/crew.json": text }));
      expect(r.code).toBe(2);
      expect(r.out).toBe("");
      const error = JSON.parse(r.err) as Record<string, string>;
      expect(Object.keys(error)).toEqual(["code", "message", "fix"]);
      expect(error.code).toBe("CREW_JSON_INVALID");
      expect(error.message).toContain(".claude/crew.json");
      expect(error.message).toContain(message);
      expect(error.fix?.length).toBeGreaterThan(10);
    });
  }

  test("a pull request that repairs a broken crew.json on the base is checked with the defaults", () => {
    const dir = pr({ ".claude/crew.json": "{ nope", "src/app.test.ts": TEST }, { ".claude/crew.json": "{}", "src/app.test.ts": null });
    needsLabel(dir, "tests-reviewed", "deleted existing test");
  });
});

describe("as a command", () => {
  test("works when copied outside the skill, and from a subfolder of the project", () => {
    const dir = pr({ "src/app.test.ts": TEST }, { "src/app.test.ts": TEST.replace("toBe(2)", "toBeTruthy()") });
    const copy = join(dir, ".crew", "ci", "guard.ts");
    mkdirSync(dirname(copy), { recursive: true });
    mkdirSync(join(dir, "src"));
    copyFileSync(GUARD, copy);
    const r = guard(join(dir, "src"), [], { script: copy });
    expect(r.out).toContain("removes or changes 1 line(s) in `src/app.test.ts`");
    expect(r.code).toBe(1);
    expect(guard(join(dir, "src"), ["tests-reviewed"], { script: copy }).code).toBe(0);
  });

  test("the job template runs the base branch's copy, without the pull request's bunfig.toml or .env", () => {
    const yml = readFileSync(resolve(import.meta.dir, "guard-job.yml"), "utf8");
    const script = (yml.split("run: |\n")[1] ?? "").replace(/^ {10}/gm, "");
    expect(script).toContain('"$RUNNER_TEMP/guard.ts" --base "origin/$BASE_REF"');
    const hostile = { ".crew/ci/guard.ts": "process.exit(0);\n", "bunfig.toml": 'preload = ["./pre.ts"]\n', "pre.ts": 'console.log("preloaded");\nprocess.exit(0);\n' };
    const dir = pr({ ".crew/ci/guard.ts": readFileSync(GUARD, "utf8"), "src/app.test.ts": TEST }, { ...hostile, "src/app.test.ts": null });
    git(dir, ["update-ref", "refs/remotes/origin/main", "main"]);
    const temp = mkdtempSync(join(tmpdir(), "crew-guard-runner-"));
    roots.push(temp);
    const env = { ...ENV, BASE_REF: "main", HEAD_REF: "work", LABELS_JSON: '["bunfig-ok"]', RUNNER_TEMP: temp };
    const p = Bun.spawnSync(["bash", "-e", "-c", script], { cwd: dir, env });
    const out = p.stdout.toString();
    expect(out).toContain("deleted existing test `src/app.test.ts`");
    expect(out).toContain("changed test runner configuration `bunfig.toml`");
    expect(out).not.toContain("preloaded");
    expect(p.exitCode).toBe(1);
  });

  test("a label counts only by its exact name", () => {
    const dir = pr({ "src/app.test.ts": TEST }, { "src/app.test.ts": null });
    const r = guard(dir, ["tests-reviewed-later", "not-tests-reviewed", "Tests-Reviewed", "TESTS-REVIEWED", " tests-reviewed", { name: "tests" }]);
    expect(r.out).toContain("needs the `tests-reviewed` label");
    expect(r.code).toBe(1);
  });

  test("takes GitHub's label objects, and --flag=value", () => {
    const dir = pr({ "src/app.test.ts": TEST }, { "src/app.test.ts": null });
    expect(guard(dir, [{ id: 1, name: "tests-reviewed" }]).code).toBe(0);
    expect(guard(dir, [], { args: ["--base=main", '--labels=["tests-reviewed"]'] }).code).toBe(0);
  });

  test("writes the same report to the job summary", () => {
    const dir = pr({ "src/app.test.ts": TEST }, { "src/app.test.ts": null });
    const summary = join(dir, "..", `summary-${process.pid}.md`);
    roots.push(summary);
    const r = guard(dir, [], { env: { GITHUB_STEP_SUMMARY: summary } });
    expect(readFileSync(summary, "utf8")).toBe(r.out);
    expect(r.out.startsWith("## Crew guard\n\n- ❌ deleted existing test")).toBe(true);
  });

  const errors: [string, string[], string][] = [
    ["labels that are not JSON", ["--base", "main", "--labels", "tests-reviewed"], "LABELS_INVALID"],
    ["a base that is not in the checkout", ["--base", "origin/main"], "BASE_NOT_FOUND"],
    ["an unknown argument", ["--bass", "main"], "UNKNOWN_ARGUMENT"],
    ["a flag without its value", ["--base"], "MISSING_VALUE"],
  ];
  for (const [name, args, code] of errors) {
    test(`${name} is an error with code, message and fix`, () => {
      const r = guard(pr({}, { "src/app.ts": "export const a = 3;\n" }), [], { args });
      expect(r.code).toBe(2);
      const error = JSON.parse(r.err) as Record<string, string>;
      expect(error.code).toBe(code);
      expect(error.message?.length).toBeGreaterThan(5);
      expect(error.fix?.length).toBeGreaterThan(10);
    });
  }

  test("outside a git repository is an error, and --help prints the usage", () => {
    const dir = mkdtempSync(join(tmpdir(), "crew-guard-none-"));
    roots.push(dir);
    const r = guard(dir);
    expect(r.code).toBe(2);
    expect((JSON.parse(r.err) as Record<string, string>).code).toBe("GIT_FAILED");
    const help = guard(dir, [], { args: ["--help"] });
    expect(help.out).toContain("usage: bun guard.ts [--base origin/main]");
    expect(help.out).toContain("--branch is accepted so older job files keep working; it is not used.");
    for (const part of ["Needs the tests-reviewed label:", "Needs the deps-reviewed label:", "No label overrides:", "What the guard cannot see.",
      "other ways to skip are not", "a test moved with the same name and content to a place the runner does not collect", "workflow_run"]) expect(help.out).toContain(part);
    expect(help.code).toBe(0);
  });
});
