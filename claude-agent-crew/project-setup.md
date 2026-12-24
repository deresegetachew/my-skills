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
   posts a required status check instead. A private repo on a free GitHub plan cannot have this rule at all; then the
   review gate of `crew merge-when-green` is what asks for a review, and it only holds for merges made with it.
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
   `"skillRoutes"` says which skills a job gets, so a worker sees only what fits (runner README, "Skill routes"). Each
   route has `skills`, and optionally `roles` and `paths` (globs); replace the placeholders of the example, or leave
   the key out to keep every installed skill listed to every worker. Route every skill the project's work depends on:
   the others are hidden. Say in CLAUDE.md where a rule lives as a file path, not as "use skill X".
   `crew skills check` lists skills that cannot be read, that no route names, or that are too long; run it here.
   `"design"` turns on the design gate of `crew merge-when-green`: `screens`, the globs of files that change what a
   user sees; `designs`, where the boards are; and optionally `ignore`, the globs that are not screens (the default
   is tests: `*.{test,spec,cy}.*` and the folders `__tests__`, `tests`, `test`, `e2e`). A glob without `/` matches
   the file name in any folder. Commit it: the gate also reads the copy on origin's default branch, so editing the
   local file does not turn it off. Leave `design` out when the project has no screens. `run`, a list of commands, says
   how to build and start a screen from a fresh copy; every design check gets them (try them in a new worktree first).
   Update the skill on every machine before you add `run`: an older runner refuses a setting it does not know. The `design-check` role
   needs a shell and a browser; on `claude` and on agy it has the shell (on agy with the plugin of 24 Dec 2026 or later:
   install it again after an update). The same setting stops a builder job on a screen that names no design (runner README,
   "Design first"). Install the project's Playwright browser on that role's machine.
5. `.crew/` in `.git/info/exclude`.
6. `.claude/crew/lessons.md`, committed, starting empty with one line saying what it is for and its cap of 40
   lines; and one line in the project's CLAUDE.md telling every agent to read it first.
7. The test workflow leaves drafts alone: it runs on `opened`, `reopened`, `synchronize` and `ready_for_review`, and the
   tests start only when the pull request is not a draft (`improve.md`). On a draft, a check that a merge requires must
   not appear at all, not even as skipped: a skipped one stops `crew merge-when-green`, and GitHub may count it as
   passed. Give the job another name there, for example `name: ${{ github.event.pull_request.draft && 'Draft (quick
   checks only)' || 'Tests' }}`. `Crew guard` is the exception: it is quick and runs on drafts under its own name. Where
   the repo's GitHub plan has no draft pull requests, use a label instead.

## The pull-request guard

`ci/guard.ts` is one file that imports only Bun and Node built-ins. Copy it to `.crew/ci/guard.ts` in the project
and commit it (`git add -f`, since `.crew/` is excluded), paste the job from `ci/guard-job.yml` into the project's
workflow, and make the job `Crew guard` a required check on main. Create the two labels once.

The job runs the base branch's copy of the guard, without the project's `bunfig.toml` or `.env`, so a pull request
that edits `.crew/ci/guard.ts` or adds a preload is still checked by the old guard.

The rules are few and coarse on purpose. They ask for a label more often than a finer rule would, and they are
hard to get around. A reviewer adds a label after reading the change; the builder never does. A label counts only
by its exact name.

It fails a pull request until a reviewer adds `tests-reviewed` when the pull request:
- deletes an existing test file, or moves it to another file name or out of the test paths. A move that keeps the
  file name and the exact content is fine. Under a tests folder, `*.md` and `*.txt` are not test files;
- removes any line from an existing test file, by a line diff that ignores only blank lines and the spaces at the
  end of a line. A changed line, a moved line, a changed import and a changed comment all count, and so does a
  re-indented line: indentation can decide whether a test runs (a Python test indented under another, an assert
  moved into an `except`), so a pull request that only re-indents a test file needs the label. A change that only
  adds lines is fine. A changed region too large to compare (more than 16,000,000 pairs of old and new lines)
  counts whole. Files are compared byte by byte, so they need not be UTF-8;
- adds a skip marker on an added line of a test file: `skip`, `only`, `todo`, `fixme`, `failing`, `xfail`,
  `skipIf`, `test.if`, `xit`, `xtest`, `xdescribe`, `fit`, `fdescribe`, `@skip`, `@Disabled`, `#[ignore]`, also
  written as `it['skip']`, `it . skip` or `const t = it.skip`. The listed marker words are caught; other ways to
  skip are not;
- changes, moves, renames or deletes an existing golden or expected output. No move is exempt, even one that keeps
  the file name and the content;
- adds, changes or deletes test runner configuration (`runnerConfigs`); or, in any `package.json`, changes any
  entry of `scripts` (the test script may call any of them), or the `jest`, `vitest`, `mocha` or `ava` key.

It fails until a reviewer adds `deps-reviewed` when the pull request:
- changes a lockfile, whatever else it changes;
- makes any difference in a `package.json` to `dependencies`, `devDependencies`, `peerDependencies`,
  `optionalDependencies`, `bundleDependencies`, `bundledDependencies`, `overrides`, `resolutions`, `pnpm`,
  `patchedDependencies`, `trustedDependencies`, `workspaces`, `packageManager`, or the `preinstall`, `install`,
  `postinstall` or `prepare` script (these four need both labels). The values are compared as they are, so a
  changed version of an existing dependency asks for the label too;
- adds, changes or deletes any other package manifest (`manifests`). The guard does not read these formats.

`pull_request_target` on a line that is not a comment, in a workflow file the pull request adds or changes, fails
whatever the labels. Above `sizeWarn` changed lines the guard warns and does not fail.

### What the guard cannot see

A line rule cannot judge intent, so these stay with the reviewer:
- Added lines that stop an existing test running: an early return, a wrapping `if`, a block comment or a string
  opened around existing lines, a mock of the unit under test.
- New or changed helper, fixture-loader or source files that tests import.
- A test reached through a symlink whose target changes.
- A test moved with the same name and content to a place the runner does not collect.
- Skip forms outside the marker list, for example `it.fails`, `pending(...)`, `pytest.importorskip`, a
  destructured `skip`.
- A workflow trigger written with a YAML escape, and `workflow_run`.
- A job that does not run on the pull request's merge commit. Settings are read from the merge base, so the job
  must run on the pull request's merge commit, as the template does.
- Workflow file edits. Under `pull_request`, GitHub runs the pull request's own workflow file, so a pull request
  can remove the guard job or change its command. Protect `.github/workflows/**` and `.crew/ci/**` on GitHub: a
  required workflow pinned to the default branch (a ruleset), or code owners for those paths with required review.
- Labels added by an agent's own token. On GitHub a token with Issues or Pull requests write can add any label,
  and `crew-writer` has both, so today nothing stops the orchestrator's token from adding one. Until builders run
  on a token without those permissions, whoever merges checks in the pull request's timeline that a person added
  the label.

### Settings

Settings are the optional `guard` object in `.claude/crew.json`. `crew.example.json` shows every key with its
default; a key left out keeps its default:
- `testPaths`, `goldenPaths`, `manifests`, `runnerConfigs`: globs. `**` crosses folders, `*` stays in one, `{a,b}`
  is either; a glob without `/` matches that file name in any folder; a glob that starts with `(?i)` ignores case
  (the defaults match `tests`, `Tests` and `TESTS`).
- `manifests`: package manifests and files that say where packages come from. By default `package.json`,
  `pnpm-workspace.yaml`, `requirements*.txt`, `pyproject.toml`, `setup.py`, `setup.cfg`, `go.mod`, `go.work`,
  `Cargo.toml`, `.cargo/config.toml`, `Gemfile`, `deno.json`, `pom.xml`, `build.gradle*`, `.npmrc`, `Pipfile`,
  `composer.json`, `deno.jsonc` and `.yarnrc.yml`.
- `runnerConfigs`: test runner configuration, matched without regard to case. By default `vitest.config.*`,
  `vite.config.*`, `jest.config.*`, `playwright.config.*`, `cypress.config.*`, `karma.conf.*`, `.mocharc*`,
  `pytest.ini`, `setup.cfg`, `tox.ini`, `bunfig.toml` and `vitest.workspace.*`. `setup.cfg` is in both lists, so a
  change to it needs both labels.
- `sizeWarn`: the changed-line count above which it warns (lock files and expected outputs are not counted).
- `labels`: `{ "tests": ..., "deps": ... }`, the two label names.

The lockfile names are fixed: `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `bun.lockb`,
`Cargo.lock`, `go.sum`, `poetry.lock`, `uv.lock`, `npm-shrinkwrap.json`, `Gemfile.lock`, `Pipfile.lock`,
`deno.lock`, `composer.lock`, `gradle.lockfile`.

The guard reads these from the base branch, so a pull request that changes them is still checked by the old ones;
it says so, and they apply after the merge. `bun .crew/ci/guard.ts --help` prints the rules.

**Once per machine:** see `machines.md`.

Re-running: report what is in place, fix what is missing, and show a diff before changing an existing rule.
`/crew setup add <repo>` covers another repo; `/crew setup rotate` replaces the apps' keys.
