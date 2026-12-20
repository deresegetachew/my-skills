// The crew's pull-request guard, tested as CI runs it: a small git repository with a base commit and a branch,
// the guard run as a command, and its exit code and output checked.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

function git(dir: string, ...args: string[]): void {
  const p = Bun.spawnSync(["git", ...args], { cwd: dir, env: ENV });
  if (p.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
}

/** Writes (or, for null, deletes) the files and commits them. */
function commit(dir: string, files: Files, message: string): void {
  for (const [path, text] of Object.entries(files)) {
    const full = join(dir, path);
    if (text === null) rmSync(full);
    else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
    }
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", message);
}

const TEST = 'import { expect, test } from "bun:test";\ntest("adds", () => {\n  expect(1 + 1).toBe(2);\n});\n';

/** A repository whose `main` holds `base` (plus a source file) and whose checked-out branch `work` adds `change`. */
function pr(base: Files, change: Files): string {
  const dir = mkdtempSync(join(tmpdir(), "crew-guard-"));
  roots.push(dir);
  git(dir, "init", "-q", "-b", "main");
  commit(dir, { "src/app.ts": "export const a = 1;\n", ...base }, "base");
  git(dir, "checkout", "-q", "-b", "work");
  commit(dir, change, "change");
  return dir;
}

interface Result {
  code: number;
  out: string;
  err: string;
}

function guard(dir: string, labels: unknown = [], opts: { script?: string; env?: Record<string, string>; args?: string[] } = {}): Result {
  const args = opts.args ?? ["--base", "main", "--branch", "work", "--labels", JSON.stringify(labels)];
  const p = Bun.spawnSync(["bun", opts.script ?? GUARD, ...args], { cwd: dir, env: { ...ENV, ...opts.env } });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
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
    needsLabel(dir, "tests-reviewed", "removes or rewrites 1 assertion/test line(s) in `src/app.test.ts`, e.g. `expect(1 + 1).toBe(2);`");
  });

  test("a removed test case needs tests-reviewed", () => {
    const two = TEST + 'test("subtracts", () => {\n  expect(2 - 1).toBe(1);\n});\n';
    needsLabel(pr({ "tests/app.test.ts": two }, { "tests/app.test.ts": TEST }), "tests-reviewed", "removes or rewrites 2 assertion/test line(s)");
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
});

describe("skip, only and todo", () => {
  const cases: [string, string][] = [
    ["test.skip", 'test.skip("adds", () => {'],
    ["it.only", 'it.only("adds", () => {'],
    ["describe.skip", 'describe.skip("math", () => {'],
    ["xit", 'xit("adds", () => {'],
    ["xdescribe", 'xdescribe("math", () => {'],
    ["test.todo", 'test.todo("subtracts");'],
  ];
  for (const [name, line] of cases) {
    test(`a new ${name} needs tests-reviewed`, () => {
      const dir = pr({ "src/app.test.ts": TEST }, { "src/app.test.ts": `${TEST}${line}\n` });
      needsLabel(dir, "tests-reviewed", `adds a skip/only/todo in \`src/app.test.ts\`: \`${line}\``);
    });
  }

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

  test("a new one passes", () => {
    passes(pr({ "tests/fixtures/in.json": "{}\n" }, { "tests/fixtures/more.json": "{}\n", "src/__snapshots__/new.snap": "x\n" }));
  });
});

describe("new dependencies", () => {
  const pkg = (deps: object, dev: object = {}): string => JSON.stringify({ name: "x", dependencies: deps, devDependencies: dev }, null, 2) + "\n";

  test("package.json: a new one needs deps-reviewed", () => {
    const dir = pr({ "package.json": pkg({ a: "1.0.0" }) }, { "package.json": pkg({ a: "1.0.0", zed: "2.0.0" }, { left: "1.0.0" }) });
    needsLabel(dir, "deps-reviewed", "new dependency: `package.json` dependencies: `zed`");
    expect(guard(dir).out).toContain("`package.json` devDependencies: `left`");
  });

  test("package.json: a version change, a removal or another field passes", () => {
    const next = JSON.stringify({ name: "y", dependencies: { a: "2.0.0" }, devDependencies: {} }) + "\n";
    passes(pr({ "package.json": pkg({ a: "1.0.0", b: "1.0.0" }) }, { "package.json": next }));
  });

  test("a new manifest in a subfolder counts all its dependencies", () => {
    const dir = pr({}, { "apps/web/package.json": pkg({ react: "19.0.0" }) });
    needsLabel(dir, "deps-reviewed", "`apps/web/package.json` dependencies: `react`");
  });

  // file, on the base, with new dependencies, the finding, then the same dependencies at other versions
  const others: [string, string, string, string, string][] = [
    ["requirements-dev.txt", "requests==2.0  # http\n", "requests==2.1\nFlask>=3\n", "`requirements-dev.txt` requirements: `flask`",
      "# pinned\nrequests==2.2\nflask>=4\n"],
    ["go.mod", "module m\n\ngo 1.22\n\nrequire (\n\tgithub.com/a/b v1.0.0\n)\n", "module m\n\ngo 1.22\n\nrequire (\n\tgithub.com/a/b v1.1.0\n\tgithub.com/c/d v0.1.0 // indirect\n)\n",
      "`go.mod` require: `github.com/c/d`", "module m\n\ngo 1.23\n\nrequire github.com/a/b v1.2.0\n\nrequire github.com/c/d v0.2.0\n"],
    ["Cargo.toml", '[package]\nname = "x"\n\n[dependencies]\nserde = "1"\n', '[package]\nname = "x"\n\n[dependencies]\nserde = "2"\ntokio = { version = "1" }\n\n[dev-dependencies]\nrstest = "0.1"\n',
      "`Cargo.toml` dependencies: `tokio`", '[package]\nname = "y"\n\n[dependencies]\nserde = "3"\n\n[dependencies.tokio]\nversion = "2"\n\n[dev-dependencies]\nrstest = "0.2"\n'],
    ["pyproject.toml", '[project]\nname = "x"\ndependencies = ["requests>=2"]\n', '[project]\nname = "x"\ndependencies = ["requests>=3", "httpx"]\n\n[project.optional-dependencies]\ndev = ["pytest>=8"]\n',
      "`pyproject.toml` project.dependencies: `httpx`", '[project]\nname = "y"\ndependencies = ["Requests>=4", "httpx[http2]>=1"]\n\n[project.optional-dependencies]\ndev = ["pytest>=9"]\n'],
  ];
  for (const [file, before, after, finding, bumped] of others) {
    test(`${file}: a new one needs deps-reviewed, a version change passes`, () => {
      needsLabel(pr({ [file]: before }, { [file]: after }), "deps-reviewed", finding);
      passes(pr({ [file]: after }, { [file]: bumped }));
    });
  }

  test("a manifest that does not parse fails whatever the labels", () => {
    const r = guard(pr({ "package.json": pkg({}) }, { "package.json": "{ not json" }), ["deps-reviewed", "tests-reviewed"]);
    expect(r.out).toContain("`package.json` can't be read as a package manifest");
    expect(r.code).toBe(1);
  });
});

describe("pull_request_target", () => {
  const wf = (on: string): string => `name: ci\non:\n  ${on}:\n    branches: [main]\njobs: {}\n`;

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
    const r = guard(pr({}, { "src/big.ts": big(601), "bun.lock": big(50), "tests/fixtures/new.txt": big(50) }));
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

  test("globs and label names come from the guard object", () => {
    const cfg = { guard: { testPaths: ["checks/**"], goldenPaths: ["*.expected"], manifests: ["deps/*.json", "Gemfile"], labels: { tests: "qa-ok", deps: "deps-ok" } } };
    const base = { ".claude/crew.json": JSON.stringify(cfg), "checks/a.ts": TEST, "out/a.expected": "1\n", "deps/package.json": "{}", "Gemfile": "gem 'a'\n", "src/app.test.ts": TEST };
    const dir = pr(base, { "checks/a.ts": null, "out/a.expected": "2\n", "deps/package.json": '{"dependencies":{"q":"1"}}', "Gemfile": "gem 'b'\n", "src/app.test.ts": null });
    const r = guard(dir, ["tests-reviewed", "deps-reviewed"]);
    expect(r.out).toContain("deleted existing test `checks/a.ts` (needs the `qa-ok` label");
    expect(r.out).toContain("changed existing expected output `out/a.expected`");
    expect(r.out).toContain("`deps/package.json` dependencies: `q` (needs the `deps-ok` label");
    expect(r.out).toContain("`Gemfile` changed (the guard can't read this format, so any change counts)");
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
    copyFileSync(GUARD, copy);
    const r = guard(join(dir, "src"), [], { script: copy });
    expect(r.out).toContain("removes or rewrites 1 assertion/test line(s) in `src/app.test.ts`");
    expect(r.code).toBe(1);
    expect(guard(join(dir, "src"), ["tests-reviewed"], { script: copy }).code).toBe(0);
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
    expect(help.code).toBe(0);
  });
});
