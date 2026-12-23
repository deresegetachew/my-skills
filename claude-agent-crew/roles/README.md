# Role briefs

One template per crew role. Copy it, fill the blanks, save it to a temp file and pass it to `crew start --brief`.
The worker's own rules come from the project's CLAUDE.md (through AGENTS.md) and, for agy, the crew plugin; the
brief carries only the task.

Every brief has: **Task** (the outcome and how it is checked), **Read** (the exact files, design screens and starting commit, so
the worker doesn't search the repo; reading is most of a run's cost), **Constraints** (the human's words, verbatim),
**Decided** (settled choices; open ones marked open), **Stop when** (what done looks like, and when to stop and
report instead), **Report**. Every report starts with a `Status:` line (DONE, DONE_WITH_CONCERNS or BLOCKED),
then `Conflicts with the brief` when a premise was false, then the role's own report (a review's `Verdict:` comes
after the Status line; a code review's and a design check's `Verdict: PASS|FAIL <full sha>` is the first line). A report that changed code gives `Size:` (changed lines, against the brief's estimate), and
any report may end with `Lesson candidate:` (one line the worker would have wanted to know at the start).

Every brief's **Read** list starts with the project's lessons file (`.claude/crew/lessons.md`) and, for a task with
more than one job, the task's issue, where the settled decisions are kept.
