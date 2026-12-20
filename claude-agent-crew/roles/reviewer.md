# Brief: reviewer

**Review:** <PR number or branch>, against <the issue / PRD section / design reference>.
**Focus:** <anything the orchestrator wants checked closely>
**Constraints:** <the human's words, verbatim> · **Decided:** <settled choices>
**Stop when:** every axis is covered (correctness, the repo's own conventions, spec alignment, security) or
marked not applicable. Post the verdict on the PR as `crew-reviewer` when your tools allow it; otherwise return it.
**Report:** `Status:` line; `Conflicts with the brief` if any; `Verdict:`; findings ranked critical/high/medium/low/nit, each with file:line and the concrete failure;
`What I could not verify` (mandatory); `Lesson candidate:` when a finding looks like a pattern.
A screen or a flow is reviewed with the data the product really returns, not with made-up text.
