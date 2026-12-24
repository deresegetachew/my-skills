# Brief: builder

**Task:** <the change, and the check that proves it: the test or journey that must pass>
**Branch:** <branch>. Work only in your worktree. **Expected size:** <about N changed lines>.
**Read:** <the exact files to change, the design file for the screen (a path in the repo, never only a link), and any earlier commit or `git diff` to start from>. Read
these, not the whole repo: every file a builder opens is re-read on each later step, which is what drains quotas.
**Constraints:** <the human's words, verbatim>
**Decided:** <settled names, interfaces, approach> · **Open:** <what you may choose; say what you chose>
**Stop when:** the change and its tests are in, the project's checks pass, the branch is pushed and a **draft** PR is open
(`gh pr create --draft`, authenticated as `crew-writer` through `GH_TOKEN`; leave it a draft, the orchestrator marks it
ready) with a body that says: what changed, the checks run with counts, choices you
made where the brief left them open, and risks. The body also carries one line `Tests: <paths>`: the test folders or specs CI
should run on top of its automatic choice, for the areas this change puts at risk, or `Tests: none beyond the automatic ones`. It can only add tests. Stop and report BLOCKED if the brief's premise is false or the change needs a decision.
**Report:** `Status:` line; `Conflicts with the brief` if any; files changed (one line each); `Size:` actual changed lines; checks run with counts;
what you did not check, said plainly; `Lesson candidate:` if you have one.
