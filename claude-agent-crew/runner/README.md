# Crew Job Runner

Headless job runner for `claude-agent-crew`. In a project, run it from the project's repo as
`bun ~/.claude/skills/claude-agent-crew/runner/crew.ts <command>` (the skill linked as in `machines.md`); inside
my-skills, `bun claude-agent-crew/runner/crew.ts <command>`. Over ssh the remote side uses the runner in its repo if
there is one, else the remote user's installed skill.
Bun and TypeScript only, no npm packages.

The job-lifecycle design (`start`, `wait`, `status`, `result`, `cancel`, `list`, `clean`) is adapted from
[agy-staff](https://github.com/keli-wen/agy-staff) (MIT). The terse `Status:` result format follows the Caveman
and Ponytail prompt ideas.

## Commands

| Command | What it does |
| --- | --- |
| `start --role <role> --brief <file> [--branch <name>] [--continue <job-id>] [--timeout <dur>] [--local] [--paths <a,b>] [--without-skill <name>] [--design <path[#frame]>] [--no-design "<reason>"] [--new-approach "<what changed>"] [--of <branch>] [--base <branch>] [--owner-ok "<the owner's words>"] [--queue]` | Creates a job and a worktree under `.crew/worktrees/`, starts the worker detached, prints `Started job <id>`. |
| `wait <job-id> [--timeout 10m]` | Blocks until the job leaves `running` or the timeout passes. |
| `status [job-id]` | One job in detail, or the list when no id is given. |
| `result <job-id>` | Prints the worker's final answer (first line `Status: DONE` / `ATTENTION` / ...). A Claude review or design check whose last message has no verdict is asked for it once, in its own session (five minutes at most, on top of `--timeout`; the job's turn and cost limits are passed again); `result` then shows the answer and, below it, the message before. |
| `cancel <job-id> [--on <machine>]` | SIGTERM, then SIGKILL, to the job's whole process group. `--on` is for a job this machine has no record of, because its remote start gave no answer. |
| `list` | One line per job. Running remote jobs are refreshed over ssh first (best effort). |
| `skills find <words>` / `skills list --role <role> [--paths <a,b>] [--brief <file>]` / `skills check` / `skills usage` | Which installed skill fits, what a job would get, what is wrong, what jobs opened (see "Skill routes"). |
| `clean` | Stops what finished jobs left running, and removes worktrees that are safe to remove (see below). |
| `run --role <role> --brief <file> [--branch <name>] [--timeout <dur>] [--job-timeout <dur>] [--local] [--paths <a,b>] [--without-skill <name>] [--design <path[#frame]>] [--no-design "<reason>"] [--new-approach "<what changed>"] [--of <branch>] [--base <branch>] [--owner-ok "<the owner's words>"] [--queue] [--full] [--json]` | `start`, `wait` and `result` in one call (see below). |
| `merge-when-green <pr> --require "<check name>" [--require ...] [--timeout 60m] [--rerun-once] [--match-head <sha>] [--squash\|--merge\|--rebase] [--repo owner/name] [--dry-run]` | Waits for a pull request's checks and merges only when every required check passed (see below). |
| `waive <design\|review> <pr> --quote "<the human's words>" [--date YYYY-MM-DD] [--repo owner/name]` | Records the human's instruction to skip a merge gate for one head (see below). |
| `ci <pr-number \| commit sha \| branch> [--repo owner/name] [--json]` | One screen that says why CI is red (see below). |
| `results` | What each pull request took, and the averages per setup (see "Results per pull request"). |
| `results add <pr> --mistake "<what>" --found-by "<who>"` / `results add <pr> --round <build\|review> --model <model> --start <YYYY-MM-DDTHH:MM> [--cost <usd>] [--failed]` | Adds a mistake found after merging, or a subagent's round. |
| `pipeline [--json] [--out <file>]` | Where every piece of work is, and where its time went (see "Pipeline"). |
| `queue [next \| add <pr> \| move <pr> <place> \| remove <pr>]` | The one list of what goes into test (see "Queue"). |

`--help` works on every command. Unknown flags, missing flag values and extra arguments are rejected.
Job ids contain only letters, digits, `_` and `-`; anything else is refused (`INVALID_JOB_ID`).

`run`, `merge-when-green` and `ci` exist so the orchestrator calls one tested command instead of typing the same shell loop again and
again. Each file holds one command: `run.ts`, `merge.ts`, `waive.ts`, `ci.ts`; `gate.ts` has what the merge gates share and `design.ts` the
design gate; `cli.ts` has the flag parsing they share and
`gh.ts` the one function every `gh` call goes through.

### `run`

Starts the job exactly as `start` does (it calls `start`). The output, in order:

1. `Job: <id>`, printed as soon as the job has started and before the wait, so a `run` that is killed has already
   told its caller which job to wait on; then the `Skills:`, `Design:` and `Size:` lines, where the
   job has them
2. the report's `Status:` line
3. the `Conflicts with the brief` section, when the report has one (from its heading to the next blank line)
4. the rest of the report, at most 60 lines. With more, the last line says how many were cut and gives the
   `crew result <id>` command for all of it. `--full` prints everything.

`--timeout` is how long `run` waits; `--job-timeout` is how long the job may take (`start`'s `--timeout`, default
30m). Without `--timeout`, `run` waits the job's timeout plus a minute. Exit codes are those of `wait`. When the
wait times out, the output is three lines (`Job:`, `Status: RUNNING (...)`, `Next: ... wait <id>`) and the exit code
is 2; the job keeps running. `run` leaves no process of its own behind: when it returns, only the job (if still
running) is alive, and a kill (SIGTERM), a hangup (SIGHUP, the terminal or ssh session went away) or Ctrl-C ends
the step in progress with it.
`--json` prints one object on stdout: `{id, status, exit, conflicts, report}` (`conflicts` and `report` are `null`
when there is none; a timed-out wait adds `next`). The early `Job: <id>` line then goes to stderr.

### `merge-when-green`

Reads the pull request through `gh pr view --json number,state,isDraft,headRefOid,statusCheckRollup` every 30 s
until no check is pending or `--timeout` (default 60m) passes, then merges with
`gh pr merge <pr> --squash --match-head-commit <sha>` (`--merge` and `--rebase` pick another method). It never
passes `--admin`, so the rule on main still decides.

- **It merges only when** every `--require`d name is in the check list and passed, no check at all has failed, and
  nothing is pending, all on the head it recorded. At least one `--require` is needed: without it an empty list
  would look green.
- **Name a check as `"workflow / name"`**, as in `--require "Check skills / Typecheck, lint, test, build"`: that
  matches exactly that check. A bare name (`--require build`) is accepted while only one workflow has a check of
  that name; when more than one has, it ends with `AMBIGUOUS_REQUIRE` (exit 3), listing the candidates, because
  another workflow's `build` would otherwise satisfy it. A bare name cannot tell that the workflow you meant has
  not started yet, so use the full form.
- **Several entries for the same check** (one per run of its workflow): one counts. A pending entry always counts
  over a finished one. Of finished entries the one that started latest counts; when start times are equal the
  worse result counts (a failure over a pass), and when any entry's time is missing, empty or the zero time the
  worst result of them all counts. A skipped or neutral entry never hides a failure of the same check. The order
  `gh` lists them in makes no difference.
- **A `gh` answer it cannot use is never "nothing pending".** A non-zero exit, an empty answer, invalid JSON or
  JSON without the head and the check list is asked again (4 tries, 10 s apart); then it ends with `GH_FAILED`,
  exit 3, naming the command and what `gh` said.
- **A required check missing from the list** ends with `REQUIRED_CHECK_MISSING` (exit 3) once nothing is pending.
  For the first 2 minutes it waits instead, because checks take a moment to appear after a push. A required check
  that was skipped gets the same 2 minutes, because right after `gh pr ready` the draft's run still shows; it never
  counts as passed, and then ends with `REQUIRED_CHECK_NOT_PASSED`.
- **`--rerun-once`**: when the checks have finished with failures, it lists the workflow runs of the pull
  request's branch at the head commit (`gh run list --commit <sha> --branch <head branch>`, with each run's
  `attempt` and `event`), runs `gh run rerun <id> --failed` for each failed one, and waits again. A run that a newer run of its
  workflow replaced is not rerun, and nothing is while another run of the head still goes. Runs started by
  hand or by a schedule (`workflow_dispatch`, `schedule`) are left out: they are not rerun and do not count. It
  does this **once per commit**, not once per invocation: when any run, failed or not, is already past attempt 1
  (this command or a person reran it before), nothing is rerun and it ends with `CHECKS_FAILED` (exit 3) listing
  the failed checks, as a second failure in the same invocation does. A failed check that belongs to none of the
  failed runs (a status from another service, for example) cannot be changed by a rerun: nothing is rerun and it
  ends with `CHECKS_FAILED` naming that check. After the rerun every check that had failed must be back in the
  list with a new result that passed: while GitHub still shows the failure from before the rerun, or does not
  list the check, also next to rerun jobs that have already passed, the rerun counts as still running, not as the
  second failure and not as green.
- **The head must not move.** `--match-head <sha>` (7 to 40 characters) names it; without the flag the head seen
  first is used. A different head, at the start or on any later look, ends with `HEAD_MOVED` (exit 3), and
  `--match-head-commit` makes GitHub refuse a head that moved in the last moment (`MERGE_FAILED`).
- **The review gate.** Every pull request needs a code review's PASS for exactly the head being merged, whatever the
  settings say. It works as the design gate below does, with a job of the role `reviewer` (or `reviewer-<something>`;
  a `security-reviewer` or another role does not count) and the codes `REVIEW_MISSING`, `REVIEW_RUNNING`,
  `REVIEW_FAILED`, `REVIEW_NOT_COUNTED` and `REVIEW_UNREADABLE` (also: not in a git repository). A pull request that
  lacks both a review and a design check is told both at once. The time the gates take is not part of `--timeout`.
- **A PASS of an earlier head counts** when the pull request's own change is provably the same, for both gates. This is for
  a stacked pull request: the lower one is squashed, `main` is taken in, and the head is new although nothing of its own
  changed. All of this must hold, and otherwise a new check is needed, as before, with the reason in the refusal:
  - only merges lie between the two heads (by first parent), and no head from the checked one on has a FAIL that counts, also
    when the older head was checked again later;
  - the job's record says from which commit its change was counted (`size.from`, so give a stacked review its `--base`);
  - the change since that commit and the change since the merge base with the pull request's base, the commit GitHub
    names, are the same in every file: lines, spaces, context lines, modes and binary content;
  - what the merges brought in does not meet it: for the code review no file of its own and none in the same folder, for the
    design check nothing that matches `design.screens`. An unchanged change can still break on new code beside it.

  When only the last one fails, the refusal says that a recheck of where they meet is enough, with the two heads and the
  files, ready for its brief.

  It is said with the result, kept in `.crew/results.jsonl` (`carried`) and shown by `results`. Line numbers are not
  compared, so a block that a merge put at another place with the same lines around it is not noticed.
- **The design gate.** Where `.claude/crew.json` has `design` settings (see `project-setup.md`), a pull request that
  changes a screen needs a design-check PASS for exactly this head. It is looked for at the start and again right
  before the merge.
  - *What counts as a pass:* a finished job of the role `design-check` (or `design-check-<something>`) in this
    folder's `.crew/jobs`, whose recorded `Head` is the pull request's head and whose report starts with
    `Verdict: PASS <full sha>` of that head. The runner writes `Head` when it creates the job's worktree, and does
    not count a job that moved its checkout or changed tracked files. The newest finished check decides. A
    remote job is asked for on its own machine, whose copy of this skill must be as new. No command records a pass.
  - *Refusals* (exit 3, with the command to run next): `DESIGN_CHECK_MISSING` (none, or only of an older head),
    `DESIGN_CHECK_RUNNING`, `DESIGN_CHECK_FAILED`, `DESIGN_CHECK_NOT_COUNTED`, and when something cannot be read
    `DESIGN_CHECK_UNREADABLE`, `DESIGN_FILES_INCOMPLETE`, `GH_FAILED` or `CONFIG_INVALID`.
  - *No settings, no gate:* stderr then says `No design gate: ...`. Run it in the project's repo, in the folder the
    design checks were started from.
  - *The human can waive it* with `waive` (below). The waiver is printed with the merge's result.
- A draft, closed or merged pull request is not merged (`PR_IS_DRAFT`, `PR_NOT_OPEN`).
- A crew job is refused, as for `waive` below (`MERGE_NOT_ALLOWED`), also with `--dry-run`.
- **Timeout**: exit 5 (`CHECKS_TIMEOUT`), with a `Still pending: ...` line.
- **On merge** it prints `Merged #<pr> (<method>) at <sha>` and exits 0.
- **`--dry-run`** looks once and says what it would do and why, without rerunning or merging: exit 0 would merge,
  2 would wait or rerun, 3 would stop.

### `waive`

`waive <design|review> <pr> --quote "<the human's words>" [--date YYYY-MM-DD]` records that the human told the orchestrator to
merge without this gate's check. It adds two things to the pull request: a comment with the quote, the day it was
said (today without `--date`) and the head, and the label `design-waived` or `review-waived`
(`waiveLabels` in `crew.json` names others). The merge needs both, and the comment must be by a member of the repository or an app.
It counts for that head only: after a push the human is asked again. Running it twice adds only what is missing.

A crew job is refused (`WAIVE_NOT_ALLOWED`): the runner sets `CREW_JOB` for every worker, and a folder under
`.crew/worktrees/` is refused too.

**What the gates cannot prevent.** They stop a forgotten check, not a forged one. The orchestrator and local workers
run as one OS user, and the builder's GitHub token may comment and label. So any of them could write a record in
`.crew/jobs`, brief a checker to say PASS, unset `CREW_JOB`, post the label and comment by hand, invent a quote, or
merge with `gh pr merge`. A person can check afterwards: the comment, its author and the job's log stay.

### `ci`

`ci 123`, `ci <sha>` or `ci <branch>` (a target with `..` in it is refused, exit 1) finds the head commit, lists
its workflow runs, and for each failed or
cancelled job (latest attempt) prints the workflow, the job, the attempt, the runner, the conclusion, the failed
step, and the first real error line of the job's log (`gh api repos/{owner}/{repo}/actions/jobs/<id>/logs`):

```
Check skills / Typecheck, lint, test, build: failure (attempt 1, runner ubuntu-7)
  step:  Factory tests
  error: (fail) cart > adds an item [1.20ms]
  guess: code (a named test failed)
```

The error line is the first match of the first of these that matches anything: a failing test line (bun, vitest,
jest, Playwright), `error TS`, a lint or formatting failure, a git or network failure, `##[error]`, "timed out",
`Process completed with exit code`. Group, debug, warning and "0 errors" lines are skipped.

The guess is one word. `runner`: git could not fetch (`RPC failed`, `early EOF`, `could not fetch`, HTTP 408), a
Lighthouse budget assertion (`minScore`, `maxNumericValue`), a registry or network failure, "The operation was
canceled", a step or job timeout. `code`: a named failing test, a type error, a lint or formatting failure, or
nothing runner-side found. A git fetch failure or a Lighthouse budget wins over a failing test; a failing test wins
over network words in the log. **It is a guess from patterns, not a diagnosis**, and the output says so.

The last line is the summary: how many failed and were cancelled, how many look like runner and like code, and
whether a rerun has already been used (an attempt above 1). The exit code is 0 when the report could be made, even
when CI is red; a `gh` answer that fails or is empty is an error (exit 3), never "nothing failed". A job log that
cannot be read is still listed, with the reason. `--json` prints `{target, sha, runs, jobs, summary}`.

### `measure`

`bun <skill>/runner/measure.ts --build <URL or file> [--board <file or URL>] [--map <json>] [--scene <file.ts>]
[--show <state> ...] [--size 1280x800 ...] [--board-size 1400x900] [--out <dir>] [--project <dir>] [--state <file>]
[--tolerance 1] [--show-errors]` is a separate script for the design check. It opens the pages in the Chromium of the project's own
Playwright (found from `--project`, default the current folder; `--state` is a Playwright storage state, for a signed-in
page).

**Without `--map` it is for looking:** one picture of the whole page for each size and state (and of the board), and a
list of controls that are cut off, covered or out of reach, and of what stands in front of a big picture, canvas or
frame. It scrolls the page, but not a box inside it, and does not look into a frame or a shadow root: it says where. It gives no verdict: exit 0. A page that answers with an error (404) is said, not refused.

**Where the pictures go:** a new folder for each run, named beside each picture; `--out` chooses one.

**Passwords and tokens.** Sign in with the scene, never with an address (`https://name:password@...` or `?token=`). A
failed step is reported by the state's name and what kind of failure it was, never with a word of the error: errors hold
what was typed. `--show-errors` prints them whole; use it only where nobody else reads the output.

**A scene** mocks an API, signs in, and reaches the states of a page. Both parts may be left out:

```ts
import type { Page } from "@playwright/test";
export async function prepare(page: Page) { // before the page opens
  await page.route("http://localhost:4100/me", (route) => route.fulfill({ json: { name: "Dana" } }));
}
export const states = {
  "second question": async (page: Page) => { await page.getByRole("button", { name: "Next" }).click(); },
};
```

Keep a scene outside the repo, and let it read a password from the environment. Each state starts from a fresh page. Without `--show` all are looked at, and `as opened` too; with `--map` only `as opened`
is measured unless `--show` names others. `--board-size` gives the board a window of its own, for one that shrinks to fit.

**With `--map` it compares** board and build, and prints, for each element and size, a table: width,
height, the gap to its visual container on all four sides, whether it is cut off, then the computed style; and it
saves a zoomed crop pair. The map is a list of selectors:

```json
[{ "name": "Send", "board": ".send", "build": "[aria-label=Send]" }]
```

The container is the nearest painted box behind the element's centre, which need not be its parent; add
`"in": { "board": "...", "build": "..." }` to name it. Exit 0: nothing differs; 3: something does; 1: it could not
measure. It does not check alignment between neighbours, and it only knows the elements the map names.

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | done / command succeeded |
| 1 | usage or runner error (JSON `{code, message, fix}` on stderr) |
| 2 | still running (`wait` or `run` timed out, `result` called too early); `merge-when-green --dry-run`: would wait or rerun |
| 3 | job failed (`error`); `merge-when-green`: not merged (failed, missing check, moved head, design gate, `gh` failing); `ci`: `gh` failing |
| 4 | job canceled |
| 5 | needs attention: resumable timeout, the printed `Next:` command continues it; `merge-when-green`: timed out with checks still pending |

## Layout

Everything lives in `.crew/` (added to `.git/info/exclude`):

- `.crew/jobs/<id>.json`: the job record. `.crew/logs/<id>.log` and `<id>.stdout.json`: worker output.
- `.crew/worktrees/`: one worktree per builder branch, one detached worktree per read-only job (reviewers etc.).
- `.crew/usage.jsonl`: token usage reported by the worker, and the job's skills where there are routes. It is on the
  machine that ran the job.
- `.crew/results.jsonl`: one line per merge, mistake and subagent's round, in the folder that merges.
- `.crew/start.lock/`: held by `start` and `clean`; `start` also holds `crew-start.lock/` in the git folder all worktrees share. It holds the owner's pid and start time; a lock is only taken over
  when that process is gone, never because it is old.
- `.crew/queue.json` and `.crew/queue.lock/`: the list of `queue`.

`.crew` and `.crew/worktrees` must be real directories inside the repo; symlinks are refused
(`WORKTREE_OUTSIDE_CREW`) and `clean` then keeps everything.

## Where a builder branch starts

When the repo has an `origin` remote, `start` fetches it before it makes a builder's worktree, so the branch never
starts from a stale checkout (#698):

- **A new branch** (on neither side) starts at `refs/remotes/origin/<default>`, where the default is
  `origin/HEAD`, else what the remote says its HEAD is, else `main`. The full ref is used, so a local branch that
  happens to be named `origin/main` is never picked up.
- **A branch only on the remote** (a job on an open pull request) is checked out at the remote head, tracking it.
- **A local branch** that is behind the remote is moved up to it; one that is ahead keeps its unpushed commits. One
  that diverged is kept as `crew-backup/<branch>/<sha>` and the job starts from the remote head. Both moves are
  printed after `Started job`.
- **The fetch fails** (offline, no access): `start` refuses with `FETCH_FAILED` and changes nothing. A remote
  without the default branch gives `BASE_BRANCH_MISSING`.

A repo with no `origin` starts a new branch at `HEAD`, as before. Read-only jobs (reviewers) check out the branch
they are given, or `HEAD`, detached.

## Skill routes

`skillRoutes` in `.claude/crew.json` decides which skills a job gets. Code picks, not the model. Without the key
nothing here happens.

```json
"skillRoutes": [
  { "roles": ["design-check"], "skills": ["screen-check"] },
  { "roles": ["builder", "*reviewer"], "paths": ["apps/api/**"], "skills": ["api-style"] }
]
```

- **A route applies** when the job's role (or the `agent` it runs) matches one of `roles` and one of the job's paths
  matches one of `paths`. Either may be left out. `**` crosses folders, `*` stays in one, `{a,b}` is either; a glob
  without `/` matches the file name in any folder. All routes that apply add up.
- **The job's paths** are `--paths` when given. Otherwise: the files the branch changed since it left the default
  branch, plus the paths the brief names (a word with a `/` whose first part exists in the repo; the file may be new).
  A folder stands for its files, so a brief that says `apps/` gets the routes of everything in it. A bare file name
  in the brief is not seen.
- **A skill** is `.claude/skills/<name>` in the job's worktree, else the user's `~/.claude/skills/<name>`; a name
  with a `/` is a folder in the repo. A broken link in the project is an error, never replaced by the user's copy.
- **Submodules** that the project's skills link into are initialised in the new worktree, because git leaves them
  empty there. Failing that, the start stops with `SUBMODULE_INIT_FAILED`.
- **A skill that cannot be read stops the start** (`SKILL_UNREADABLE`) before the worker runs; the worktree and branch
  it had just made are removed.
- **The worker** gets the paths of the `SKILL.md` files above its brief, not their text. On `claude` every other skill
  is hidden: no listing, no `Skill` tool. They are still files on the disk, and one line under the paths tells the
  worker to run `skills find` when the task needs one that was not routed.
- **`--without-skill <name>`** (repeatable) runs the same job without one of its skills, to see whether the skill earns
  its place. A name the job would not get is refused (`SKILL_NOT_ROUTED`).
- **A design check** in a project with the `design` setting always gets the crew's own `design-check/SKILL.md`, with or
  without routes, and never a project's skill of the same name, which is written for whoever builds. Take it away with
  `--without-skill design-check`.
- **Recorded** in the job record and in `usage.jsonl`, beside cost, turns and result: `skills.given` (name and
  version), `skills.without` and `skills.opened`. The version is the git tree id of the skill's folder: the same id is
  the same content. `opened` is read from the claude session's transcript after the job: a `SKILL.md` it read without
  an error, routed or not, but not what a helper session of its own read; `null` means unknown. A canceled or crashed
  job adds no line.

The commands around it read local files only; none of them installs or changes anything:

- **`skills find <words>`** prints at most five matching skills with one line and the path of each. The project's and
  the user's own come first, then synced ones and plugins. It compares the words with names and descriptions, nothing
  cleverer. It leaves out what `--without-skill` took from the job that runs it.
- **`skills list --role <role>`** shows what a job would get and why, from the current checkout.
- **`skills check`** reports skills that cannot be read (exit 3), project skills no route names, routes for a role that
  does not exist, descriptions over about 200 tokens (characters divided by four; every session pays for each one, so
  aim for 100) and `SKILL.md` files over 500 lines. It looks at the project's skills and the user's own.
- **`skills usage`** sums `usage.jsonl` per skill: jobs that were given it, jobs that opened it, jobs where that is not
  known, the average cost, and the same with it switched off. The averages compare whatever jobs there were; only the
  same brief run both ways says what the skill is worth.

## Design first

The `design` setting of `.claude/crew.json` says which files are screens and where the designs live. It is the one the
design gate of `merge-when-green` reads; without it nothing here happens.

```json
"design": { "screens": ["apps/web/**/*.tsx", "*.css"], "designs": "design/", "run": ["pnpm install --frozen-lockfile", "pnpm --filter web... build", "pnpm --filter web preview --port $PORT"] }
```

`run` is for design checks only: the commands that build and start a screen from a fresh copy, put above their brief.

- **Who**: a job whose role, or the `agent` it runs, is `builder` or `builder-<something>`. Designers, researchers,
  reviewers and design checks start without a design.
- **When**: one of the job's paths (found as for skill routes) matches `screens`, is not under `designs` and does not
  match `ignore` (default: tests).
- **What counts as a design**: `--design <path>[#frame]` (repeatable), or a page or picture (`html`, `png`, `jpg`,
  `webp`, `svg`, `pdf`) under `designs` that the brief names. It must be committed on the branch the job starts from.
  The folder's index, its styles and its tokens do not count. The frame is passed on, not checked, and nobody checks
  that the design is of this screen: that is the brief's.
- **Without one** the start is refused (`DESIGN_MISSING`) before the worker runs, saying what to do: look in the folder
  and its index; else a `designer` job, the human's approval, commit, build.
- **`--no-design "<reason>"`** is for a fix after which every screen looks the same. The reason is printed, recorded in
  the job, and the worker is told to stop if the look has to change.
- **Not checked** when neither the brief nor the branch names a path: `start` then says so.

## Two failed reviews

After the second version of a branch that failed a code review or design check, `start` refuses a builder there
(`TWO_FAILED_REVIEWS`, exit 1) until the approach changes and `--new-approach "<what changed>"` says how. The reason
is stored with the job, and `status` and `result` show it.

- **What counts**: each head with a finished job of the role `reviewer` or `design-check` (or one with a suffix, as for
  the merge gates) whose first line is `Verdict: FAIL <full sha>`. A review and a design check that both fail the same
  head are one failed round. A later PASS takes none away.
- **Which branch**: written in the review's record when it starts (`reviewOf`), and printed as `Review of:`. It
  is the branch `--branch` names. For a commit it is the branch on origin whose tip is that
  commit at that moment. When there is none, or more than one, or origin does not answer within 10 seconds, `start` says
  the review will not count; `--of <branch>` says which it is, and must name a branch here or on origin. A review started without `--branch` names no version and does not count.
- **The count starts again** with a builder job that has `--new-approach`, and with a merge of that branch by
  `merge-when-green`, which records it in `.crew/results.jsonl`. A merge made another way is not seen.
- **Who**: builders only (`builder`, `builder-<something>`, or a role that runs such an agent), with `--continue` too.
- **Other machines and folders**: the folder the jobs are started from counts, from its own `.crew/`: start a branch's
  reviews and its builders from the same one. It keeps a review's verdict when `wait`, `status`,
  `result` or `run` first shows it finished. Only a finished review of this branch that nobody has looked at is asked
  for. When that fails, the start is refused (`REVIEWS_UNREADABLE`); with `--new-approach` nothing needs to be read.
  The other machine's copy of this skill must be as new.

## Two limits

```json
"maxChangedLines": 400,
"sizeIgnore": ["*.test.*", "docs/"],
"maxJobs": { "mac": 2, "dev-pc": 2 }
```

**A review takes a small pull request.** `start` refuses a review (code, security, architecture or design check, by
the role's name or its agent) of a branch whose own change is over `maxChangedLines` (default 400): `PR_TOO_BIG`, with
the size, the limit and the five largest files.

- **What counts**: added and removed lines since the merge base with the default branch, on origin first. `--base
  <branch>` counts from the open branch this one stands on. A moved file counts for its edits only.
- **What does not**: files that `sizeIgnore` names, read as `.gitignore` is: the last pattern that matches decides, and with
  `!` in front the file counts. A glob without `/` matches the file name; `docs/` is that folder at
  any depth. A list replaces the default one: `*.test.*`, `*.spec.*`, `test_*.py`, `*_test.py`, `__tests__/`, `tests/`,
  `*.snap`, `e2e/`, `test-support/`, `*.md` but not `SKILL.md`, `docs/`, `design/`, lockfiles, images, `*.expected.json`, `fixtures/`.
- **`--owner-ok "<the owner's words>"`** lets one review start. The words are kept in the job's record; `results` and
  `merge-when-green` show them.
- **A builder** is not refused for size: `result` and `run` print the same text as a warning on stderr.
- **Where**: the folder the jobs are started from counts, after fetching the base (and, for a job on another machine, the
  branch). When origin does not answer, what was last fetched counts. A size that cannot be counted is refused
  (`SIZE_UNKNOWN`). A review on another machine without `--branch` or `--of` is not measured, and `start` says so.

**A machine takes `maxJobs` jobs at once** (default 2). One more is refused: `MACHINE_FULL`, naming those that run.

- **`--queue`** waits instead and says so once. It looks every 15 s and makes every other check again; it has no time limit.
- **Which jobs**: those of every worktree of the repository on the machine that runs them, whoever started them. Jobs of
  another project or another clone there are not seen. A worktree whose records cannot be read is named in a warning. The limit is the one set where the job is started, so the other machine's copy of this skill
  must know it (else `REMOTE_SKILL_OLD`).
- **`--local`** runs the job here also when its role has another machine, and counts and records it here.

## Results per pull request

`results` compares setups on numbers: remote jobs, local jobs and subagents, each with its model.

- **Recorded by itself**: `merge-when-green` writes one line after the merge. The pull request's jobs are those of its
  branch (`reviewOf` for a review) since the merge before with that branch name. A merge made another way is not
  recorded, and a record that fails is said on stderr.
- **Not counted**: a review from before this version and a job started by a commit have no branch. A line under the table
  says how many there are, and for which pull requests the numbers may be too low.
- **Added by hand**, because the runner cannot see it: a subagent's build or review round, and a mistake found after
  merging with who found it. Adding the same thing twice keeps one.
- **Builds and reviews** count jobs that finished with an answer. Others (failed, canceled, timed out, still running)
  add cost only, as do jobs of other roles.
- **Failed** counts versions, like the two-failed-reviews rule: two checks that fail one head are one. An added review
  with `--failed` is one of its own. A review whose report this machine never saw is `not known`; `status <id>` fetches it.
- **Hours** run from the start of the first job or round to the merge.
- **Cost** is what the worker reported (`claude` does; `agy` does not). A job on another machine passes it on through
  `wait`, `status`, `result` or `run`. An average leaves out pull requests with an unknown part and says of how many it
  is.

## Pipeline

`pipeline` prints one line; `--json` prints the timeline of every pull request that is open or was closed in the last
`days`, and `--out <file>` writes it. `"pipeline": { "tests": "ci.yml", "deploy": "deploy.yml", "testJobs": ["test"],
"days": 7 }` in `crew.json` are the defaults; `null` is for a workflow the project does not have.

`../page/pipeline.html` shows it. Publish it as an artifact with the capability
`{"db": {"rules": [{"path": "", "read": "view", "write": "owner"}]}}`: everybody who may open it reads, only its owner
writes. The comment at its top says what to store. One document holds 256 KiB, and stderr says so when the data comes near.

- **Shape**: `at` and `prs[]` with `n` number, `t` title, `u` link, `st` state, `c` created, `g` merged, `now` (`k`,
  `s`, `w`: the step it is in, since when, in words) and the steps `s[]`: `k` kind (`build`, `review`, `design`, `ci`,
  `check`, `deploy`), `s` start, `e` end, `m` machine, `v` verdict, `c` cost. A
  test run also has `active` and `ln` (minutes and name of its longest job; the rest of the run is
  waiting), `busy` (machine minutes), `jobs`, `ms` (jobs per machine) and `at` (attempts, counted together).
- **A job's kind** comes from its role and the agent that runs. It belongs to the pull request of its branch, else of its
  commit. A test run belongs to the one GitHub names, else to that of its branch in its own repository, else of its commit.
- **A run is a test run** (`ci`) when a job with one of the `testJobs` words in its name was not skipped, whatever its case.
  Another run is a `check`, such as the quick run of a draft: it is in no test time. When no run has such a job, all count. Without the setting the
  word is "test", and stderr names the jobs that count and those that do not, if there are any.
- **Where it is now** goes by the last verdict of each kind of check. "About to merge" needs a pass from each that gave
  one, a code review (and the design check, if there was one) of the newest commit, and a passed test run of it. A
  project without a test workflow needs no run. A draft is in build or review, whatever its runs say.
- **A build without a pull request yet** is a piece with `n` and `u` null and its branch as title, until a day after its last
  build that ended well. When GitHub was never read, every branch is one.
- **A test run that hit its time limit** failed; GitHub calls it cancelled, as it does one that was stopped.
- **A test machine** is the one in `machines` whose name is in the runner's name; else `GitHub` or `other`.
- **Finished things** are asked for once and kept in `.crew/pipeline-cache.json`: a first run takes minutes.
- **When GitHub does not answer**, its part stays as last read, and `old` says since `at` and `why`. A verdict on a machine
  that does not answer, or whose address in `crew.json` has changed, is empty.
- **Left out on purpose**: researchers' jobs, pull requests closed before those days, and closed ones with no steps.
- **Left out because it cannot be placed or read**: jobs (but for the builds above) and test runs of no known
  pull request, damaged job records and
  those without an end, records with a time that cannot be read, and what a day has over the 1000 runs GitHub gives. Each
  is said on one line on stderr, with names, and counted in `left` (`why`, `n`).
- **It writes too**: a running job is asked for its state with `status`, which updates its record, as `list` does.

## Queue

One list, `.crew/queue.json`, says which pull requests go into test and in which order. `queue` shows for each its place, what
it waits for and since when, and how many are in test. `add`, `move` and `remove` change only the list.

```json
"queue": { "required": ["CI / build"], "inTest": 2 }
```

`required` names the checks you give to `merge-when-green` as `--require`; without it `queue` and `queue next` refuse
(`QUEUE_SETTINGS`). `inTest` is how many may be in test at once (default 2).

**`queue next`** goes through the list until `inTest` are in test. For each draft it takes:

1. It asks the merge gates for the head as it is, with their rule for a PASS of an earlier head. When something is missing it
   says what, and does not touch the branch: somebody may still be working on it.
2. When the branch is behind its base, GitHub merges the base in (`gh pr update-branch`: a merge commit, no force). It waits
   up to 2 minutes for the new head and asks the gates for that one. When the base touched the same place, it says that a
   short recheck is due, with both heads for the brief: the reviewer then reads a head that is already up to date.
3. It counts again, reads the pull request once more, and marks it ready only when it is still a draft at the head the gates
   said yes to. What `gh` says is not believed: it looks whether the pull request is ready.

One that has to stay keeps its place, with the reason, and the next one is taken. It never merges, never waits for tests,
and never closes a pull request or turns it back into a draft.

- **Slightly behind**: two heads go in without an update, and `next` says how many commits they are behind. One is a head
  that was waived, because its waiver counts for that head only. The other is a head that `next` has updated and that then
  got a PASS of its own: on a busy base it would otherwise be updated and rechecked for ever.
- **In test** is every open pull request of the list that is not a draft and has a check pending, or whose required check is
  not there yet and nothing failed, also when it was made ready by hand. One that cannot be read counts as it was last
  seen. Those outside the list are not counted.
- **Skipped checks** say nothing, and one that came later does not hide a real result. A draft whose required check really
  ran, or runs, on its head is left alone.
- **The quick run of a draft**: one that failed keeps the draft out, and `next` names the check. Its own update starts a new
  one, and `next` does not wait for that. Where the project's workflow has the same concurrency group for drafts and ready
  pull requests, the real run then stops the quick one (or waits for it, without `cancel-in-progress`). A check that was
  stopped and is not run again counts as failed for `merge-when-green`: give drafts a group of their own.
- **A push at the very moment** GitHub makes it ready cannot be prevented: `next` then names the unreviewed head and the
  command that stops its test. `merge-when-green` refuses that head in any case.
- **Leaving the list**: what is merged or closed, found by asking for each number. One that cannot be read stays.
- **One `next` at a time** in a folder; a second one is refused (`QUEUE_BUSY`). When it was killed, the next command goes on
  from what GitHub says.
- **A crew job** may only look (`QUEUE_NOT_ALLOWED`).

## `clean` safety rules

`clean` passes `--force` to `git worktree remove` only for a worktree with an initialised submodule, which git refuses
to remove otherwise, and only after the checks below also pass inside the submodule (no uncommitted or ignored files,
no commit its remote lacks). It keeps a worktree, saying why in its output, when:

- a job using it is still running;
- it has uncommitted changes, or ignored files that removal would delete and nothing makes again (`.env`, notes): it names
  the first three. What an install, a build or a test run makes again doesn't count: `node_modules`, `dist`, `coverage`, test
  reports and the caches of common tools, wherever they stand, and the project's own paths in
  `"rebuilt": ["packages/ui/src/generated"]` in `crew.json` (from the top of the repository, no wildcards). A folder that holds
  a committed file is source, whatever its name: what is ignored in it still keeps the copy;
- it is outside `.crew/worktrees/`;
- its HEAD is detached or branchless and **no branch, remote-tracking branch or tag contains HEAD** (the commits
  would be lost). When unsure, for example HEAD cannot be read, it keeps the worktree;
- a builder branch is neither merged into `origin/main` (or `main`) nor deleted on origin.

`start` and `clean` share one lock and `clean` reads job statuses inside it, so a worktree handed to a new job is
never removed under it.

A server an agent started in the background is stopped when its job ends or is canceled, and `clean` does the same for
jobs that ended earlier: first TERM, after two seconds KILL, by process id, and only processes that carry `CREW_JOB` of a
finished job in this repository. macOS hides the environment of its own programs (such as `/usr/bin/python3`), so there
those are not found.

`clean` reads `crew.json` and deletes nothing when that file is missing or broken. It looks at this machine's own jobs. Run it on each machine that runs crew jobs, or its disk fills up with their copies.

## Other behavior worth knowing

- A job stuck in `running` with no pid after 30 s (`CREW_PID_GRACE_MS`) counts as failed (`EXEC_START_FAILED`);
  `cancel` can end a pid-less job.
- A `timed out` line on stderr only means timeout when the worker exited non-zero.
- `--continue` exists, but the crew skill does not use it: resuming a long conversation re-reads all of it on every
  step. Start a fresh job on the same branch instead.
- `--continue` refuses a worktree whose branch was switched (`CONTINUE_BRANCH_CHANGED`) or that is outside
  `.crew/worktrees/`.
- Remote roles (`machine` with an ssh target): a brief inside the repository is passed by its path, so it must
  already be on the remote. A brief anywhere else (such as the orchestrator's scratch folder) is copied over ssh to
  `.crew/briefs/` in the remote repo first.
  Every ssh call has a timeout (`CREW_SSH_TIMEOUT_MS`, default 60 s; `wait` adds its own `--timeout`, and
  a remote `start` gets half as long again). When a remote start gives no answer, its job is called off on that machine by
  the number this one gave it, and the error says so; if that fails too, it names the job and the command to run later (`cancel <id> --on <machine>`).
- Environment knobs, mainly for tests: `CREW_LOCK_WAIT_MS` (default 5000), `CREW_PID_GRACE_MS`,
  `CREW_SSH_TIMEOUT_MS`, `CREW_QUEUE_POLL_MS`; for `merge-when-green` and `ci`: `CREW_POLL_MS` (time between looks, default 30000),
  `CREW_GH_RETRY_MS` (time between tries of a failed `gh` call, default 10000), `CREW_GH_TIMEOUT_MS` (one `gh`
  call, default 60000; 0 or anything that is not a positive number also gives the default, never "no timeout"),
  `CREW_MISSING_GRACE_MS` (how long a required check may be absent after the start,
  default 120000); for `queue next`: `CREW_POLL_MS` (default 5000 there) and `CREW_HEAD_WAIT_MS` (how long it waits for
  the new head, default 120000).

## Tests

`bun test claude-agent-crew/runner` runs every test file: `crew.test.ts` (fake `agy`, `claude` and `ssh` on `PATH`,
real git repositories in temp dirs), `run.test.ts` (the same, for `run`), `skills.test.ts` (the same, for skill routes),
`design_first.test.ts` (the same, for the design rule), `rounds.test.ts` (the same, for two failed reviews), `limits.test.ts` (the same, for the two limits), `pipeline.test.ts` (`pipeline`), `pipeline_page.test.ts` (its page), `queue.test.ts` (`queue`, against a small GitHub that keeps its state), `results.test.ts` (results per pull request),
`skills_cmd.test.ts` (the `skills` commands), `merge.test.ts` and `ci.test.ts` (a fake
`gh` on `PATH` from `gh_fake.ts`, which records what it was asked; `ci.test.ts` also holds the made-up job logs the
classifier is tested with), `gate.test.ts` (the merge gates and `waive`, with real job records from a fake worker) and
`measure.test.ts` (a stand-in for Playwright; with `CREW_PLAYWRIGHT_FROM=<a folder that has Playwright>` the same
fixture pages run in a real browser).
