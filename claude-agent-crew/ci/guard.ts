#!/usr/bin/env bun
// The crew's pull-request guard. One file, Bun and Node built-ins only: a project keeps it at .crew/ci/guard.ts
// and CI runs the base branch's copy (see guard-job.yml), so a pull request can't edit the copy that checks it.
// The rules are few and coarse on purpose; HELP states all of them, and what the guard cannot see.
// Usage (CI): bun guard.ts --base origin/main --labels "$LABELS_JSON"
import { appendFileSync } from "node:fs";
import { basename } from "node:path";

const USAGE = "usage: bun guard.ts [--base origin/main] [--head HEAD] [--labels '[\"label\"]'] [--branch NAME]\n" +
  "  --branch is accepted so older job files keep working; it is not used.";
const HELP = `${USAGE}

Compares the pull request with the base branch. Exit 1 on a finding, 2 on an error, 0 otherwise.

Needs the tests-reviewed label:
  - an existing test file deleted, or moved to another file name or out of the test paths. A move that keeps
    the file name and the exact content is fine. Under a tests folder, *.md and *.txt are not test files.
  - any line removed from an existing test file, by a line diff that ignores only blank lines and the spaces
    at the end of a line. A changed line, a re-indented line, a moved line, a changed import and a changed
    comment all count. A change that only adds lines is fine.
  - a skip / only / todo / fixme / failing / xfail marker on an added line of a test file. The listed marker
    words are caught; other ways to skip are not.
  - an existing golden or expected output changed, moved, renamed or deleted. No move is exempt.
  - test runner configuration (runnerConfigs, file names in any case) added, changed or deleted; and in any
    package.json, any change to any entry of scripts, or to the jest, vitest, mocha or ava key.
Needs the deps-reviewed label:
  - any change to a lockfile, whatever else changes.
  - in a package.json, any difference in dependencies, devDependencies, peerDependencies, optionalDependencies,
    bundleDependencies, bundledDependencies, overrides, resolutions, pnpm, patchedDependencies,
    trustedDependencies, workspaces, packageManager, or the preinstall, install, postinstall or prepare
    script. A version bump of an existing dependency counts.
  - any other package manifest (manifests) added, changed or deleted.
No label overrides:
  - pull_request_target in a workflow file the pull request adds or changes.
Warns only: more than sizeWarn changed lines.

Settings: the optional guard object in .claude/crew.json, read from the base branch.

What the guard cannot see. A line rule cannot judge intent, so these stay with the reviewer:
  - added lines that stop an existing test running: an early return, a wrapping if, a block comment or a
    string opened around existing lines, a mock of the unit under test.
  - new or changed helper, fixture-loader or source files that tests import.
  - a test reached through a symlink whose target changes.
  - a test moved with the same name and content to a place the runner does not collect.
  - skip forms outside the marker list, for example it.fails, pending(...), pytest.importorskip, a
    destructured skip.
  - a workflow trigger written with a YAML escape, and workflow_run.
  - a job that does not run on the pull request's merge commit: settings are read from the merge base, so
    run the job as the template does.
  - workflow file edits, and labels added by an agent's own token: both need protection on GitHub.`;
const CONFIG = ".claude/crew.json";

class GuardError extends Error {
  constructor(readonly code: string, message: string, readonly fix: string) {
    super(message);
  }
}

interface Settings {
  testPaths: string[];
  goldenPaths: string[];
  manifests: string[];
  runnerConfigs: string[];
  sizeWarn: number;
  labels: { tests: string; deps: string };
}

const DEFAULTS: Settings = {
  testPaths: ["**/__tests__/**", "(?i)**/tests/**", "(?i)**/test/**", "**/e2e/**", "spec/**",
    "*.{test,spec,cy}.{js,jsx,ts,tsx,mjs,cjs,mts,cts,py,vue}", "*_test.py", "test_*.py", "conftest.py", "*_test.go", "*_test.rs",
    "*_spec.rb", "*Test.java"],
  goldenPaths: ["**/__snapshots__/**", "*.snap", "**/fixtures/**", "**/fixture/**", "**/golden*/**", "**/expected/**", "**/testdata/**"],
  manifests: ["package.json", "pnpm-workspace.yaml", "requirements*.txt", "pyproject.toml", "setup.py", "setup.cfg", "go.mod", "go.work",
    "Cargo.toml", "**/.cargo/config.toml", "Gemfile", "deno.json", "pom.xml", "build.gradle*", ".npmrc", "Pipfile", "composer.json",
    "deno.jsonc", ".yarnrc.yml"],
  runnerConfigs: ["vitest.config.*", "vite.config.*", "jest.config.*", "playwright.config.*", "cypress.config.*", "karma.conf.*",
    ".mocharc*", "pytest.ini", "setup.cfg", "tox.ini", "bunfig.toml", "vitest.workspace.*"],
  sizeWarn: 600,
  labels: { tests: "tests-reviewed", deps: "deps-reviewed" },
};
const LOCKFILE = new RegExp("^(package-lock\\.json|npm-shrinkwrap\\.json|pnpm-lock\\.yaml|yarn\\.lock|bun\\.lockb?|Cargo\\.lock|go\\.sum|" +
  "poetry\\.lock|uv\\.lock|Gemfile\\.lock|Pipfile\\.lock|deno\\.lock|composer\\.lock|gradle\\.lockfile)$");
const NOT_CODE = /\.(md|txt)$/i; // under a tests folder, these are not test files
// The parts of a package.json where any difference needs a review: top-level keys, and scripts as `scripts.<name>`.
const PKG_DEPS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies", "overrides", "resolutions", "pnpm",
  "patchedDependencies", "trustedDependencies", "workspaces", "scripts.preinstall", "scripts.install", "scripts.postinstall", "scripts.prepare",
  "packageManager", "bundleDependencies", "bundledDependencies"];
const PKG_TESTS = /^(jest|vitest|mocha|ava|scripts\..*)$/s; // every script: the test script may call any of them

type Dict = Record<string, unknown>;
const isDict = (v: unknown): v is Dict => typeof v === "object" && v !== null && !Array.isArray(v);
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string" && x !== "");

/** The `guard` object of a crew.json text over the defaults; throws a GuardError when it is not valid. */
function settings(text: string | null): Settings {
  if (text === null) return DEFAULTS;
  const bad = (message: string, fix: string): never => {
    throw new GuardError("CREW_JSON_INVALID", `${CONFIG}: ${message}`, fix);
  };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    bad(`not valid JSON (${e instanceof Error ? e.message : String(e)})`, `Fix the syntax of ${CONFIG}, or copy crew.example.json again.`);
  }
  if (!isDict(json)) return bad("must be a JSON object", `Start ${CONFIG} from crew.example.json.`);
  const g = json.guard ?? {};
  if (!isDict(g)) return bad('"guard" must be an object', 'Write "guard": { ... } as in crew.example.json, or remove it.');
  const out: Settings = { ...DEFAULTS, labels: { ...DEFAULTS.labels } };
  for (const [key, value] of Object.entries(g)) {
    if (key === "testPaths" || key === "goldenPaths" || key === "manifests" || key === "runnerConfigs") {
      if (!isStrings(value)) bad(`"guard.${key}" must be a list of globs`, `Write "${key}": ["**/tests/**"] or remove it.`);
      else out[key] = value;
    } else if (key === "sizeWarn") {
      if (typeof value !== "number" || !Number.isInteger(value) || value < 1) bad('"guard.sizeWarn" must be a whole number above 0', 'Write "sizeWarn": 600 or remove it.');
      else out.sizeWarn = value;
    } else if (key === "labels") {
      const fix = 'Write "labels": { "tests": "tests-reviewed", "deps": "deps-reviewed" } or remove it.';
      if (!isDict(value)) return bad('"guard.labels" must be an object', fix);
      for (const [name, label] of Object.entries(value)) {
        if ((name !== "tests" && name !== "deps") || typeof label !== "string" || label === "") bad(`"guard.labels.${name}" is not a label the guard uses, or is not a name`, fix);
        else out.labels[name] = label;
      }
    } else {
      bad(`"guard.${key}" is not a guard setting`, "Use testPaths, goldenPaths, manifests, runnerConfigs, sizeWarn or labels.");
    }
  }
  return out;
}

/** A glob as a regular expression: `**` crosses folders, `*` and `?` stay in one, `{a,b}` is either.
 * A glob without `/` matches the file name in any folder. A glob that starts with `(?i)` ignores case. */
function glob(pattern: string): RegExp {
  const anyCase = pattern.startsWith("(?i)");
  const body = anyCase ? pattern.slice(4) : pattern;
  const p = body.includes("/") ? body.replace(/^\//, "") : `**/${body}`;
  let rx = "";
  let depth = 0;
  for (let i = 0; i < p.length; i++) {
    const c = p[i] as string;
    if (c === "*" && p[i + 1] === "*") {
      i++;
      if (p[i + 1] === "/") {
        i++;
        rx += "(?:.*/)?";
      } else rx += ".*";
    } else if (c === "*") rx += "[^/]*";
    else if (c === "?") rx += "[^/]";
    else if (c === "{") (depth++, (rx += "(?:"));
    else if (c === "}" && depth > 0) (depth--, (rx += ")"));
    else if (c === "," && depth > 0) rx += "|";
    else rx += c.replace(/[.+^$()|[\]\\{}]/g, "\\$&");
  }
  return new RegExp(`^${rx}$`, anyCase ? "i" : "");
}

function matcher(patterns: string[]): (path: string) => boolean {
  const rxs = patterns.map(glob);
  return (path) => rxs.some((rx) => rx.test(path));
}

// --- the two comparisons the rules use ---

// The listed marker words, in these forms: `it.skip(`, `it['skip'](`, `it . skip`, `const t = it.skip`, `@skip`.
const MARKER = new RegExp([
  String.raw`[.@]\s*(skip\w*|only|todo\w*|fixme|failing|xfail|runIf|expectedFailure)\b`,
  String.raw`\[\s*["'\x60](skip\w*|only|todo\w*|fixme|failing|if|runIf)["'\x60]\s*\]`,
  String.raw`\b(it|test|describe)\s*\.\s*if\b`,
  String.raw`(?<![.\w])(xit|xtest|xdescribe|xcontext|fit|fdescribe|fcontext)\s*([(.\[\x60]|;?$)`,
  String.raw`@\s*(disabled|ignore)\b|#\[\s*ignore`,
].join("|"), "i");

const CELLS = 16_000_000; // the largest changed region (old lines x new lines) the line diff compares

/** A line diff that ignores blank lines and the spaces at the end of a line: the old lines that are gone and the
 * lines that are new, by the longest common subsequence. A moved line is in both, and so is a re-indented one.
 * A changed region over CELLS is not compared: all of its lines count. */
function lineDiff(was: string, now: string): { gone: string[]; added: string[] } {
  const tidy = (t: string): string[] => t.split(/\r?\n/).map((ln) => ln.replace(/[ \t\f\v]+$/, "")).filter(Boolean);
  let a = tidy(was);
  let b = tidy(now);
  let same = 0;
  while (same < a.length && same < b.length && a[same] === b[same]) same++;
  let tail = 0;
  while (tail < a.length - same && tail < b.length - same && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  a = a.slice(same, a.length - tail);
  b = b.slice(same, b.length - tail);
  if (a.length * b.length > CELLS) return { gone: a, added: b };
  const w = b.length + 1;
  const table = new Uint16Array((a.length + 1) * w);
  const lcs = (i: number, j: number): number => table[i * w + j] as number; // the common lines of a[i..] and b[j..]
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) table[i * w + j] = a[i] === b[j] ? lcs(i + 1, j + 1) + 1 : Math.max(lcs(i + 1, j), lcs(i, j + 1));
  }
  const gone: string[] = [];
  const added: string[] = [];
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && a[i] === b[j]) (i++, j++);
    else if (j === b.length || (i < a.length && lcs(i + 1, j) >= lcs(i, j + 1))) gone.push(a[i++] as string);
    else added.push(b[j++] as string);
  }
  return { gone, added };
}

/** The parts of a package.json that differ: top-level keys, and scripts as `scripts.<name>`. A base that does
 * not parse is read as empty; throws when the new text does not parse. */
function packageDiff(was: string, now: string): string[] {
  const read = (t: string): Dict => {
    const json: unknown = JSON.parse(t.trim() || "{}");
    return isDict(json) ? json : {};
  };
  const next = read(now);
  let old: Dict = {};
  try {
    old = read(was);
  } catch { /* everything in the pull request's copy counts as new */ }
  const scripts = (pkg: Dict): Dict => (isDict(pkg.scripts) ? pkg.scripts : {});
  const differ = (x: Dict, y: Dict, prefix: string): string[] =>
    [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => !Bun.deepEquals(x[k], y[k])).map((k) => prefix + k);
  return [...differ(old, next, ""), ...differ(scripts(old), scripts(next), "scripts.")];
}

// --- the command ---

interface Args {
  base: string;
  head: string;
  branch: string;
  labels: string;
}

function parse(argv: string[]): Args | null {
  const a: Args = { base: "origin/main", head: "HEAD", branch: "", labels: "[]" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "-h" || arg === "--help") return null;
    const eq = arg.indexOf("=");
    const key = arg.slice(2, eq < 0 ? undefined : eq);
    if (!arg.startsWith("--") || !(key in a)) throw new GuardError("UNKNOWN_ARGUMENT", `Unknown argument "${arg}".`, USAGE);
    const value = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
    if (value === undefined) throw new GuardError("MISSING_VALUE", `"--${key}" needs a value.`, USAGE);
    a[key as keyof Args] = value;
  }
  return a;
}

/** Label names from `--labels`: a JSON list of names, or of GitHub's label objects. */
function labelNames(json: string): Set<string> {
  const fix = "Pass the labels as JSON, for example --labels '[\"tests-reviewed\"]' (in GitHub Actions: toJson(github.event.pull_request.labels.*.name)).";
  let list: unknown;
  try {
    list = JSON.parse(json.trim() || "[]");
  } catch {
    throw new GuardError("LABELS_INVALID", "--labels is not valid JSON.", fix);
  }
  if (!Array.isArray(list)) throw new GuardError("LABELS_INVALID", "--labels must be a JSON list.", fix);
  return new Set(list.map((l: unknown) => (isDict(l) ? String(l.name) : String(l))));
}

interface Change {
  status: string;
  path: string;
  was: string; // blob ids on the base and in the pull request
  now: string;
}

function main(argv: string[]): number {
  const a = parse(argv);
  if (a === null) {
    process.stdout.write(HELP + "\n");
    return 0;
  }
  const labels = labelNames(a.labels);
  let cwd = process.cwd();
  const run = (args: string[], stdin?: string): { ok: boolean; out: Buffer; err: string } => {
    const p = Bun.spawnSync(["git", ...args], { cwd, stdin: stdin === undefined ? "ignore" : Buffer.from(stdin) });
    return { ok: p.exitCode === 0, out: p.stdout, err: p.stderr.toString().trim() };
  };
  const git = (args: string[], stdin?: string): Buffer => {
    const p = run(args, stdin);
    if (!p.ok) throw new GuardError("GIT_FAILED", `git ${args.join(" ")} failed: ${p.err}`, "Run the guard inside the checked-out repository.");
    return p.out;
  };
  const show = (rev: string, path: string): string | null => {
    const p = run(["show", `${rev}:${path}`]);
    return p.ok ? p.out.toString() : null;
  };
  cwd = git(["rev-parse", "--show-toplevel"]).toString().trim();
  const mb = run(["merge-base", a.base, a.head]);
  if (!mb.ok) {
    throw new GuardError("BASE_NOT_FOUND", `No common commit between "${a.base}" and "${a.head}": ${mb.err || "none found"}`,
      "Check out with full history (actions/checkout with fetch-depth: 0) and pass the base as --base origin/<branch>.");
  }
  const base = mb.out.toString().trim();

  // The pull request's own crew.json must be valid, but the rules it is checked by are the base's.
  const headText = show(a.head, CONFIG);
  const baseText = show(base, CONFIG);
  const headCfg = settings(headText);
  let cfg = headCfg;
  if (baseText !== headText) {
    try {
      cfg = settings(baseText);
    } catch {
      cfg = DEFAULTS; // the base is broken and this pull request repairs it
    }
  }
  const isTest = matcher(cfg.testPaths);
  const isGolden = matcher(cfg.goldenPaths);
  const isManifest = matcher(cfg.manifests);
  const isRunner = matcher(cfg.runnerConfigs.map((p) => (p.startsWith("(?i)") ? p : `(?i)${p}`))); // in any case
  const kind = (path: string): string => (isGolden(path) ? "golden" : isTest(path) && !NOT_CODE.test(path) ? "test" : "");
  const isPackage = (path: string): boolean => basename(path) === "package.json";
  const isWorkflow = (path: string): boolean => /^\.github\/workflows\/.+\.ya?ml$/.test(path);

  const fails: string[] = [];
  const needsTests: string[] = [];
  const needsDeps: string[] = [];
  const notes: string[] = [];
  if (JSON.stringify(cfg) !== JSON.stringify(headCfg)) notes.push(`this pull request changes the guard's settings in \`${CONFIG}\`; they apply after it merges`);

  // One diff for the whole pull request. NUL-separated, so any file name is safe; without rename detection, so
  // a deleted file is always listed as deleted.
  const raw = git(["diff", "--raw", "-z", "--no-abbrev", "--no-renames", base, a.head]).toString().split("\0");
  const changed: Change[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const [, , was = "", now = "", status = ""] = (raw[i] as string).split(" ");
    changed.push({ status: status.slice(0, 1), path: raw[i + 1] as string, was, now });
  }

  // The contents the rules read, fetched in one go. Read as latin1, so every byte is its own character and two
  // different bytes that are not UTF-8 never compare equal; `shown` turns a piece back into text for the report.
  const wanted = new Set<string>();
  for (const c of changed) if (kind(c.path) === "test" || isPackage(c.path) || isWorkflow(c.path)) wanted.add(c.was).add(c.now);
  const blobs = new Map<string, string>();
  const batch = wanted.size ? git(["cat-file", "--batch"], [...wanted].join("\n") + "\n") : Buffer.alloc(0);
  for (let at = 0; at < batch.length;) {
    const nl = batch.indexOf(10, at);
    const [id = "", , size] = batch.subarray(at, nl).toString().split(" ");
    at = nl + 1;
    if (size === undefined) continue; // "<id> missing": the file is not on that side
    blobs.set(id, batch.subarray(at, at + Number(size)).toString("latin1"));
    at += Number(size) + 1;
  }
  const blob = (id: string): string => blobs.get(id) ?? "";
  const shown = (piece: string): string => Buffer.from(piece, "latin1").toString();

  // A move: a test file with the same name and the same content, deleted in one folder and added in another.
  // An expected output has no such exemption.
  const key = (path: string, id: string): string => `${kind(path)} ${id} ${basename(path)}`;
  const arrived = new Map<string, number>();
  for (const c of changed) if (c.status === "A") arrived.set(key(c.path, c.now), (arrived.get(key(c.path, c.now)) ?? 0) + 1);
  const left = new Set(changed.filter((c) => c.status === "D").map((c) => key(c.path, c.was)));

  for (const c of changed) {
    const { status, path } = c;
    const q = `\`${path}\``;
    const k = kind(path);
    if (k && status === "D") {
      const n = k === "test" ? arrived.get(key(path, c.was)) ?? 0 : 0;
      if (n > 0) arrived.set(key(path, c.was), n - 1);
      else needsTests.push(`deleted existing ${k === "test" ? "test" : "expected output"} ${q}`);
    } else if (k === "golden" && status !== "A") needsTests.push(`changed existing expected output ${q}`);
    else if (k === "test" && !(status === "A" && left.has(key(path, c.now)))) {
      const { gone, added } = lineDiff(blob(c.was), blob(c.now));
      if (gone.length) needsTests.push(`removes or changes ${gone.length} line(s) in ${q}, e.g. \`${shown((gone[0] as string).trim().slice(0, 70))}\``);
      for (const ln of added) if (MARKER.test(ln)) needsTests.push(`adds a skip/only/todo in ${q}: \`${shown(ln.trim().slice(0, 80))}\``);
    }
    if (isRunner(path)) needsTests.push(`changed test runner configuration ${q}`);
    if (LOCKFILE.test(basename(path))) needsDeps.push(`changed lockfile ${q}`);
    if (isPackage(path)) {
      try {
        for (const part of packageDiff(blob(c.was), blob(c.now)).map(shown)) {
          if (PKG_TESTS.test(part)) needsTests.push(`${q} changes \`${part}\`, which decides how the tests run`);
          if (isManifest(path) && PKG_DEPS.includes(part)) needsDeps.push(`${q} changes \`${part}\`, which decides what is installed or what runs on install`);
        }
      } catch {
        fails.push(`${q} can't be read as a package manifest; fix its syntax`);
      }
    } else if (isManifest(path)) needsDeps.push(`changed package manifest ${q} (any change to it counts)`);
    const uses = (ln: string): boolean => ln.includes("pull_request_target") && !ln.trim().startsWith("#");
    if (isWorkflow(path) && status !== "D" && blob(c.now).split(/\r\n?|\n/).some(uses)) {
      fails.push(`${q} uses \`pull_request_target\`, which runs pull request code with the repository's secrets (no label overrides this)`);
    }
  }

  let total = 0;
  for (const record of git(["diff", "--numstat", "-z", "--no-renames", base, a.head]).toString().split("\0")) {
    const [add = "-", rem = "-", path = ""] = record.split("\t");
    if (!record || add === "-" || isGolden(path) || /(lock\.(yaml|json)|\.lock|\.lockb|go\.sum)$/.test(path) || LOCKFILE.test(basename(path))) continue;
    total += Number.parseInt(add, 10) + Number.parseInt(rem, 10);
  }
  const warns = total > cfg.sizeWarn ? [`${total} changed lines (over ${cfg.sizeWarn}): consider splitting; review findings rise with size`] : [];

  const testsOk = labels.has(cfg.labels.tests);
  const depsOk = labels.has(cfg.labels.deps);
  if (!testsOk) fails.push(...needsTests.map((x) => `${x} (needs the \`${cfg.labels.tests}\` label from a reviewer)`));
  if (!depsOk) {
    fails.push(...needsDeps.map((x) => `${x} (needs the \`${cfg.labels.deps}\` label after checking each package exists, ` +
      "is maintained and is the one intended)"));
  }

  const report = ["## Crew guard", ""];
  report.push(...(fails.length ? fails.map((f) => `- ❌ ${f}`) : ["- ✅ no blocking findings"]));
  report.push(...[...warns, ...notes].map((w) => `- ⚠️ ${w}`));
  report.push(...[...(testsOk ? needsTests : []), ...(depsOk ? needsDeps : [])].map((x) => `- ✅ reviewed by label: ${x}`));
  const summary = report.join("\n") + "\n";
  process.stdout.write(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  return fails.length ? 1 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  if (!(e instanceof GuardError)) throw e;
  process.stderr.write(JSON.stringify({ code: e.code, message: e.message, fix: e.fix }) + "\n");
  process.exitCode = 2;
}
