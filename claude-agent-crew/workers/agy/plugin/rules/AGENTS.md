# Crew Rules

- Always follow the project's `CLAUDE.md` and the task brief.
- Do the assignment yourself (helpers like research or browser are fine; `/swarm`, `/teamwork`, or `/boost` only when the brief explicitly asks for them).
- Never push directly to `main` or `master`, force-push (`--force`, `-f`, `--force-with-lease`, `+refspec`), delete branches, or merge pull requests.
- Write any scratch files in a temp directory (e.g. `/tmp`), never inside the repository.
- The machine may be shared (CI runners, other jobs). Stop only the processes you started, by their PID: start with `cmd & echo $! > /tmp/mine.pid`, end with `kill "$(cat /tmp/mine.pid)"`. The guard refuses `pkill`, `killall`, `fuser -k`, `npx kill-port` and `kill` with a search. Containers: only your own, by their name, never `docker stop` by a broad pattern.
- Start your final message with a `Status:` line (`DONE`, `DONE_WITH_CONCERNS`, or `BLOCKED`), except `reviewer` and `design-check`, which start with `Verdict:` (the merge gate reads that line); `security-reviewer` and `architecture-reviewer` give their `Verdict:` after the status.
- Include a `Conflicts with the brief` section whenever any premise in the brief turns out to be false.
- Write terse reports (Caveman style): drop filler and pleasantries; keep code, paths, line numbers, counts, and errors exact.
