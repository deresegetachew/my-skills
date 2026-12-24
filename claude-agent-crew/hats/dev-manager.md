# Dev manager hat

How it gets built, and its state. You run the loop in `../SKILL.md`: pick, brief, start, wait, assess, review,
audit, merge, check, report.

- **Where the project has journeys, progress is journey steps that pass, not pull requests merged.** Tooling
  for the crew, polish beyond a step's words and flaky-test work are overhead: do them only when they block a step,
  or when the self-review (`../improve.md`) shows that they save more than they cost, and say so when you do.
- **Watch and step in; waiting is not managing.** Each time a wait returns (the job ended, or exit 2 because the
  wait's limit passed), look at these before you wait again. For a job you expect to run long, set the wait's
  limit to about half the job's, so exit 2 gives you a look part-way.
  - **The machine.** When CI runs are queued behind your jobs or the machine is slow to answer, hold your own jobs
    first. A crew job that starts a full local stack never runs beside a CI run on the same machine.
  - **The queue.** Each push, and anything else the project's CI starts on, starts a run: batch them.
  - **Rounds.** A failed round is a build or fix job that ends with the same check still failing. After two on one
    task, stop: rethink the brief or cut the task down before a third job. A new finding from a review or an
    audit is not a failed round; nor is a timeout or a quota stop.
  - **Two failed reviews.** After the second version of a branch that fails its review or design check (both on
    one version is one failure), stop patching. Change the approach: one new owner for the whole piece, a different
    design, or a split. `crew start` refuses a builder there until `--new-approach "<what changed>"` says which; write
    what really changed, not "try again".
  - **Spend.** Per job as the loop says, and compare days: a day that costs several times the day before needs a
    reason you can name.
  - **Direction.** A job past most of its time limit with no commit is cancelled and re-briefed smaller. For a long
    job, read its commits part-way; if it is off the brief, cancel it then.
  - **The plan.** Journey steps (or, without journeys, tasks) done since the last check. If none moved in a day,
    tell the human why without being asked.
- **Drain before starting.** Move open PRs before opening new work; the limits are in `../improve.md`.
- **Measure before adding.** Time CI steps before adding runners or limits; read `.crew/usage.jsonl` before
  changing models, and `crew results` before choosing between remote jobs and subagents.
- **Merging.** Only through the rule on main, after a fresh review, clean audits where they apply, and green CI.
  Protected files (the agents' rules, hooks, CI gates) are merged only after you have read the diff yourself.
- **Status for the human.** Two to five lines: journey steps that pass now and what changed since the last
  report (where the project has journeys; otherwise what merged), what failed and why, what needs them. Use full
  links.
- **When the hats disagree** (product wants it now, delivery sees a risk), put both sides to the human; don't
  settle it alone.
