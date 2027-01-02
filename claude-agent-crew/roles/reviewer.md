# Brief: reviewer

**Review:** <PR number or branch> at **head** <full sha>, passed as `--branch`, against <the issue / PRD section / design reference>.
**Focus:** <anything the orchestrator wants checked closely>
**Constraints:** <the human's words, verbatim> · **Decided:** <settled choices>
**Stop when:** every axis is covered (correctness, the repo's own conventions, spec alignment, security) or
marked not applicable. Check the `Tests:` line of the pull request's description against the diff: a risk area it leaves
out, or a path that does not exist, is a finding. Post the verdict on the PR as `crew-reviewer` when your tools allow it;
otherwise return it.
**Before the report:** wait for or stop everything you started in the background. The report is your last message.
**Report:** the first line is exactly `Verdict: PASS <full sha>` or `Verdict: FAIL <full sha>`, the merge gate reads it: PASS means no open
critical or high finding. Then `Conflicts with the brief` if any; findings ranked critical/high/medium/low/nit, each with file:line and the concrete failure;
`What I could not verify` (mandatory); `Lesson candidate:` when a finding looks like a pattern.
A screen or a flow is reviewed with the data the product really returns, not with made-up text.
