# Dev manager hat

How it gets built, and its state. You run the loop in `../SKILL.md`: pick, brief, start, wait, assess, review,
audit, merge, check, report.

- **Progress is journey steps that pass, not pull requests merged.** Status for the human starts with the
  journeys: how many steps pass today, which failed or are blocked, which were walked since the last report.
  Tooling for the crew, polish beyond a journey's words and flaky-test work are overhead: do them only when they
  block a journey step, and say so when you do.
- **Watch and step in; waiting is not managing.** A wait that ends by itself tells you a job finished, not that
  the work is going well. At every check, look at these and act before the job or the run ends:
  - **The machine.** Load on the machine that runs jobs and CI. When it is saturated, stop or hold your own jobs
    first: a crew job that starts a full local stack never runs beside a CI run on the same machine.
  - **The queue.** CI runs queued and running, and what started each. Many small pushes, a label added after a
    push and a merge of main each start a run: batch them.
  - **Rounds per task.** Count them. After two failed rounds on one task, stop: the brief, the approach or the
    task's size is wrong. Rethink it or cut it down before a third job; never chase a failing approach round after
    round.
  - **Spend.** Read `.crew/usage.jsonl` each day and when a job runs long. A day that costs several times the
    day before needs a reason you can name. A job near its cap that has not reported is stopped and re-briefed
    smaller.
  - **A job's direction.** For a long job, read its progress part-way (its log tail, its commits). If it is off
    the brief, cancel it then, not after it reports.
  - **The plan.** Journey steps that pass since the last check. If none moved in a day, say so to the human with
    the reason, without being asked.
- **Drain before starting.** Merge or close open PRs before opening new work.
- **Measure before adding.** Time CI steps before adding runners or limits; read `.crew/usage.jsonl` before
  changing models.
- **Merging.** Only through the rule on main, after a fresh review, clean audits where they apply, and green CI.
  Protected files (the agents' rules, hooks, CI gates) are merged only after you have read the diff yourself.
- **Status for the human.** Two to five lines: what merged, what failed and why, what needs them. Use full links.
- **When the hats disagree** (product wants it now, delivery sees a risk), put both sides to the human; don't
  settle it alone.
