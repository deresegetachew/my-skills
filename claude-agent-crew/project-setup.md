# Project setup (`/crew setup`)

Run it on the first `/crew` in a project and whenever something looks wrong. It checks each step and only does
what is missing.

**Once ever (GitHub):** two GitHub Apps under the human's account, never their personal token:
- `crew-writer`: Contents, Pull requests and Issues read/write, Metadata read; no Administration. Builders push
  branches and open PRs with it; the orchestrator files issues and merges with it once the rule allows.
- `crew-reviewer`: Contents read, Pull requests read/write (to post reviews), Commit statuses read/write (for the
  fallback check below), Metadata read. Reviewers and auditors post their verdict with it.

Workers never hold app keys. The token helper (built with `/crew setup`) runs as the orchestrator and hands each
job a 1-hour token for its role only, as `GH_TOKEN`. Builders' guards also refuse `gh pr merge`, so a builder
cannot merge even an approved PR. For a hard boundary, run crew jobs as a separate OS user that cannot read the
keys (see `machines.md`).
Create each from a manifest: open its page already filled in, the human clicks Create and Install; GitHub hands the
key back, so nobody copies secrets.

**Once per repo:**
1. Install both apps on the repo (or pick "All repositories" once).
2. The rule on main: a PR, one approval from someone other than the author, CI green, no bypass for anyone. This is
   the only step that uses the human's admin rights. If GitHub doesn't count an app's approval, `crew-reviewer`
   posts a required status check instead.
3. `AGENTS.md` at the root pointing every agent to `CLAUDE.md`, and `.agents/skills` linking to `.claude/skills`, so
   other agent CLIs find the project's rules and skills.
4. `.claude/crew.json` from `crew.example.json`: ask the human which worker and model fill each role, once.
   A role may set `"agent"` to reuse another role's agent definition with a different model, for example
   `"builder-strong": { "worker": "agy", "model": "claude-sonnet-5-5-medium", "agent": "builder" }`; without it the
   agent is the role's own name.
   The same way gives a cheap role for checking briefs (`roles/brief-check.md`), for example
   `"brief-check": { "worker": "claude", "model": "<a cheap model>", "agent": "reviewer" }`.
   A `claude` role may also set `"maxTurns"` (a whole number) and `"maxBudgetUsd"` (dollars) to cap each job, passed
   as `claude --max-turns` and `--max-budget-usd`; a job that hits a cap stops and its result says so.
5. `.crew/` in `.git/info/exclude`.
6. `.claude/crew/lessons.md`, committed, starting empty with one line saying what it is for and its cap of 40
   lines; and one line in the project's CLAUDE.md telling every agent to read it first.

## The pull-request guard

`ci/guard.ts` is one file that imports only Bun and Node built-ins. Copy it to `.crew/ci/guard.ts` in the project
and commit it (`git add -f`, since `.crew/` is excluded), paste the job from `ci/guard-job.yml` into the project's
workflow, and make the job `Crew guard` a required check on main. Create the two labels once.

The job runs the base branch's copy of the guard, without the project's `bunfig.toml` or `.env`, so a pull request
that edits `.crew/ci/guard.ts` or adds a preload is still checked by the old guard.

It fails a pull request until a reviewer adds `tests-reviewed` when it:
- deletes a test file (a file moved with the same content is not a deletion);
- removes or changes any line of a test file that is on the base. Lines are compared without whitespace, and blank
  lines, comment lines and import lines are not counted, so a re-indent passes and a changed expected value, constant
  or inline snapshot, or an assertion commented out, does not. Adding lines is fine;
- adds, in a test file that is on the base, a line that is `return;`, starts `if (false`, opens a `/*` it does not
  close, or calls `process.exit`;
- adds a skip marker in a test file: `skip`, `only`, `todo`, `fixme`, `failing`, `xfail`, `skipIf`, `test.if`,
  `xit`, `xtest`, `xdescribe`, `fit`, `fdescribe`, `@skip`, `@Disabled`, `#[ignore]`, however it is written
  (`it['skip']`, `it . skip`, `const t = it.skip`);
- changes or deletes a golden or expected output that was on the base;
- adds, changes or deletes a test runner's configuration (`runnerConfigs`), or changes the `test` script of an
  existing `package.json`.

It fails until a reviewer adds `deps-reviewed` when it:
- adds a dependency to a package manifest;
- points an existing dependency at anything but a version, a range or a tag: an `npm:` alias, git, a URL, `file:`,
  `github:`, `link:`, a path, a Cargo `git`, `path` or `package`;
- changes `overrides`, `resolutions` or `pnpm` in a `package.json`, a `replace` in `go.mod`, `[patch]` or `[replace]`
  in `Cargo.toml`, or `[tool.uv.sources]`;
- adds or changes a `preinstall`, `install`, `postinstall` or `prepare` script;
- changes a lockfile while changing no manifest;
- changes, in any way, a manifest the guard can't read (see `manifests`).

A plain version bump of an existing dependency passes. `pull_request_target` on a line that is not a comment, in a
workflow file the pull request adds or changes, fails whatever the labels. It warns, without failing, above
`sizeWarn` changed lines. A reviewer adds a label after reading the change; the builder never does. A label counts
only by its exact name.

**What the guard cannot close by itself:**
- Under `pull_request`, GitHub runs the pull request's own workflow file, so a pull request can remove the guard job
  or change its command. Protect `.github/workflows/**` and `.crew/ci/**` on GitHub: a required workflow pinned to
  the default branch (a ruleset), or code owners for those paths with required review.
- The token the agents use must not be able to add labels. On GitHub a token with Issues or Pull requests write
  can add any label, and `crew-writer` has both, so today nothing stops the orchestrator's token from adding one.
  Until builders run on a token without those permissions, whoever merges checks in the pull request's timeline
  that a person added the label.
- The rules compare lines. A pure addition that weakens a test passes: mocking the unit under test, an early
  `expect.assertions(0)`, a looser matcher added next to the old one. Review still reads the tests.
- A dependency with the same name and a plain version is not checked for what it contains.

Settings are the optional `guard` object in `.claude/crew.json`. `crew.example.json` shows every key with its
default; a key left out keeps its default:
- `testPaths`, `goldenPaths`, `manifests`, `runnerConfigs`: globs. `**` crosses folders, `*` stays in one, `{a,b}`
  is either; a glob without `/` matches that file name in any folder; a glob that starts with `(?i)` ignores case
  (the defaults match `tests`, `Tests` and `TESTS`).
- `manifests`: the guard reads dependencies from `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod` and
  `requirements*.txt`; in any other manifest (by default `pnpm-workspace.yaml`, `Gemfile`, `deno.json`, `setup.py`,
  `pom.xml`, `build.gradle*`), every change counts.
- `runnerConfigs`: test runner configuration, where every change needs `tests-reviewed`. By default
  `vitest.config.*`, `jest.config.*`, `playwright.config.*`, `pytest.ini` and `bunfig.toml`.
- `sizeWarn`: the changed-line count above which it warns (lock files and expected outputs are not counted).
- `labels`: `{ "tests": ..., "deps": ... }`, the two label names.

The lockfile names are fixed: `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `bun.lockb`,
`Cargo.lock`, `go.sum`, `poetry.lock`, `uv.lock`.

The guard reads these from the base branch, so a pull request that changes them is still checked by the old ones;
it says so, and they apply after the merge.

**Once per machine:** see `machines.md`.

Re-running: report what is in place, fix what is missing, and show a diff before changing an existing rule.
`/crew setup add <repo>` covers another repo; `/crew setup rotate` replaces the apps' keys.
