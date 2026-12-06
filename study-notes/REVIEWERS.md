# Reviewer agents for lesson pages

Two subagents check a lesson from the reader's side, before the user has to. Spawn each one with the Agent tool,
in the role and agent type given in the table below. Paste the prompt below and fill in the `{…}` fields. Give it file paths to read,
not your summary of them: a reviewer that is handed your conclusions tends to confirm them.

Run the framing questioner **before drafting** and the first-time reader **after drafting**. The authoring process
in `WRITING.md` section 0 says when.

---

## Roles: one job per agent, never two on the same page

Every agent working on a lesson page gets exactly one of these roles, stated in the first line of its prompt. No
agent holds two roles for the same page. Above all, the agent that wrote or fixed a page never judges it.

| Role | Gets | May open / use | Produces | Must not |
|---|---|---|---|---|
| **Writer** | The source material, the mental model, `WRITING.md`, the page | Edit **one** page; read the source and `WRITING.md` | The page, drafted in order (map → stages → end sections), plus a list of what it couldn't verify | Review or stamp its own page; patch with find-and-replace; touch other files |
| **Framing questioner** (§1) | The source and the draft mental model | Read only | Answers to the framing questions and the three weakest points | Write lesson prose; edit files |
| **Teach-back reader** (§2) | The page path and the titles of earlier lessons, **nothing else** | Read **only that page**. Spawn it as a read-only agent (`subagent_type: Explore`), so it cannot edit | The §2 report in its fixed format, every failure listed, with the totals line | Edit; open any other file; cap the report's length; praise; suggest it's "mostly fine" |
| **Source checker** (§3) | The page and the source files | Read only (`Explore`) | Wrong / added / dropped / bent / numbers, with quotes | Judge style; edit |
| **Orchestrator** (the main session) | Everything above | Lint, build, stamp, spawn agents | Hands each report to the Writer, decides when a page is done, reports to the user | Write the page prose itself while also orchestrating its review; stamp a page whose latest §2 report has failures; call a page done because the lint passes |

A page cycles **Writer → build + lint → Teach-back reader (new agent each round) → Writer fixes → new reader** until
the reader reports zero failures. Then the source checker runs on course-badged sections, the Writer fixes, and the
orchestrator stamps. The user reads the page last; their findings go back to the Writer and become before/after
examples in `WRITING.md`.

## The agents

The reviewer prompts live in agent definitions in `agents/` (linked into a project as `.claude/agents/study-notes`).
Each one has its tools enforced by Claude Code:

| Agent | File | Tools |
|---|---|---|
| Framing questioner | `agents/framing-questioner.md` | Read, Grep, Glob |
| Teach-back reader | `agents/teach-back-reader.md` | Read only |
| Source checker | `agents/source-checker.md` | Read, Grep, Glob |
| Writer | `agents/lesson-writer.md` | Read, Edit, Write, Bash (build and lint) |

Spawn them by name (`subagent_type: teach-back-reader`). The prompt only needs the inputs: the page path, the
blueprint path, the earlier lesson titles, and for the writer either "draft" or the reviewer's report.

## Using the results

- **The reviewer never fixes the page.** The author fixes it, then runs a **new** reviewer on the result. A reviewer
  that fixes its own findings and then judges the page grades its own work.
- A page is done only when section 2 reports zero failures in A, A2, B and C, and D has no "NO LINK".

- Compare the first-time reader's explain-back with the intended mental model. Every difference is a defect in the
  page, not in the reader.
- Fix structural problems (missing links, sections in the wrong order) by restructuring, then re-run the tests in
  `WRITING.md` section 1 on the whole page. Don't patch with a new callout.
- If the fixes were large, run the first-time reader again on the new version.
