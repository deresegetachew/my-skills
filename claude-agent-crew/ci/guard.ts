#!/usr/bin/env bun
// The crew's pull-request guard. One file, Bun and Node built-ins only: a project keeps it at .crew/ci/guard.ts
// and CI runs the base branch's copy (see guard-job.yml), so a pull request can't edit the copy that checks it.
//
// It compares the pull request with the base branch and fails (exit 1) on:
//   needs the `tests-reviewed` label
//   - an existing test file deleted, or any of its lines removed or changed (compared without whitespace; blank,
//     comment and import lines don't count; adding lines is fine)
//   - in an existing test file, an added `return;`, `if (false`, unclosed `/*` or `process.exit`
//   - a new skip / only / todo / fixme / failing / xfail marker in a test file
//   - a golden or expected output that was on the base changed or deleted
//   - a test runner's configuration changed, or the `test` script of a package.json
//   needs the `deps-reviewed` label
//   - a new dependency, or an existing one that now comes from an alias, git, a URL or a path
//   - overrides, resolutions, pnpm settings, go.mod `replace`, Cargo `[patch]`, an install script
//   - a lockfile changed while no manifest did, and any change to a manifest the guard can't read
//   no label overrides
//   - `pull_request_target` in a workflow file the pull request adds or changes
// and warns (no failure) when the pull request is larger than `sizeWarn` changed lines.
//
// Settings: the optional `guard` object in .claude/crew.json, read from the base branch, so a pull request
// can't loosen the rules it is checked by. A reviewer adds the labels after reading the change.
// Usage (CI): bun guard.ts --base origin/main --labels "$LABELS_JSON"
import { appendFileSync } from "node:fs";
import { basename } from "node:path";

const USAGE = "usage: bun guard.ts [--base origin/main] [--head HEAD] [--labels '[\"label\"]'] [--branch NAME]\n" +
  "  --branch is accepted so older job files keep working; it is not used.";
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
  manifests: ["package.json", "pyproject.toml", "requirements*.txt", "go.mod", "Cargo.toml", "pnpm-workspace.yaml", "Gemfile",
    "deno.json", "setup.py", "pom.xml", "build.gradle*"],
  runnerConfigs: ["vitest.config.*", "jest.config.*", "playwright.config.*", "pytest.ini", "bunfig.toml"],
  sizeWarn: 600,
  labels: { tests: "tests-reviewed", deps: "deps-reviewed" },
};
const LOCKFILE = /^(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|go\.sum|poetry\.lock|uv\.lock)$/;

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

function lines(text: string): string[] {
  const out = text.split(/\r?\n/);
  if (out[out.length - 1] === "") out.pop();
  return out;
}

// --- test files ---

// The marker word, however it is reached: `it.skip(`, `it['skip'](`, `it . skip`, `const t = it.skip`, `@skip`.
const MARKER = new RegExp([
  String.raw`[.@]\s*(skip\w*|only|todo\w*|fixme|failing|xfail|runIf|expectedFailure)\b`,
  String.raw`\[\s*["'\x60](skip\w*|only|todo\w*|fixme|failing|if|runIf)["'\x60]\s*\]`,
  String.raw`\b(it|test|describe)\s*\.\s*if\b`,
  String.raw`(?<![.\w])(xit|xtest|xdescribe|xcontext|fit|fdescribe|fcontext)\s*([(.\[\x60]|;?$)`,
  String.raw`@\s*(disabled|ignore)\b|#\[\s*ignore`,
].join("|"), "i");

const strip = (ln: string): string => ln.replace(/\s+/g, "");

/** A line whose removal weakens nothing: blank, a comment and nothing else, or an import. */
function skippable(ln: string): boolean {
  const t = ln.trim();
  if (t === "" || t.startsWith("//") || /^#(\s|!|$)/.test(t) || /^\*(\s|\/|$)/.test(t)) return true;
  if (t.startsWith("/*")) return !t.includes("*/") || t.endsWith("*/");
  return /^import[\s{*"']/.test(t) || /^from\s+\S+\s+import\b/.test(t);
}

/** An added line that can stop the tests after it from running. */
function stops(ln: string): boolean {
  const s = strip(ln);
  return s === "return;" || s === "return" || /^if\(?false\b/i.test(s) || s.lastIndexOf("/*") > s.lastIndexOf("*/") || /\bprocess\.exit\b/.test(s);
}

/** The lines of `a`, trimmed, that `b` does not have (whitespace ignored, each line of `b` used once). */
function minus(a: string[], b: string[]): string[] {
  const have = new Map<string, number>();
  for (const ln of b) have.set(strip(ln), (have.get(strip(ln)) ?? 0) + 1);
  const out: string[] = [];
  for (const ln of a) {
    const n = have.get(strip(ln)) ?? 0;
    if (n > 0) have.set(strip(ln), n - 1);
    else if (ln.trim()) out.push(ln.trim());
  }
  return out;
}

/** What a test file's change needs a review for; `was` is null for a new file. `q` is its quoted path. */
function testFindings(q: string, was: string | null, now: string): string[] {
  const added = minus(lines(now), lines(was ?? ""));
  const out = added.filter((ln) => MARKER.test(ln)).map((ln) => `adds a skip/only/todo in ${q}: \`${ln.slice(0, 80)}\``);
  if (was === null) return out;
  const gone = minus(lines(was).filter((ln) => !skippable(ln)), lines(now));
  if (gone.length) out.push(`removes or changes ${gone.length} line(s) in ${q}, e.g. \`${(gone[0] as string).slice(0, 70)}\``);
  for (const ln of added.filter(stops)) out.push(`adds a line that can stop tests running in ${q}: \`${ln.slice(0, 80)}\``);
  return out;
}

// --- package manifests ---

interface Dep {
  section: string;
  name: string;
  spec: string;
  /** A version, a range or a tag: nothing that says where the package comes from. */
  plain: boolean;
}

interface Manifest {
  deps: Dep[];
  /** Parts where any change decides where packages come from or what runs on install: name to text. */
  guarded: Map<string, string>;
  testScript?: string;
}

const PLAIN = /^[\w.*^~<>=|\s-]*$/; // a package.json version, range or tag
const REMOTE = /[@:/]/; // a URL, a path or an alias in a Python or Cargo requirement
const SOURCE_KEYS = ["git", "path", "url", "file", "registry", "index", "source", "package"];
const text = (v: unknown): string => JSON.stringify(v ?? null);

const pyName = (spec: string): string => (/^[A-Za-z0-9._-]+/.exec(spec.trim())?.[0] ?? spec.trim()).toLowerCase().replace(/[._]+/g, "-");
const requirement = (section: string, spec: string): Dep => ({ section, name: pyName(spec), spec, plain: !REMOTE.test(spec) });

/** Dependencies in a TOML manifest (Cargo.toml, pyproject.toml). */
function tomlDeps(table: Dict, trail: string[], out: Dep[]): void {
  for (const [key, value] of Object.entries(table)) {
    const here = [...trail, key];
    const isDeps = /(^|-)dependencies$/.test(key) || key === "dependency-groups" || (key === "requires" && trail.at(-1) === "build-system");
    if (!isDeps) {
      if (isDict(value)) tomlDeps(value, here, out);
      continue;
    }
    const section = here.join(".");
    if (Array.isArray(value)) for (const v of value) if (typeof v === "string") out.push(requirement(section, v));
    if (!isDict(value)) continue;
    for (const [name, inner] of Object.entries(value)) {
      // A list of strings is a named group of requirements; anything else is a dependency called `name`.
      if (isStrings(inner)) for (const v of inner) out.push(requirement(`${section}.${name}`, v));
      else out.push({ section, name, spec: text(inner), plain: isDict(inner) ? !SOURCE_KEYS.some((k) => k in inner) : !REMOTE.test(typeof inner === "string" ? inner : text(inner)) });
    }
  }
}

/** What a manifest declares; null when the guard does not know the format. Throws when the text does not parse. */
function manifest(path: string, body: string): Manifest | null {
  const name = basename(path);
  const out: Manifest = { deps: [], guarded: new Map() };
  if (name === "package.json") {
    const json: unknown = JSON.parse(body || "{}");
    const pkg = isDict(json) ? json : {};
    for (const section of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      const deps = pkg[section];
      if (isDict(deps)) for (const [dep, spec] of Object.entries(deps)) out.deps.push({ section, name: dep, spec: String(spec), plain: typeof spec === "string" && PLAIN.test(spec) });
    }
    for (const part of ["overrides", "resolutions", "pnpm"]) out.guarded.set(part, text(pkg[part]));
    const scripts = isDict(pkg.scripts) ? pkg.scripts : {};
    for (const s of ["preinstall", "install", "postinstall", "prepare"]) if (s in scripts) out.guarded.set(`scripts.${s}`, text(scripts[s]));
    if ("test" in scripts) out.testScript = text(scripts.test);
  } else if (name.endsWith(".toml")) {
    const parsed: unknown = Bun.TOML.parse(body);
    const toml = isDict(parsed) ? parsed : {};
    tomlDeps(toml, [], out.deps);
    const uv = isDict(toml.tool) && isDict(toml.tool.uv) ? toml.tool.uv : {};
    out.guarded.set("patch", text(toml.patch)).set("replace", text(toml.replace)).set("tool.uv.sources", text(uv.sources));
  } else if (name === "go.mod") {
    let block = "";
    const replaced: string[] = [];
    for (const raw of lines(body)) {
      const ln = raw.replace(/\/\/.*/, "").trim();
      const open = /^(\w+)\s*\($/.exec(ln);
      if (open) block = open[1] as string;
      else if (ln === ")") block = "";
      else {
        const one = /^(require|replace)\s+(.+)$/.exec(ln);
        const kind = block || one?.[1];
        const rest = block ? ln : (one?.[2] ?? "");
        const m = /^(\S+)\s+(\S+)/.exec(rest);
        if (kind === "require" && m) out.deps.push({ section: "require", name: m[1] as string, spec: m[2] as string, plain: true });
        if (kind === "replace" && rest) replaced.push(strip(rest));
      }
    }
    out.guarded.set("replace", replaced.sort().join("\n"));
  } else if (name.endsWith(".txt")) {
    for (const raw of lines(body)) {
      const ln = raw.replace(/(^|\s)#.*/, "").replace(/\\$/, "").trim();
      if (!ln || ln.startsWith("--hash")) continue;
      out.deps.push(ln.startsWith("-") ? { section: "requirements", name: ln, spec: ln, plain: true } : requirement("requirements", ln));
    }
  } else return null;
  return out;
}

/** What a manifest's change needs a `deps` review for. `q` is its quoted path. */
function depFindings(q: string, was: Manifest, now: Manifest): string[] {
  const out: string[] = [];
  const old = new Map(was.deps.map((d) => [`${d.section}\n${d.name}`, d.spec]));
  const added = new Map<string, string[]>();
  for (const d of now.deps) {
    const spec = old.get(`${d.section}\n${d.name}`);
    if (spec === undefined) added.set(d.section, [...(added.get(d.section) ?? []), d.name]);
    else if (spec !== d.spec && !d.plain) out.push(`dependency source: ${q} ${d.section}: \`${d.name}\` now comes from \`${d.spec.slice(0, 80)}\``);
  }
  for (const [section, deps] of added) out.push(`new dependency: ${q} ${section}: ` + [...new Set(deps)].sort().map((d) => `\`${d}\``).join(", "));
  for (const [part, value] of now.guarded) {
    if (was.guarded.get(part) !== value) out.push(`${q} changes \`${part}\`, which decides where packages come from or what runs on install`);
  }
  return out;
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
    process.stdout.write(USAGE + "\n");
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
  const isRunner = matcher(cfg.runnerConfigs);
  const kind = (path: string): string => (isGolden(path) ? "golden" : isTest(path) ? "test" : "");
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

  // The contents the rules read, fetched in one go.
  const wanted = new Set<string>();
  for (const c of changed) if (kind(c.path) === "test" || isManifest(c.path) || isWorkflow(c.path)) wanted.add(c.was).add(c.now);
  const blobs = new Map<string, string>();
  const batch = wanted.size ? git(["cat-file", "--batch"], [...wanted].join("\n") + "\n") : Buffer.alloc(0);
  for (let at = 0; at < batch.length;) {
    const nl = batch.indexOf(10, at);
    const [id = "", , size] = batch.subarray(at, nl).toString().split(" ");
    at = nl + 1;
    if (size === undefined) continue; // "<id> missing": the file is not on that side
    blobs.set(id, batch.subarray(at, at + Number(size)).toString());
    at += Number(size) + 1;
  }
  const blob = (id: string): string => blobs.get(id) ?? "";

  // A test or expected output moved with the same content is neither a deletion nor a new file.
  const key = (path: string, id: string): string => `${kind(path)} ${id}`;
  const arrived = new Set(changed.filter((c) => c.status === "A").map((c) => key(c.path, c.now)));
  const left = new Set(changed.filter((c) => c.status === "D").map((c) => key(c.path, c.was)));

  for (const c of changed) {
    const { status, path } = c;
    const q = `\`${path}\``;
    const k = kind(path);
    const moved = (status === "D" && arrived.has(key(path, c.was))) || (status === "A" && left.has(key(path, c.now)));
    if (k === "golden" && !moved) {
      if (status !== "A") needsTests.push(`${status === "D" ? "deleted" : "changed"} existing expected output ${q}`);
    } else if (k === "test" && !moved) {
      if (status === "D") needsTests.push(`deleted existing test ${q}`);
      else needsTests.push(...testFindings(q, status === "A" ? null : blob(c.was), blob(c.now)));
    }
    if (isRunner(path)) needsTests.push(`changed test runner configuration ${q}`);
    if (isManifest(path)) {
      let was: Manifest | null;
      try {
        was = manifest(path, blob(c.was));
      } catch {
        was = manifest(path, ""); // the base is broken: everything in the pull request's copy counts as new
      }
      if (was === null) needsDeps.push(`${q} changed (the guard can't read this format, so any change counts)`);
      else if (status !== "D") {
        try {
          const now = manifest(path, blob(c.now)) ?? was;
          needsDeps.push(...depFindings(q, was, now));
          if (status !== "A" && was.testScript !== now.testScript) needsTests.push(`${q} changes the \`test\` script`);
        } catch {
          fails.push(`${q} can't be read as a package manifest; fix its syntax`);
        }
      }
    }
    const uses = (ln: string): boolean => ln.includes("pull_request_target") && !ln.trim().startsWith("#");
    if (isWorkflow(path) && status !== "D" && lines(blob(c.now)).some(uses)) {
      fails.push(`${q} uses \`pull_request_target\`, which runs pull request code with the repository's secrets (no label overrides this)`);
    }
  }
  if (!changed.some((c) => isManifest(c.path))) {
    for (const c of changed) if (LOCKFILE.test(basename(c.path))) needsDeps.push(`lockfile \`${c.path}\` changed and no manifest did`);
  }

  let total = 0;
  for (const record of git(["diff", "--numstat", "-z", "--no-renames", base, a.head]).toString().split("\0")) {
    const [add = "-", rem = "-", path = ""] = record.split("\t");
    if (!record || add === "-" || isGolden(path) || /(lock\.(yaml|json)|\.lock|\.lockb|go\.sum)$/.test(path)) continue;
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
