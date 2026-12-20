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
| `start --role <role> --brief <file> [--branch <name>] [--continue <job-id>] [--timeout <dur>] [--local]` | Creates a job and a worktree under `.crew/worktrees/`, starts the worker detached, prints `Started job <id>`. |
| `wait <job-id> [--timeout 10m]` | Blocks until the job leaves `running` or the timeout passes. |
| `status [job-id]` | One job in detail, or the list when no id is given. |
| `result <job-id>` | Prints the worker's final answer (first line `Status: DONE` / `ATTENTION` / ...). |
| `cancel <job-id>` | SIGTERM, then SIGKILL, to the job's whole process group. |
| `list` | One line per job. Running remote jobs are refreshed over ssh first (best effort). |
| `clean` | Removes worktrees that are safe to remove (see below). |
| `run --role <role> --brief <file> [--branch <name>] [--timeout <dur>] [--job-timeout <dur>] [--local] [--full] [--json]` | `start`, `wait` and `result` in one call (see below). |
| `merge-when-green <pr> --require "<check name>" [--require ...] [--timeout 60m] [--rerun-once] [--match-head <sha>] [--squash\|--merge\|--rebase] [--repo owner/name] [--dry-run]` | Waits for a pull request's checks and merges only when every required check passed (see below). |
| `ci <pr-number \| commit sha \| branch> [--repo owner/name] [--json]` | One screen that says why CI is red (see below). |

`--help` works on every command. Unknown flags, missing flag values and extra arguments are rejected.
Job ids contain only letters, digits, `_` and `-`; anything else is refused (`INVALID_JOB_ID`).

These three exist so the orchestrator calls one tested command instead of typing the same shell loop again and
again. Each file holds one command: `run.ts`, `merge.ts`, `ci.ts`; `cli.ts` has the flag parsing they share and
`gh.ts` the one function every `gh` call goes through.

### `run`

Starts the job exactly as `start` does (it calls `start`), waits for it, then prints:

1. `Job: <id>`
2. the report's `Status:` line
3. the `Conflicts with the brief` section, when the report has one (from its heading to the next blank line)
4. the rest of the report, at most 60 lines. With more, the last line says how many were cut and gives the
   `crew result <id>` command for all of it. `--full` prints everything.

`--timeout` is how long `run` waits; `--job-timeout` is how long the job may take (`start`'s `--timeout`, default
30m). Without `--timeout`, `run` waits the job's timeout plus a minute. Exit codes are those of `wait`. When the
wait times out, the output is three lines (`Job:`, `Status: RUNNING (...)`, `Next: ... wait <id>`) and the exit code
is 2; the job keeps running. `run` leaves no process of its own behind: when it returns, only the job (if still
running) is alive, and a kill or Ctrl-C ends the step in progress with it.
`--json` prints one object: `{id, status, exit, conflicts, report}` (`conflicts` and `report` are `null` when there
is none; a timed-out wait adds `next`).

### `merge-when-green`

Reads the pull request through `gh pr view --json number,state,isDraft,headRefOid,statusCheckRollup` every 30 s
until no check is pending or `--timeout` (default 60m) passes, then merges with
`gh pr merge <pr> --squash --match-head-commit <sha>` (`--merge` and `--rebase` pick another method). It never
passes `--admin`, so the rule on main still decides.

- **It merges only when** every `--require`d name is in the check list and passed, no check at all has failed, and
  nothing is pending, all on the head it recorded. A name matches a check's name or `workflow / name`. Of several
  runs of the same check, only the latest counts. At least one `--require` is needed: without it an empty list
  would look green.
- **A `gh` answer it cannot use is never "nothing pending".** A non-zero exit, an empty answer, invalid JSON or
  JSON without the head and the check list is asked again (4 tries, 10 s apart); then it ends with `GH_FAILED`,
  exit 3, naming the command and what `gh` said.
- **A required check missing from the list** ends with `REQUIRED_CHECK_MISSING` (exit 3) once nothing is pending.
  For the first 2 minutes it waits instead, because checks take a moment to appear after a push. A required check
  that was skipped ends with `REQUIRED_CHECK_NOT_PASSED`.
- **`--rerun-once`**: when the checks have finished with failures, it lists the runs of the head commit
  (`gh run list --commit <sha>`), runs `gh run rerun <id> --failed` for each failed one, and waits again. It does
  this once per invocation; a second failure ends with `CHECKS_FAILED` (exit 3) listing the failed checks. Until
  GitHub shows the rerun, the earlier failures are not counted as the second failure.
- **The head must not move.** `--match-head <sha>` (7 to 40 characters) names it; without the flag the head seen
  first is used. A different head, at the start or on any later look, ends with `HEAD_MOVED` (exit 3), and
  `--match-head-commit` makes GitHub refuse a head that moved in the last moment (`MERGE_FAILED`).
- A draft, closed or merged pull request is not merged (`PR_IS_DRAFT`, `PR_NOT_OPEN`).
- **Timeout**: exit 5 (`CHECKS_TIMEOUT`), with a `Still pending: ...` line.
- **On merge** it prints `Merged #<pr> (<method>) at <sha>` and exits 0.
- **`--dry-run`** looks once and says what it would do and why, without rerunning or merging: exit 0 would merge,
  2 would wait or rerun, 3 would stop.

### `ci`

`ci 123`, `ci <sha>` or `ci <branch>` finds the head commit, lists its workflow runs, and for each failed or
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

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | done / command succeeded |
| 1 | usage or runner error (JSON `{code, message, fix}` on stderr) |
| 2 | still running (`wait` or `run` timed out, `result` called too early); `merge-when-green --dry-run`: would wait or rerun |
| 3 | job failed (`error`); `merge-when-green`: not merged (failed, missing check, moved head, `gh` failing); `ci`: `gh` failing |
| 4 | job canceled |
| 5 | needs attention: resumable timeout, the printed `Next:` command continues it; `merge-when-green`: timed out with checks still pending |

## Layout

Everything lives in `.crew/` (added to `.git/info/exclude`):

- `.crew/jobs/<id>.json`: the job record. `.crew/logs/<id>.log` and `<id>.stdout.json`: worker output.
- `.crew/worktrees/`: one worktree per builder branch, one detached worktree per read-only job (reviewers etc.).
- `.crew/usage.jsonl`: token usage reported by the worker.
- `.crew/start.lock/`: held by `start` and `clean`. It holds the owner pid; a lock is only taken over when
  that pid is dead, never because it is old.

`.crew` and `.crew/worktrees` must be real directories inside the repo; symlinks are refused
(`WORKTREE_OUTSIDE_CREW`) and `clean` then keeps everything.

## `clean` safety rules

`clean` never passes `--force` to `git worktree remove` and keeps a worktree, saying why in its output, when:

- a job using it is still running;
- it has uncommitted changes, or ignored files (`.env`, build output) that removal would delete;
- it is outside `.crew/worktrees/`;
- its HEAD is detached or branchless and **no branch, remote-tracking branch or tag contains HEAD** (the commits
  would be lost). When unsure, for example HEAD cannot be read, it keeps the worktree;
- a builder branch is neither merged into `origin/main` (or `main`) nor deleted on origin.

`start` and `clean` share one lock and `clean` reads job statuses inside it, so a worktree handed to a new job is
never removed under it.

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
  Every ssh call has a timeout (`CREW_SSH_TIMEOUT_MS`, default 60 s; `wait` adds its own `--timeout`).
- Environment knobs, mainly for tests: `CREW_LOCK_WAIT_MS` (default 5000), `CREW_PID_GRACE_MS`,
  `CREW_SSH_TIMEOUT_MS`; for `merge-when-green` and `ci`: `CREW_POLL_MS` (time between looks, default 30000),
  `CREW_GH_RETRY_MS` (time between tries of a failed `gh` call, default 10000), `CREW_GH_TIMEOUT_MS` (one `gh`
  call, default 60000), `CREW_MISSING_GRACE_MS` (how long a required check may be absent after the start,
  default 120000).

## Tests

`bun test claude-agent-crew/runner` runs every test file: `crew.test.ts` (fake `agy`, `claude` and `ssh` on `PATH`,
real git repositories in temp dirs), `run.test.ts` (the same, for `run`), `merge.test.ts` and `ci.test.ts` (a fake
`gh` on `PATH` from `gh_fake.ts`, which records what it was asked; `ci.test.ts` also holds the made-up job logs the
classifier is tested with).
