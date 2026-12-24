import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type FakeGh, makeFakeGh } from "./gh_fake.ts";

// The gates of `merge-when-green`, end to end: a real repository, design checks started with `crew start`
// (a fake `claude` answers), a fake `gh`.

setDefaultTimeout(60_000); // each test runs real git and several runner processes

const CREW_TS = resolve(import.meta.dir, "crew.ts");
const DESIGN = { screens: ["apps/*/src/**/*.tsx", "*.css"], designs: "design/screens" };
const SCREEN = "apps/shop/src/Cart.tsx";

const fakes: FakeGh[] = [];
afterEach(() => {
  while (fakes.length > 0) fakes.pop()?.remove();
});

interface Out {
  exitCode: number;
  stdout: string;
  stderr: string;
}

interface Project {
  gh: FakeGh;
  repo: string;
  git(args: string[]): string;
  crew(args: string[], extraEnv?: Record<string, string>): Out;
  /** Commits a change on the branch, answers `gh` with it as the pull request's head, and returns the sha. The new
   * head gets a passed code review, so these tests are about the design; `reviewed: false` leaves it out. */
  push(files?: string[], opts?: { reviewed?: boolean }): string;
  /** Runs a design-check job to its end with this answer; HEAD_SHA in it becomes the checked-out commit. */
  check(answer: string, opts?: { ref?: string; role?: string; also?: string; args?: string[] }): string;
  merge(extra?: string[]): Out;
}

function project(design: unknown = DESIGN): Project {
  const gh = makeFakeGh();
  fakes.push(gh);
  const repo = join(gh.dir, "repo");
  const env = { ...gh.env, HOME: gh.dir, CREW_REPORT: "" };
  mkdirSync(join(repo, ".claude"), { recursive: true });
  const run = (cmd: string[], extraEnv: Record<string, string> = {}): Out => {
    const p = Bun.spawnSync(cmd, { cwd: repo, env: { ...env, ...extraEnv }, stdout: "pipe", stderr: "pipe" });
    return { exitCode: p.exitCode ?? 1, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
  };
  const git = (args: string[]): string => {
    const r = run(["git", ...args]);
    if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const crew = (args: string[], extraEnv: Record<string, string> = {}): Out => run([process.execPath, CREW_TS, ...args], extraEnv);

  const role = { worker: "claude", machine: "local" };
  const config = { roles: { "design-check": role, "design-check-2": role, reviewer: role, "reviewer-2": role, "security-reviewer": role, builder: role }, ...(design === null ? {} : { design }) };
  writeFileSync(join(repo, ".claude", "crew.json"), JSON.stringify(config));
  git(["init", "-q", "-b", "main"]);
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "T"], ["commit.gpgsign", "false"]] as const) git(["config", k, v]);
  git(["add", "."]);
  git(["commit", "-qm", "start"]);
  git(["checkout", "-qb", "feat/cart"]);

  // The fake worker runs $CREW_ALSO in its worktree, then answers $CREW_REPORT.
  writeFileSync(
    join(gh.dir, "bin", "claude"),
    `#!/usr/bin/env bash
cat > /dev/null
report="\${CREW_REPORT//HEAD_SHA/$(git rev-parse HEAD)}"
eval "$CREW_ALSO"
CREW_REPORT="$report" "${process.execPath}" -e 'console.log(JSON.stringify({ type: "result", result: process.env.CREW_REPORT }))'
`,
  );
  chmodSync(join(gh.dir, "bin", "claude"), 0o755);
  writeFileSync(join(gh.dir, "brief.md"), "Compare the cart.\n");
  gh.reply("pr merge", "");
  gh.reply("api --method", "{}");

  let pushes = 0;
  return {
    gh,
    repo,
    git,
    crew,
    push(files = [SCREEN], opts = {}) {
      for (const f of files) {
        mkdirSync(join(repo, f, ".."), { recursive: true });
        writeFileSync(join(repo, f), `change ${++pushes}\n`);
      }
      git(["add", "."]);
      git(["commit", "-qm", `change ${pushes}`]);
      const sha = git(["rev-parse", "HEAD"]);
      pullRequest(gh, sha, files.map((filename) => ({ filename })));
      if (opts.reviewed !== false) {
        const id = `reviewer-${sha.slice(0, 12)}`;
        const job = { id, role: "reviewer", remotePath: null, head: sha, headProblem: null, start: "2026-12-20T09:00:00Z", status: "done", resultText: `Verdict: PASS ${sha}` };
        mkdirSync(join(repo, ".crew", "jobs"), { recursive: true });
        writeFileSync(join(repo, ".git", "info", "exclude"), ".crew/\n");
        writeFileSync(join(repo, ".crew", "jobs", `${id}.json`), JSON.stringify(job));
      }
      return sha;
    },
    check(answer, opts = {}) {
      const start = crew(
        ["start", "--role", opts.role ?? "design-check", "--brief", join(gh.dir, "brief.md"), "--branch", opts.ref ?? "feat/cart", ...(opts.args ?? [])],
        { CREW_REPORT: answer, CREW_ALSO: opts.also ?? "" },
      );
      const id = /Started job (\S+)/.exec(start.stdout)?.[1];
      if (!id) throw new Error(start.stderr);
      crew(["wait", id, "--timeout", "20s"]);
      return id;
    },
    merge: (extra = []) => crew(["merge-when-green", "12", "--require", "build", ...extra]),
  };
}

function pullRequest(gh: FakeGh, sha: string, files: Record<string, string>[], changed = files.length, labels: string[] = [], base = ""): void {
  const passed = { __typename: "CheckRun", name: "build", workflowName: "CI", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-12-20T10:00:00Z" };
  gh.reply("pr view", { number: 12, state: "OPEN", isDraft: false, headRefOid: sha, statusCheckRollup: [passed] });
  gh.reply("api repos/{owner}/{repo}/pulls/12", { changed_files: changed, head: { sha }, ...(base ? { base: { ref: "main", sha: base } } : {}), labels: labels.map((name) => ({ name })) });
  gh.reply("api repos/{owner}/{repo}/issues/12/comments?per_page=100", [[]]);
  gh.reply("api repos/{owner}/{repo}/pulls/12/files?per_page=100", [files]);
}

const merges = (p: Project): string[] => p.gh.calls().filter((c) => c.startsWith("pr merge"));
const posts = (p: Project): string[] => p.gh.calls().filter((c) => c.startsWith("api --method POST"));

function refused(p: Project, res: Out, code: string): { message: string; fix: string } {
  const err = JSON.parse(res.stderr.trim().split("\n").pop() ?? "{}") as { code: string; message: string; fix: string };
  expect({ code: err.code, exit: res.exitCode }).toEqual({ code, exit: 3 });
  expect(err.fix.length).toBeGreaterThan(0);
  expect(merges(p)).toEqual([]);
  return err;
}

const PASS = "Verdict: PASS HEAD_SHA\nEvery control measured.";

describe("merge-when-green: the design gate", () => {
  test("a screen change without a design check is refused, with the command to run next", () => {
    const p = project();
    const head = p.push();

    const err = refused(p, p.merge(), "DESIGN_CHECK_MISSING");

    expect(err.message).toContain(SCREEN);
    expect(err.message).toContain(head);
    expect(err.fix).toContain("run --role design-check --brief");
    expect(err.fix).toContain(`--branch ${head}`);
    expect(err.fix).toContain("design/screens");
  });

  test("a PASS from a design-check job on this head merges, and says which job", () => {
    const p = project();
    const head = p.push();
    const id = p.check(PASS);

    const res = p.merge();

    expect(res.exitCode).toBe(0);
    expect(res.stderr).toContain(id);
    expect(merges(p)).toEqual([`pr merge 12 --squash --match-head-commit ${head}`]);
  });

  test("a new push makes the pass stale", () => {
    const p = project();
    const old = p.push();
    p.check(PASS);
    const head = p.push();

    const err = refused(p, p.merge(), "DESIGN_CHECK_MISSING");

    expect(err.message).toContain(head);
    expect(err.message).toContain(old.slice(0, 12));
  });

  test("a FAIL is refused and names the job; a later PASS on the same head counts, a later FAIL undoes a PASS", () => {
    const p = project();
    p.push();
    const failed = p.check("Verdict: FAIL HEAD_SHA\nSend button sits outside its field.");
    expect(refused(p, p.merge(), "DESIGN_CHECK_FAILED").fix).toContain(`result ${failed}`);

    p.check(PASS);
    expect(p.merge().exitCode).toBe(0);

    p.check("Verdict: FAIL HEAD_SHA");
    const again = p.merge();
    expect(again.exitCode).toBe(3);
    expect(merges(p).length).toBe(1);
  });

  for (const [what, answer] of [
    ["has no verdict", "Status: DONE\nVerdict: PASS HEAD_SHA"],
    ["names no commit", "Verdict: PASS"],
    ["names another commit", `Verdict: PASS ${"a".repeat(40)}`],
    ["hedges the verdict", "Verdict: PASS HEAD_SHA except the send button"],
  ] as const) {
    test(`a report whose first line ${what} is not a pass`, () => {
      const p = project();
      p.push();
      p.check(answer);
      refused(p, p.merge(), "DESIGN_CHECK_NOT_COUNTED");
    });
  }

  test("a check that moved its checkout, or changed tracked files, did not judge the commit it names", () => {
    const p = project();
    p.push();
    const head = p.push();
    p.check(PASS, { also: "git checkout -q HEAD~1" });
    expect(refused(p, p.merge(), "DESIGN_CHECK_NOT_COUNTED").message).toContain("moved");
    p.check(PASS, { also: `echo fixed > ${SCREEN}` });
    expect(refused(p, p.merge(), "DESIGN_CHECK_NOT_COUNTED").message).toContain("changed");
    expect(p.git(["rev-parse", "HEAD"])).toBe(head);
  });

  test("another role's PASS does not count; a second design-check role's does", () => {
    const p = project();
    p.push();
    p.check(PASS, { role: "reviewer" });
    refused(p, p.merge(), "DESIGN_CHECK_MISSING");
    p.check(PASS, { role: "design-check-2" });
    expect(p.merge().exitCode).toBe(0);
  });

  test("a check still running on this head is waited for, not passed over for an older PASS", () => {
    const p = project();
    p.push();
    p.check(PASS);
    const start = p.crew(["start", "--role", "design-check", "--brief", join(p.gh.dir, "brief.md"), "--branch", "feat/cart"], { CREW_ALSO: "sleep 20" });
    const id = /Started job (\S+)/.exec(start.stdout)?.[1] ?? "none";
    expect(refused(p, p.merge(), "DESIGN_CHECK_RUNNING").fix).toContain(`wait ${id}`);
    p.crew(["cancel", id]);
    expect(p.merge().exitCode).toBe(0);
  });

  test("a pull request with no screen in it, or only a screen's tests, needs no check and says so", () => {
    const p = project();
    p.push(["docs/cart.md", "apps/shop/src/Cart.test.tsx", "apps/shop/src/__tests__/Cart.tsx"]);
    const res = p.merge();
    expect(res.exitCode).toBe(0);
    expect(res.stderr).toContain("no screen");
  });

  test("a screen moved out of the screen folders still counts; so does a glob without a slash in any folder", () => {
    const p = project();
    const sha = p.push(["docs/a.md"]);
    pullRequest(p.gh, sha, [{ filename: "old/Cart.txt", previous_filename: SCREEN }]);
    expect(refused(p, p.merge(), "DESIGN_CHECK_MISSING").message).toContain(SCREEN);
    pullRequest(p.gh, sha, [{ filename: "packages/ui/deep/button.css" }]);
    expect(refused(p, p.merge(), "DESIGN_CHECK_MISSING").message).toContain("button.css");
  });

  test("no design settings: a reviewed pull request merges and the output says there is no design gate", () => {
    const p = project(null);
    p.push();
    const res = p.merge();
    expect(res.exitCode).toBe(0);
    expect(res.stderr).toContain("No design gate");
    expect(p.gh.calls().some((c) => c.startsWith("api"))).toBe(false);
  });

  test("taking the settings out of the working copy does not turn the gate off while origin's default branch has them", () => {
    const p = project();
    p.git(["update-ref", "refs/remotes/origin/main", "main"]);
    p.git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    writeFileSync(join(p.repo, ".claude", "crew.json"), JSON.stringify({ roles: {} }));
    p.push();
    refused(p, p.merge(), "DESIGN_CHECK_MISSING");
  });

  for (const [what, design] of [
    ["no screens", { designs: "design" }],
    ["an empty list", { screens: [] }],
    ["a negated glob", { screens: ["!**/*.tsx"] }],
    ["a misspelt key", { screens: ["*.css"], ignored: ["*"] }],
    ["not an object", true],
  ] as const) {
    test(`settings that cannot be used (${what}) refuse instead of turning the gate off`, () => {
      const p = project(design);
      p.push();
      refused(p, p.merge(), "CONFIG_INVALID");
    });
  }

  test("fails closed when the file list cannot be read, is short, or is of another head", () => {
    const p = project();
    const head = p.push(["docs/a.md"]);
    pullRequest(p.gh, head, [{ filename: "docs/a.md" }], 2);
    refused(p, p.merge(), "DESIGN_FILES_INCOMPLETE");
    pullRequest(p.gh, "b".repeat(40), [{ filename: "docs/a.md" }]);
    p.gh.reply("api repos/{owner}/{repo}/pulls/12", { changed_files: 1, head: { sha: head } });
    refused(p, p.merge(), "HEAD_MOVED");
    pullRequest(p.gh, head, []);
    p.gh.reply("api repos/{owner}/{repo}/pulls/12/files?per_page=100", "", { exit: 1, stderr: "HTTP 502" });
    refused(p, p.merge(), "GH_FAILED");
  });

  test("fails closed when a design check's record cannot be read, even beside an older PASS", () => {
    const p = project();
    p.push();
    p.check(PASS);
    writeFileSync(join(p.repo, ".crew", "jobs", "design-check-20990101-000000-abcd.json"), "{ half");
    refused(p, p.merge(), "DESIGN_CHECK_UNREADABLE");
  });

  test("--dry-run says the gate would stop the merge", () => {
    const p = project();
    p.push();
    const res = p.merge(["--dry-run"]);
    expect(res.exitCode).toBe(3);
    expect(res.stdout).toContain("would not merge");
    expect(res.stdout).toContain("design-check");
    expect(merges(p)).toEqual([]);
  });

  test("a remote design check counts through the remote runner's own status and result", () => {
    const p = project();
    const head = p.push();
    const cfg = { roles: { "design-check": { worker: "claude", machine: "pc" } }, machines: { pc: "ssh crew@pc" }, paths: { pc: "/srv/repo" }, design: DESIGN };
    writeFileSync(join(p.repo, ".claude", "crew.json"), JSON.stringify(cfg));
    const id = "design-check-20261220-100000-abcd";
    const ssh = (result: string): void => {
      writeFileSync(
        join(p.gh.dir, "bin", "ssh"),
        `#!/usr/bin/env bash
case "\${@: -1}" in
*"'start'"*) echo "Started job ${id} (role: design-check, machine: pc)"; echo "Head: ${head}";;
*"'status'"*) printf 'Status: done\\nHead: ${head}\\n';;
*"'result'"*) ${result};;
*) cat > /dev/null;;
esac
`,
      );
      chmodSync(join(p.gh.dir, "bin", "ssh"), 0o755);
    };
    ssh(`echo "Verdict: PASS ${head}"`);
    p.crew(["start", "--role", "design-check", "--brief", join(p.gh.dir, "brief.md"), "--branch", head]);
    ssh("echo offline >&2; exit 255");
    refused(p, p.merge(), "DESIGN_CHECK_UNREADABLE");
    ssh(`echo "Verdict: PASS ${head}"`);
    expect(p.merge().exitCode).toBe(0);
  });
});

const COMMENTS = "api repos/{owner}/{repo}/issues/12/comments?per_page=100";
const QUOTE = "yes, merge it, I looked at the crop";

/** Puts what `crew waive` posted on the fake pull request, as GitHub would. */
function applyPosts(p: Project, sha: string, author: Record<string, unknown> = { author_association: "OWNER", user: { login: "sam", type: "User" } }, file = SCREEN): void {
  const log = p.gh.calls().join("\n");
  const body = /-f body=([\s\S]*?)\n(?=api |$)/.exec(`${log}\n`)?.[1];
  const label = /-f labels\[\]=(\S+)/.exec(log)?.[1];
  pullRequest(p.gh, sha, [{ filename: file }], 1, label ? [label] : []);
  if (body !== undefined) p.gh.reply(COMMENTS, [[{ body: "an earlier comment", ...author }], [{ body, ...author }]]);
}

describe("merge-when-green: the review gate", () => {
  const DOCS = ["docs/cart.md"];

  test("any pull request, with or without design settings, is refused without a code review of its head", () => {
    for (const design of [DESIGN, null]) {
      const p = project(design);
      const head = p.push(DOCS, { reviewed: false });
      const err = refused(p, p.merge(), "REVIEW_MISSING");
      expect(err.message).toContain(head);
      expect(err.fix).toContain("run --role reviewer --brief");
      expect(err.fix).toContain("roles/reviewer.md");
      expect(err.fix).toContain(`--branch ${head}`);
    }
  });

  test("a reviewer job's PASS on this head merges; a push makes it stale", () => {
    const p = project();
    p.push(DOCS, { reviewed: false });
    const id = p.check("Verdict: PASS HEAD_SHA\nFindings: none.", { role: "reviewer" });
    const res = p.merge();
    expect(res.exitCode).toBe(0);
    expect(res.stderr).toContain(id);

    p.push(DOCS, { reviewed: false });
    const again = p.merge();
    expect(again.exitCode).toBe(3);
    expect(again.stderr).toContain("a new push needs a new one");
    expect(merges(p).length).toBe(1);
  });

  test("FAIL, a verdict without the commit, and the old wording are not a pass", () => {
    const p = project();
    p.push(DOCS, { reviewed: false });
    p.check("Verdict: FAIL HEAD_SHA\n- cart.ts:3 high", { role: "reviewer" });
    refused(p, p.merge(), "REVIEW_FAILED");
    p.check("Verdict: approve, looks good", { role: "reviewer" });
    refused(p, p.merge(), "REVIEW_NOT_COUNTED");
  });

  test("a security review or a builder's PASS is not a code review; a second reviewer role's is, and it cannot write", () => {
    const p = project();
    const head = p.push(DOCS, { reviewed: false });
    p.check(PASS, { role: "security-reviewer" });
    refused(p, p.merge(), "REVIEW_MISSING");
    p.git(["checkout", "-q", "main"]);
    p.check(PASS, { role: "builder" });
    refused(p, p.merge(), "REVIEW_MISSING");
    const id = p.check(PASS, { role: "reviewer-2" });
    expect(p.crew(["status", id]).stdout).toContain(`Head: ${head}\n`);
    expect(p.git(["worktree", "list"])).toMatch(new RegExp(`${id} .*detached`));
    expect(p.merge().exitCode).toBe(0);
  });

  test("a pull request that lacks both says both at once, so the two can run side by side", () => {
    const p = project();
    p.push([SCREEN], { reviewed: false });
    const err = refused(p, p.merge(), "REVIEW_MISSING");
    expect(err.message).toContain("code review");
    expect(err.message).toContain("design check");
    expect(err.fix).toContain("--role reviewer");
    expect(err.fix).toContain("--role design-check");
  });

  test("outside a git repository there is no record to read, so nothing merges", () => {
    const p = project();
    p.push(DOCS);
    const res = p.gh.run(["merge-when-green", "12", "--require", "build", "--repo", "acme/shop"]);
    expect(refused(p, res, "REVIEW_UNREADABLE").fix).toContain("project's repo");
  });

  test("each gate has its own waiver: a review waiver does not cover the design", () => {
    const p = project();
    const head = p.push(DOCS, { reviewed: false });
    p.crew(["waive", "review", "12", "--quote", QUOTE]);
    expect(posts(p).join("\n")).toContain("labels[]=review-waived");
    applyPosts(p, head, undefined, "docs/cart.md");
    const merged = p.merge();
    expect(merged.exitCode).toBe(0);
    expect(merged.stdout).toContain("code review is WAIVED");
    expect(merged.stdout).toContain(QUOTE);

    applyPosts(p, head);
    const screen = p.merge();
    expect(screen.stderr).toContain("DESIGN_CHECK_MISSING");
    expect(merges(p).length).toBe(1);
  });
});

describe("crew waive", () => {
  test("adds the human's words with their date and the label; the merge then goes through and prints the waiver", () => {
    const p = project();
    const head = p.push();

    const res = p.crew(["waive", "design", "12", "--quote", QUOTE, "--date", "2026-12-20"]);

    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain(head);
    const [comment, label] = [posts(p)[0] ?? "", posts(p)[1] ?? ""];
    expect(comment).toContain("issues/12/comments");
    expect(p.gh.calls().join("\n")).toContain(`> ${QUOTE}`);
    expect(p.gh.calls().join("\n")).toContain("instruction of 2026-12-20");
    expect(label).toContain("issues/12/labels -f labels[]=design-waived");

    applyPosts(p, head);
    const merged = p.merge();
    expect(merged.exitCode).toBe(0);
    expect(merged.stdout).toContain("WAIVED");
    expect(merged.stdout).toContain(QUOTE);
    expect(merged.stdout).toContain("2026-12-20");
    expect(merged.stdout).toContain("sam");
  });

  test("the human's waiver also covers a FAIL", () => {
    const p = project();
    const head = p.push();
    p.check("Verdict: FAIL HEAD_SHA");
    p.crew(["waive", "design", "12", "--quote", QUOTE]);
    applyPosts(p, head);
    expect(p.merge().exitCode).toBe(0);
  });

  test("a waiver counts for one head only", () => {
    const p = project();
    p.push();
    p.crew(["waive", "design", "12", "--quote", QUOTE]);
    applyPosts(p, p.push());
    expect(refused(p, p.merge(), "DESIGN_CHECK_MISSING").message).toContain("one head only");
  });

  test("the label alone, the comment alone, or a stranger's comment is no waiver", () => {
    const p = project();
    const head = p.push();
    pullRequest(p.gh, head, [{ filename: SCREEN }], 1, ["design-waived"]);
    refused(p, p.merge(), "DESIGN_CHECK_MISSING");

    p.crew(["waive", "design", "12", "--quote", QUOTE]); // the label is there: only the comment is added
    expect(posts(p).length).toBe(1);
    applyPosts(p, head); // no label was posted, so none is on it now
    refused(p, p.merge(), "DESIGN_CHECK_MISSING");

    p.crew(["waive", "design", "12", "--quote", QUOTE]); // and the other way round: only the label is added
    expect(posts(p).filter((c) => c.includes("/comments")).length).toBe(1);
    applyPosts(p, head, { author_association: "NONE", user: { login: "stranger", type: "User" } });
    refused(p, p.merge(), "DESIGN_CHECK_MISSING");
  });

  test("the label's name comes from the settings", () => {
    const p = project();
    const file = join(p.repo, ".claude", "crew.json");
    writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, "utf8")) as object), waiveLabels: { design: "looks-ok" } }));
    const head = p.push();
    p.crew(["waive", "design", "12", "--quote", QUOTE]);
    expect(posts(p).join("\n")).toContain("labels[]=looks-ok");
    applyPosts(p, head);
    expect(p.merge().exitCode).toBe(0);
  });

  test("a crew job cannot waive: not from its session, not from its worktree", () => {
    const p = project();
    p.push();
    const out = join(p.gh.dir, "out.txt");
    p.check(PASS, { also: `"${process.execPath}" "${CREW_TS}" waive design 12 --quote "go" > "${out}" 2>&1; cd "${p.repo}"; "${process.execPath}" "${CREW_TS}" waive design 12 --quote "go" >> "${out}" 2>&1` });
    expect(readFileSync(out, "utf8").match(/WAIVE_NOT_ALLOWED/g)?.length).toBe(2);
    expect(posts(p)).toEqual([]);
  });

  test("a crew job cannot merge: not from its session, not from its worktree, and GitHub is not asked", () => {
    const p = project();
    p.push();
    const out = join(p.gh.dir, "out.txt");
    const merge = `"${process.execPath}" "${CREW_TS}" merge-when-green 12 --require build`;
    p.check(PASS, { also: `${merge} > "${out}" 2>&1; cd "${p.repo}"; ${merge} --dry-run >> "${out}" 2>&1; cd - > /dev/null; CREW_JOB= ${merge} >> "${out}" 2>&1` });
    expect(readFileSync(out, "utf8").match(/MERGE_NOT_ALLOWED/g)?.length).toBe(3);
    expect(p.gh.calls()).toEqual([]);
  });

  test("refuses without the human's words, with a day that is not real or not yet, or for an unknown gate", () => {
    const p = project();
    p.push();
    for (const [args, code] of [
      [["design", "12"], "MISSING_QUOTE"],
      [["design", "12", "--quote", "  "], "MISSING_QUOTE"],
      [["design", "12", "--quote", "go", "--date", "2026-02-31"], "INVALID_DATE"],
      [["design", "12", "--quote", "go", "--date", "2999-01-01"], "INVALID_DATE"],
      [["tests", "12", "--quote", "go"], "UNKNOWN_GATE"],
      [["design", "x", "--quote", "go"], "INVALID_PR"],
    ] as const) {
      const res = p.crew(["waive", ...args]);
      expect({ exit: res.exitCode, code: (JSON.parse(res.stderr) as { code: string }).code }).toEqual({ exit: 1, code });
    }
    expect(posts(p)).toEqual([]);
  });

  test("a waiver GitHub refuses to store says that it does not count", () => {
    const p = project();
    p.push();
    p.gh.reply("api --method", "", { exit: 1, stderr: "HTTP 403" });
    const res = p.crew(["waive", "design", "12", "--quote", QUOTE]);
    expect(res.exitCode).toBe(3);
    expect(res.stderr).toContain("WAIVE_FAILED");
    expect(res.stderr).toContain("HTTP 403");
  });
});

describe("the commit a job was given", () => {
  test("start, the record and status name it", () => {
    const p = project();
    const head = p.push();
    const id = p.check(PASS);
    const file = readdirSync(join(p.repo, ".crew", "jobs")).find((f) => f === `${id}.json`) ?? "";
    expect(existsSync(join(p.repo, ".crew", "jobs", file))).toBe(true);
    expect((JSON.parse(readFileSync(join(p.repo, ".crew", "jobs", file), "utf8")) as { head: string }).head).toBe(head);
    expect(p.crew(["status", id]).stdout).toContain(`Head: ${head}\n`);
  });
});

describe("merge-when-green: the PASS of an earlier head, when the pull request's own change is the same", () => {
  const CODE = Array.from({ length: 30 }, (_, i) => `line ${i}`);
  const text = (lines: string[]): string => `${lines.join("\n")}\n`;
  const at = (line: number, by: string): string => text(CODE.map((l, i) => (i === line ? by : l)));

  /** feat/two stands on feat/one and was reviewed there; then feat/one is squashed into main, and feat/two takes main in. */
  class Stack {
    readonly p = project();
    reviewed = "";
    review = "";
    constructor(opts: { base?: string[]; answer?: string; also?: string } = {}) {
      const { p } = this;
      p.git(["checkout", "-q", "main"]);
      this.write({ "two/two.ts": text(CODE), "two/beside.ts": "0\n", "one/one.ts": "0\n", "shared/base.css": "a{}\n" });
      this.commit("files");
      p.git(["init", "-q", "--bare", "-b", "main", join(p.gh.dir, "origin.git")]);
      p.git(["remote", "add", "origin", join(p.gh.dir, "origin.git")]);
      p.git(["push", "-q", "origin", "main"]);
      p.git(["checkout", "-qb", "feat/one"]);
      this.write({ "one/one.ts": "1\n" });
      this.commit("one");
      p.git(["push", "-q", "origin", "feat/one"]);
      p.git(["checkout", "-qb", "feat/two"]);
      this.write({ "two/two.ts": at(10, "two"), "two/logo.bin": "\0\x01two", "two/new file.ts": "new\n" });
      this.commit("two");
      p.git(["push", "-q", "origin", "feat/two"]);
      this.reviewed = p.git(["rev-parse", "HEAD"]);
      this.review = p.check(opts.answer ?? PASS, { role: "reviewer", ref: "feat/two", also: opts.also, args: opts.base ?? ["--base", "feat/one"] });
    }
    write(files: Record<string, string>): void {
      for (const [file, content] of Object.entries(files)) {
        mkdirSync(join(this.p.repo, file, ".."), { recursive: true });
        writeFileSync(join(this.p.repo, file), content);
      }
    }
    commit(message: string): void {
      this.p.git(["add", "."]);
      this.p.git(["commit", "-qm", message]);
    }
    /** Squashes feat/one into main, with what else main got, and pushes it. */
    squash(also: Record<string, string> = {}): void {
      const { p } = this;
      p.git(["checkout", "-q", "main"]);
      p.git(["merge", "-q", "--squash", "feat/one"]);
      this.write({ "other/other.ts": "main\n", ...also });
      this.commit("one (#1)");
      p.git(["push", "-q", "origin", "main"]);
      p.git(["checkout", "-q", "feat/two"]);
    }
    /** Takes main in, with a change made by hand in the merge when one is given. */
    take(byHand: Record<string, string> = {}): void {
      this.p.git(["merge", "-q", "--no-commit", "--no-ff", "origin/main"]);
      this.write(byHand);
      this.commit("take main in");
    }
    merge(files = [{ filename: "two/two.ts" }]): Out {
      const head = this.p.git(["rev-parse", "feat/two"]);
      this.p.git(["push", "-q", "origin", "feat/two"]);
      pullRequest(this.p.gh, head, files, 1, [], this.p.git(["rev-parse", "main"]));
      this.p.gh.reply("pr view", { number: 12, state: "OPEN", isDraft: false, headRefOid: head, headRefName: "feat/two", statusCheckRollup: [{ name: "build", workflowName: "CI", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-12-20T10:00:00Z" }] });
      return this.p.merge();
    }
  }

  test("after the lower pull request was squashed and main taken in, the PASS still counts: it is said, recorded and shown", () => {
    const s = new Stack();
    s.squash({ "two/deeper/x.ts": "main\n", "package.json": "{}\n" }); // neither in its files nor beside them
    s.take();
    const res = s.merge();
    expect({ code: res.exitCode, err: res.exitCode === 0 ? "" : res.stderr }).toEqual({ code: 0, err: "" });
    const said = `The code review ${s.review} says PASS for ${s.reviewed}.`;
    expect(res.stdout).toContain(said);
    expect(res.stdout).toContain("only merges since, the pull request's own change is the same in each of its 3 files, and nothing that came in meets it.");
    expect(readFileSync(join(s.p.repo, ".crew", "results.jsonl"), "utf8")).toContain(`"carried":["${s.review}"]`);
    expect(s.p.crew(["results"]).stdout).toContain(`#12: ${s.review}`);
  });

  test("the refusal has what the brief of a short recheck needs", () => {
    const s = new Stack();
    s.squash({ "two/two.ts": at(28, "main"), "two/beside.ts": "main\n" });
    s.take();
    const err = refused(s.p, s.merge(), "REVIEW_MISSING");
    const head = s.p.git(["rev-parse", "feat/two"]);
    expect(err.message).toContain("own change is still the same, but 2 files it meets changed since: two/beside.ts, two/two.ts.");
    expect(err.message).not.toContain("a new push needs a new one");
    expect(err.message).toContain(`A recheck of where they meet is enough. For its brief: reviewed ${s.reviewed}, now ${head}, \`git diff ${s.reviewed} ${head} -- two/beside.ts two/two.ts\`.`);
  });

  test("a submodule moved in the merge needs a new review, also where git is told not to look at submodules", () => {
    for (const how of ["in .gitmodules", "in the machine's settings"]) {
      const p = project();
      const link = (commit: string): void => { p.git(["update-index", "--add", "--cacheinfo", `160000,${commit},lib/part`]); };
      const [one, two] = ["1".repeat(40), "2".repeat(40)] as const;
      p.git(["checkout", "-q", "main"]);
      mkdirSync(join(p.repo, "lib", "part"), { recursive: true });
      const ignore = how === "in .gitmodules" ? "\tignore = all\n" : "";
      writeFileSync(join(p.repo, ".gitmodules"), `[submodule "part"]\n\tpath = lib/part\n\turl = ./part\n${ignore}`);
      if (!ignore) p.git(["config", "diff.ignoreSubmodules", "all"]);
      p.git(["add", ".gitmodules"]);
      link(one);
      p.git(["commit", "-qm", "a submodule"]);
      p.git(["init", "-q", "--bare", "-b", "main", join(p.gh.dir, "origin.git")]);
      p.git(["remote", "add", "origin", join(p.gh.dir, "origin.git")]);
      p.git(["push", "-q", "origin", "main"]);
      p.git(["checkout", "-qB", "feat/two", "main"]);
      mkdirSync(join(p.repo, "two"));
      writeFileSync(join(p.repo, "two", "two.ts"), "two\n");
      p.git(["add", "two"]);
      p.git(["commit", "-qm", "two"]);
      p.git(["push", "-q", "origin", "feat/two"]);
      p.check(PASS, { role: "reviewer", ref: "feat/two" });
      p.git(["checkout", "-q", "main"]);
      mkdirSync(join(p.repo, "other"));
      writeFileSync(join(p.repo, "other", "o.ts"), "o\n");
      p.git(["add", "other"]);
      p.git(["commit", "-qm", "other"]);
      p.git(["push", "-q", "origin", "main"]);
      p.git(["checkout", "-q", "feat/two"]);
      p.git(["merge", "-q", "--no-commit", "--no-ff", "origin/main"]);
      link(two);
      p.git(["commit", "-qm", "take main in"]);
      p.git(["push", "-q", "origin", "feat/two"]);
      pullRequest(p.gh, p.git(["rev-parse", "HEAD"]), [{ filename: "two/two.ts" }], 1, [], p.git(["rev-parse", "main"]));
      const err = refused(p, p.merge(), "REVIEW_MISSING");
      expect({ how, says: err.message.includes("not the same in lib/part") }).toEqual({ how, says: true });
    }
  });

  test("an earlier review that cannot be read is no PASS, and a waiver for this head still counts", () => {
    const s = new Stack();
    s.squash();
    s.take();
    const file = join(s.p.repo, ".crew", "jobs", `${s.review}.json`);
    writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, "utf8")) as object), remotePath: "/srv/repo", machine: "pc", machineTarget: "false" }));
    const err = refused(s.p, s.merge(), "REVIEW_MISSING");
    expect(err.message).toContain(`${s.review} cannot be read from pc`);
    const head = s.p.git(["rev-parse", "feat/two"]);
    pullRequest(s.p.gh, head, [{ filename: "two/two.ts" }], 1, ["review-waived"], s.p.git(["rev-parse", "main"]));
    const body = `<!-- crew-waiver gate=review head=${head} date=2026-12-24 -->\nwaived:\n\n> go`;
    s.p.gh.reply("api repos/{owner}/{repo}/issues/12/comments?per_page=100", [[{ body, author_association: "OWNER", user: { login: "me", type: "User" } }]]);
    const res = s.p.merge();
    expect({ code: res.exitCode, waived: res.stdout.includes("is WAIVED") }).toEqual({ code: 0, waived: true });
  });

  test("a design check's PASS counts too, unless main changed anything that is a screen", () => {
    for (const [also, code] of [[{}, ""], [{ "shared/base.css": "a{color:red}\n" }, "DESIGN_CHECK_MISSING"]] as const) {
      const s = new Stack();
      s.write({ "cart/cart.css": "a{}\n" });
      s.commit("a screen");
      s.p.git(["push", "-q", "origin", "feat/two"]);
      const ids = ["reviewer", "design-check"].map((role) => s.p.check(PASS, { role, ref: "feat/two", args: ["--base", "feat/one"] }));
      s.squash(also);
      s.take();
      const res = s.merge([{ filename: "cart/cart.css" }]);
      if (code) {
        expect(refused(s.p, res, code).message).toContain("1 file it meets changed since: shared/base.css.");
        expect(res.stdout).toContain(`The code review ${ids[0]} says PASS`); // no code of its own is near
      } else {
        expect(res.exitCode).toBe(0);
        expect(readFileSync(join(s.p.repo, ".crew", "results.jsonl"), "utf8")).toContain(`"carried":${JSON.stringify(ids)}`);
      }
    }
  });

  test("two merges of main one after the other are only merges too", () => {
    const s = new Stack();
    s.squash();
    s.take();
    s.p.git(["checkout", "-q", "main"]);
    s.write({ "other/later.ts": "1\n" });
    s.commit("later");
    s.p.git(["push", "-q", "origin", "main"]);
    s.p.git(["checkout", "-q", "feat/two"]);
    s.take();
    expect(s.merge().exitCode).toBe(0);
  });

  test("the base to compare from is GitHub's own answer, not what this clone's origin has", () => {
    const s = new Stack();
    s.squash();
    s.take();
    s.p.git(["push", "-qf", "origin", "main~1:refs/heads/main"]);
    s.p.git(["fetch", "-q", "origin"]);
    expect(s.merge().exitCode).toBe(0);
  });

  const doubts: Record<string, { opts?: { base?: string[]; answer?: string; also?: string }; act: (s: Stack) => void; why: string; code?: string }> = {
    "a commit of its own since": { act: (s) => { s.squash(); s.take(); s.write({ "two/two.ts": at(10, "too") }); s.commit("fix"); }, why: "needs a new one" },
    "a line changed by hand in the merge": { act: (s) => { s.squash(); s.take({ "two/two.ts": at(10, "too") }); }, why: "not the same in two/two.ts" },
    "only a space changed by hand in the merge": { act: (s) => { s.squash(); s.take({ "two/two.ts": at(10, "two ") }); }, why: "not the same in two/two.ts" },
    "one more file in the merge": { act: (s) => { s.squash(); s.take({ "extra/extra.ts": "1\n" }); }, why: "not the same in extra/extra.ts" },
    "a file of its own lost in the merge": { act: (s) => { s.squash(); s.take({ "two/two.ts": text(CODE) }); }, why: "not the same in two/two.ts" },
    "a picture changed in the merge": { act: (s) => { s.squash(); s.take({ "two/logo.bin": "\0\x01too" }); }, why: "not the same in two/logo.bin" },
    "a script made executable in the merge": { act: (s) => { s.squash(); s.p.git(["merge", "-q", "--no-commit", "--no-ff", "origin/main"]); chmodSync(join(s.p.repo, "two/new file.ts"), 0o755); s.commit("take main in"); }, why: "not the same in two/new file.ts" },
    "main changed code beside its line": { act: (s) => { s.squash({ "two/two.ts": at(12, "main") }); s.take({ "two/two.ts": text(CODE.map((l, i) => (i === 10 ? "two" : i === 12 ? "main" : l))) }); }, why: "not the same in two/two.ts" },
    "main changed the same file far from its line": { act: (s) => { s.squash({ "two/two.ts": at(28, "main") }); s.take(); }, why: "1 file it meets changed since: two/two.ts." },
    "main changed a file in the same folder": { act: (s) => { s.squash({ "two/beside.ts": "main\n" }); s.take(); }, why: "1 file it meets changed since: two/beside.ts." },
    "main added a file in the same folder": { act: (s) => { s.squash({ "two/added.ts": "main\n" }); s.take(); }, why: "1 file it meets changed since: two/added.ts." },
    "main removed a file in the same folder": { act: (s) => { s.squash(); s.p.git(["checkout", "-q", "main"]); s.p.git(["rm", "-q", "two/beside.ts"]); s.commit("rm"); s.p.git(["push", "-q", "origin", "main"]); s.p.git(["checkout", "-q", "feat/two"]); s.take(); }, why: "1 file it meets changed since: two/beside.ts." },
    "the review was of more than its own change": { opts: { base: [] }, act: (s) => { s.squash(); s.take(); }, why: "not the same in one/one.ts" },
    "the review says FAIL": { opts: { answer: "Verdict: FAIL HEAD_SHA\nNo." }, act: (s) => { s.squash(); s.take(); }, why: "says FAIL" },
    "a later review of that head says FAIL": { act: (s) => { s.p.check("Verdict: FAIL HEAD_SHA\nNo.", { role: "reviewer-2", ref: "feat/two", args: ["--base", "feat/one"] }); s.squash(); s.take(); }, why: "says FAIL" },
    "a head between says FAIL, and the older one was reviewed again after that": { act: (s) => { s.squash(); s.take(); s.p.git(["push", "-q", "origin", "feat/two"]); s.p.check("Verdict: FAIL HEAD_SHA\nNo.", { role: "reviewer", ref: "feat/two" }); s.p.git(["checkout", "-q", "main"]); s.write({ "other/later.ts": "1\n" }); s.commit("later"); s.p.git(["push", "-q", "origin", "main"]); s.p.git(["checkout", "-q", "feat/two"]); s.take(); s.p.check(PASS, { role: "reviewer", ref: s.reviewed, args: ["--base", "feat/one"] }); }, why: "says FAIL" },
    "the review's job moved its own commit": { opts: { also: "git commit -q --allow-empty -m own" }, act: (s) => { s.squash(); s.take(); }, why: "it did not judge that commit as it is" },
    "a review of the new head says FAIL": { act: (s) => { s.squash(); s.take(); s.p.check("Verdict: FAIL HEAD_SHA\nNo.", { role: "reviewer", ref: "feat/two" }); }, why: "says FAIL", code: "REVIEW_FAILED" },
    "its record names a commit that the reviewed one does not stand on": { act: (s) => { s.squash(); s.take(); const f = join(s.p.repo, ".crew", "jobs", `${s.review}.json`); const j = JSON.parse(readFileSync(f, "utf8")) as { size: object }; writeFileSync(f, JSON.stringify({ ...j, size: { ...j.size, from: s.p.git(["rev-parse", "origin/main"]) } })); }, why: "from where" },
    "its record does not say from where it was": { act: (s) => { s.squash(); s.take(); const f = join(s.p.repo, ".crew", "jobs", `${s.review}.json`); const j = JSON.parse(readFileSync(f, "utf8")) as { size: object }; writeFileSync(f, JSON.stringify({ ...j, size: { ...j.size, from: undefined } })); }, why: "from where" },
  };
  for (const [what, { opts, act, why, code }] of Object.entries(doubts)) {
    test(`a new review is needed: ${what}`, () => {
      const s = new Stack(opts);
      act(s);
      const err = refused(s.p, s.merge(), code ?? "REVIEW_MISSING");
      expect(err.message).toContain(why);
    });
  }
});
