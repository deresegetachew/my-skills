#!/usr/bin/env bun
// The crew's pull-request guard. Runs in CI, where the agent that wrote the change can't edit around it.
// One file, Bun and Node built-ins only: copy it anywhere (a project keeps it at .crew/ci/guard.ts).
//
// It compares the pull request with the base branch and fails (exit 1) on:
//   - existing tests weakened: a test file deleted, or a line with an assertion or a   } need the
//     test case removed or rewritten (adding tests and assertions is fine)             } `tests-reviewed`
//   - a new .skip / .only / xit / xdescribe / test.todo in a test file                 } label
//   - golden or expected outputs that existed on the base changed or deleted           }
//   - a new dependency in a package manifest                    (needs the `deps-reviewed` label)
//   - a workflow using `pull_request_target`                    (no label overrides this)
// and warns (no failure) when the pull request is larger than `sizeWarn` changed lines.
//
// Settings: the optional `guard` object in .claude/crew.json, read from the base branch, so a pull request
// can't loosen the rules it is checked by. A reviewer adds the labels after reading the change.
// Usage (CI): bun guard.ts --base origin/main --branch "$HEAD_REF" --labels "$LABELS_JSON"
import { appendFileSync } from "node:fs";
import { basename } from "node:path";

const USAGE = "usage: bun guard.ts [--base origin/main] [--head HEAD] [--branch NAME] [--labels '[\"label\"]']";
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
  sizeWarn: number;
  labels: { tests: string; deps: string };
}

const DEFAULTS: Settings = {
  testPaths: ["**/__tests__/**", "**/tests/**", "**/test/**", "**/e2e/**", "*.{test,spec}.{js,jsx,ts,tsx,mjs,cjs,mts,cts}",
    "*_test.py", "test_*.py", "*_test.go"],
  goldenPaths: ["**/__snapshots__/**", "**/fixtures/**", "**/fixture/**", "**/golden*/**"],
  manifests: ["package.json", "pyproject.toml", "requirements*.txt", "go.mod", "Cargo.toml"],
  sizeWarn: 600,
  labels: { tests: "tests-reviewed", deps: "deps-reviewed" },
};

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
    if (key === "testPaths" || key === "goldenPaths" || key === "manifests") {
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
      bad(`"guard.${key}" is not a guard setting`, "Use testPaths, goldenPaths, manifests, sizeWarn or labels.");
    }
  }
  return out;
}

/** A glob as a regular expression: `**` crosses folders, `*` and `?` stay in one, `{a,b}` is either.
 * A glob without `/` matches the file name in any folder. */
function glob(pattern: string): RegExp {
  const p = pattern.includes("/") ? pattern.replace(/^\//, "") : `**/${pattern}`;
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
  return new RegExp(`^${rx}$`);
}

function matcher(patterns: string[]): (path: string) => boolean {
  const rxs = patterns.map(glob);
  return (path) => rxs.some((rx) => rx.test(path));
}

function lines(text: string): string[] {
  const out = text.split(/\r?\n/);
  if (out[out.length - 1] === "") out.pop();
  return out;
}

const pyName = (spec: string): string => (/^[A-Za-z0-9._-]+/.exec(spec.trim())?.[0] ?? spec.trim()).toLowerCase().replace(/[._]+/g, "-");

/** Dependencies in a TOML manifest (Cargo.toml, pyproject.toml), as [section, name]. */
function tomlDeps(table: Dict, trail: string[], out: [string, string][]): void {
  for (const [key, value] of Object.entries(table)) {
    const here = [...trail, key];
    const isDeps = /(^|-)dependencies$/.test(key) || key === "dependency-groups" || (key === "requires" && trail.at(-1) === "build-system");
    if (!isDeps) {
      if (isDict(value)) tomlDeps(value, here, out);
      continue;
    }
    const section = here.join(".");
    if (Array.isArray(value)) for (const v of value) if (typeof v === "string") out.push([section, pyName(v)]);
    if (!isDict(value)) continue;
    for (const [name, inner] of Object.entries(value)) {
      // A list of strings is a named group of requirements; anything else is a dependency called `name`.
      if (isStrings(inner)) for (const v of inner) out.push([`${section}.${name}`, pyName(v)]);
      else out.push([section, name]);
    }
  }
}

/** [section, name] for each dependency a manifest declares; null when the guard does not know the format. */
function dependencies(path: string, text: string): [string, string][] | null {
  const name = basename(path);
  const out: [string, string][] = [];
  if (name === "package.json") {
    const json: unknown = JSON.parse(text || "{}");
    for (const section of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      const deps = isDict(json) ? json[section] : null;
      if (isDict(deps)) for (const dep of Object.keys(deps)) out.push([section, dep]);
    }
  } else if (name.endsWith(".toml")) {
    const toml: unknown = Bun.TOML.parse(text);
    if (isDict(toml)) tomlDeps(toml, [], out);
  } else if (name === "go.mod") {
    let block = false;
    for (const raw of lines(text)) {
      const ln = raw.replace(/\/\/.*/, "").trim();
      if (/^require\s*\($/.test(ln)) block = true;
      else if (ln === ")") block = false;
      else {
        const m = block ? /^(\S+)\s+\S+/.exec(ln) : /^require\s+(\S+)\s+\S+/.exec(ln);
        if (m) out.push(["require", m[1] as string]);
      }
    }
  } else if (name.endsWith(".txt")) {
    for (const raw of lines(text)) {
      const ln = raw.replace(/(^|\s)#.*/, "").replace(/\\$/, "").trim();
      if (ln && !ln.startsWith("--hash")) out.push(["requirements", ln.startsWith("-") ? ln : pyName(ln)]);
    }
  } else return null;
  return out;
}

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
function labelNames(text: string): Set<string> {
  const fix = "Pass the labels as JSON, for example --labels '[\"tests-reviewed\"]' (in GitHub Actions: toJson(github.event.pull_request.labels.*.name)).";
  let json: unknown;
  try {
    json = JSON.parse(text.trim() || "[]");
  } catch {
    throw new GuardError("LABELS_INVALID", "--labels is not valid JSON.", fix);
  }
  if (!Array.isArray(json)) throw new GuardError("LABELS_INVALID", "--labels must be a JSON list.", fix);
  return new Set(json.map((l: unknown) => (isDict(l) ? String(l.name) : String(l))));
}

function main(argv: string[]): number {
  const a = parse(argv);
  if (a === null) {
    process.stdout.write(USAGE + "\n");
    return 0;
  }
  const labels = labelNames(a.labels);
  let cwd = process.cwd();
  const run = (args: string[]): { ok: boolean; out: string; err: string } => {
    const p = Bun.spawnSync(["git", "-c", "core.quotePath=false", ...args], { cwd });
    return { ok: p.exitCode === 0, out: p.stdout.toString(), err: p.stderr.toString().trim() };
  };
  const git = (args: string[]): string => {
    const p = run(args);
    if (!p.ok) throw new GuardError("GIT_FAILED", `git ${args.join(" ")} failed: ${p.err}`, "Run the guard inside the checked-out repository.");
    return p.out;
  };
  const show = (rev: string, path: string): string | null => {
    const p = run(["show", `${rev}:${path}`]);
    return p.ok ? p.out : null;
  };
  cwd = git(["rev-parse", "--show-toplevel"]).trim();
  const mb = run(["merge-base", a.base, a.head]);
  if (!mb.ok) {
    throw new GuardError("BASE_NOT_FOUND", `No common commit between "${a.base}" and "${a.head}": ${mb.err || "none found"}`,
      "Check out with full history (actions/checkout with fetch-depth: 0) and pass the base as --base origin/<branch>.");
  }
  const base = mb.out.trim();
  const range = `${base}...${a.head}`;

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

  const fails: string[] = [];
  const needsTests: string[] = [];
  const needsDeps: string[] = [];
  const notes: string[] = [];
  if (JSON.stringify(cfg) !== JSON.stringify(headCfg)) notes.push(`this pull request changes the guard's settings in \`${CONFIG}\`; they apply after it merges`);

  // A line that asserts or defines a test case. Removing or rewriting one is weakening; adding is fine.
  const weak = /\b(expect|assert\w*|should)\b|\b(it|test|describe)\s*\(|\bto(Be|Equal|Match|Throw|Contain|Have)\w*|\bdef test_|\bfunc Test|\bt\.(Error|Fatal|Fail|Run)\w*\(/;
  const marker = /\b(it|test|describe)\.(skip|only|todo)\s*\(|\bx(it|describe|test)\s*\(|\bfit\s*\(|@pytest\.mark\.skip|@unittest\.skip|\bt\.Skip\w*\(/;

  const changed: [string, string][] = lines(git(["diff", "--name-status", "--no-renames", range])).map((ln) => {
    const tab = ln.indexOf("\t");
    return [ln.slice(0, 1), ln.slice(tab + 1)];
  });
  for (const [status, path] of changed) {
    if (isGolden(path)) {
      if (status !== "A") needsTests.push(`${status === "D" ? "deleted" : "changed"} existing expected output \`${path}\``);
    } else if (isTest(path)) {
      if (status === "D") needsTests.push(`deleted existing test \`${path}\``);
      const diff = status === "D" ? [] : lines(git(["diff", "-U0", range, "--", path]));
      const gone = diff.filter((ln) => ln.startsWith("-") && !ln.startsWith("---") && weak.test(ln));
      if (gone.length) needsTests.push(`removes or rewrites ${gone.length} assertion/test line(s) in \`${path}\`, e.g. \`${(gone[0] as string).slice(1).trim().slice(0, 70)}\``);
      for (const ln of diff) {
        if (ln.startsWith("+") && !ln.startsWith("+++") && marker.test(ln)) needsTests.push(`adds a skip/only/todo in \`${path}\`: \`${ln.slice(1).trim().slice(0, 80)}\``);
      }
    }
    if (isManifest(path) && status !== "D") {
      try {
        const now = dependencies(path, show(a.head, path) ?? "");
        const was = new Set((dependencies(path, show(base, path) ?? "") ?? []).map(([s, d]) => `${s}\n${d}`));
        if (now === null) needsDeps.push(`\`${path}\` changed (the guard can't read this format, so any change counts)`);
        const added = new Map<string, string[]>();
        for (const [section, dep] of now ?? []) {
          if (!was.has(`${section}\n${dep}`)) added.set(section, [...(added.get(section) ?? []), dep]);
        }
        for (const [section, deps] of added) needsDeps.push(`\`${path}\` ${section}: ` + [...new Set(deps)].sort().map((d) => `\`${d}\``).join(", "));
      } catch {
        fails.push(`\`${path}\` can't be read as a package manifest; fix its syntax`);
      }
    }
  }

  for (const path of lines(run(["ls-tree", "-r", "--name-only", a.head, ".github/workflows"]).out)) {
    const text = show(a.head, path) ?? "";
    if (/^\s*pull_request_target\s*:/m.test(text) || /on:\s*\[?[^\]\n]*pull_request_target/.test(text)) {
      fails.push(`\`${path}\` uses \`pull_request_target\`, which runs pull request code with the repository's secrets (no label overrides this)`);
    }
  }

  let total = 0;
  for (const ln of lines(git(["diff", "--numstat", "--no-renames", range]))) {
    const [add = "-", rem = "-", path = ""] = ln.split("\t");
    if (add === "-" || isGolden(path) || /(lock\.(yaml|json)|\.lock|\.lockb|go\.sum)$/.test(path)) continue;
    total += Number.parseInt(add, 10) + Number.parseInt(rem, 10);
  }
  const warns = total > cfg.sizeWarn ? [`${total} changed lines (over ${cfg.sizeWarn}): consider splitting; review findings rise with size`] : [];

  const testsOk = labels.has(cfg.labels.tests);
  const depsOk = labels.has(cfg.labels.deps);
  if (!testsOk) fails.push(...needsTests.map((x) => `${x} (needs the \`${cfg.labels.tests}\` label from a reviewer)`));
  if (!depsOk) {
    fails.push(...needsDeps.map((x) => `new dependency: ${x} (needs the \`${cfg.labels.deps}\` label after checking each package exists, ` +
      "is maintained and is the one intended)"));
  }

  const report = ["## Crew guard", ""];
  report.push(...(fails.length ? fails.map((f) => `- ❌ ${f}`) : ["- ✅ no blocking findings"]));
  report.push(...[...warns, ...notes].map((w) => `- ⚠️ ${w}`));
  report.push(...[...(testsOk ? needsTests : []), ...(depsOk ? needsDeps : [])].map((x) => `- ✅ reviewed by label: ${x}`));
  const text = report.join("\n") + "\n";
  process.stdout.write(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  return fails.length ? 1 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  if (!(e instanceof GuardError)) throw e;
  process.stderr.write(JSON.stringify({ code: e.code, message: e.message, fix: e.fix }) + "\n");
  process.exitCode = 2;
}
