# CLAUDE.md: how to work in this repo

my-skills holds the owner's reusable Claude Code skills. The big one is **software-factory**: coding agents build a
project task by task, a dev manager reviews and merges, and a project gets the factory as a numbered release
(`factory update`). This repo is also built with its own factory (#112): its task list is the message board
(decision 0007), mirrored to GitHub issues.

What is here (read the part your task is about, not everything):

1. `software-factory/docs/PRD.md`: **read this first.** What the factory is for, the decisions taken, the user stories
   for each role, what is out of scope and what is later or open. It is the source of truth for scope.
   `software-factory/README.md`: the front page and the wiki's contents; the pages in `software-factory/docs/wiki/` say how the factory works and list every setting. `software-factory/SKILL.md` and
   `software-factory/DEV-MANAGER.md`: the skill for setting up a project and the dev manager's rules.
2. `software-factory/hooks/` (the `factory_*.ts` commands and the hooks), `ci/` (runner services), `factory`,
   `factory-loop.sh`, `install.sh`: the factory's code. `software-factory/message-board/` is factory-message-board, the factory's
   own record on Postgres (decision 0007): a framework that imports nothing from the factory (`check_skills.ts` checks);
   its README describes it, and `docs/wiki/board.md` how a project moves onto it. `software-factory/kit/` holds only what a project gets
   copied or linked: agents, skills, the agents' rules (`.claude/factory/settings.json`, passed when the factory starts an agent, #258), templates. It has no symlinks: the forwarders
   from the move (#112) were removed (#176); do not add new ones.
3. `tools/`: `run_tests.ts`, `check_skills.ts`, `build_release.ts` (the release archive).
4. `nestjs-best-practices/`, `nestjs-clean-code-ddd-hexagonal/`, `agent-design/` (its `example/` has tests: `bun test` there), `study-notes/`, `saas-launch-playbook/`: separate skills.

## Test and check

The factory is TypeScript run by Bun (#252). There is no Python in it.

- Everything: `bun tools/run_tests.ts` (every `software-factory/tests/*.test.ts`, each file in its own process). One
  file: `bun tools/run_tests.ts <name>`. Run the files for the code you changed while you work, and the whole set
  before the pull request.
- Types: `cd software-factory && bun install && bun x tsc --noEmit` (strict, no `any`).
- `bun tools/check_skills.ts`: each top-level skill folder is well formed, every `.sh` parses, every `.ts` parses and
  uses no `any`, every `.json` loads, and the factory (`software-factory/`, `tools/`, `.github/`, `.claude/`) has no
  `.py` file; other skills may ship their own scripts. A new top-level folder (not starting with a dot) must
  be a skill with a `SKILL.md`.
- CI (`.github/workflows/check.yml`) runs all of these. Remove temp folders after a run.

## The rules that matter most

A change that breaks one of these is wrong even if the tests pass.

- **No new dependencies.** Bun is the only runtime (plus bash): Bun and Node built-ins only, no npm package at
  runtime. The dev-only `typescript` and `@types/bun` (for `tsc --noEmit` in CI) are never installed in a project.
  **One exception (decisions 0002, 0005):** the web app (`factory ui`, `software-factory/web/`) uses React and
  react-dom, as build-time dependencies (the tmux cockpit and its Ink views were retired, #425).
  The release bundles them into one JavaScript file with `bun build`, so a project still installs no npm package and
  gets no `node_modules`. Nothing else may import them, and no other package is added this way without the owner.
- **Tests are never weakened, skipped or deleted** to make a change pass. Failing tests come first; a bug fix adds
  the test that would have caught it. Tests check what a user or another program can observe (command output, exit
  codes, files written, what a fake `gh` or fake server was asked), never internals.
- **Agents cannot change what governs them.** The PR gate, the guard, the agents' rules
  (`kit/.claude/factory/settings.json`), the agents' definitions, `factory`, `factory-loop.sh` and
  `.claude/factory.json` are protected: a pull request that touches them is listed as such and is never merged by the
  agent that wrote it. A change under `.claude/` (settings, permissions, the agents' definitions) is merged by the owner
  (#247).
- **Publishing is the owner's call.** Never publish a release or push a tag, and never push to `main`.
- **Settings docs are generated.** The tables in `software-factory/docs/wiki/settings.md` come from
  `hooks/factory_settings_schema.ts`; a test fails when they drift. Change the schema, then update the table.
- **A copied file gets the modes its reader needs** (#111): anything copied for a service or a container is readable
  by that user and not writable by others, with a test.
- **Safe to run twice, and nothing half done.** Installers and updaters check first, change nothing on a refusal,
  and undo a partial write.

## Writing for people

- Plain and short. Sentence case. Say what happened and what to do next.
- Errors are `{code, message, fix}`: `fix` tells the person the exact command or step.
- Names in docs and help match the commands (`factory update`, not "the updater"). Do not invent numbers.

## Code style

- TypeScript: strict, no `any`, Bun and Node built-ins only, small functions. Bash scripts must pass `bash -n`.
- Hooks and commands read settings through `factory_config.ts`; a new setting is added to `factory_settings_schema.ts`
  with its help and default, and to the table on the settings page.
- A new command appears in `factory help`, the commands table on the wiki's commands page and has a test of its output.

## How to work

- This repo uses its own factory through links: `./factory`, `./factory-loop.sh` and `.claude/{hooks,ci,agents,skills,
  manager,factory/settings.json}` are relative symlinks into `software-factory/` (made by
  `bash software-factory/install.sh . --link`, re-run it when a shared file is added; it leaves no empty folder behind, which
  `check_skills.ts` would fail on). There is no `.claude/settings.json` here: the agents' rules are passed only to the
  sessions the factory starts (#258), so the owner's own sessions are not governed by them. Edit the real
  files in `software-factory/`, never through a link. Run `./factory doctor` first on a new machine, then
  `./factory loop -i`. Do not run `factory update` here: this repo is where the releases come from.
- One task is one card on the message board: `#n` when it came from a GitHub issue, `b<n>` when it was made on the
  board. Claim, block and release go through the board: the `board` MCP tools, `factory next` or the web UI.
- `factory board mirror` carries each board change to the issue's labels (`factory:ready`, `factory:in-progress`,
  `factory:in-review`, `factory:blocked`). Those labels are made once by `factory issues setup`; do not create or set
  them by hand.
- A task made for a PRD change waits until that PRD pull request merges. The order is in issue #114; `factory next`
  gives the next one. Small pull requests with `Closes #<n>` (or `Closes b<n>`, `Part of #<n>`).
- A pull request body lists: what changed, the tests run (command and counts), protected files touched, choices made
  where the issue left them open, and risks. When an owner decision is missing, take the simplest option that fits,
  and write it down under "Choices I made".
- Questions go to the dev manager as PR comments starting with `<!-- factory-question -->`.
- Notes for individual agents are in `.claude/factory/notes/<agent or skill>.md`; they only add to the shared rules.

## Where the tasks are

The message board is the list (`factory board tasks`, `factory board ready`, the web UI's Board), in the order of #114;
GitHub issues mirror it. `factory next` shows the next one. Scope is in the PRD.
