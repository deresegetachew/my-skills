---
name: requirements-flows
description: Write a product's user journeys first (every kind of person, numbered steps), then define or review its requirements as flows: who does what, every system it touches, and every way each step can go wrong. Interview the owner with targeted questions until each journey's cases and edge cases are known, then publish one commentable page with side navigation, a sequence diagram with numbered steps per flow, a decision flow, and a table of cases per step (what happens now, handled / gap / question, code reference, fix). Then keep both pages current: file every gap as an issue, highs first, and retest the journey steps when a fix merges. Use when starting QA or end-to-end testing of a product, when defining a new feature or journey, before building something with money, email, queues or third parties in it, when the owner asks for sequence diagrams or flows to review, or when bugs keep coming from cases nobody listed.
---

# Requirements as flows

A requirement is not done until each step of its flow has been asked "and what if this fails?". Lists of user stories hide
that question; a sequence diagram with numbered arrows makes it unavoidable, because every arrow is a place where
something can fail, repeat, arrive late or arrive out of order.

The output is one page the owner reads and comments on:
- side navigation by area, then one section per flow;
- per flow: who, what starts it, the journey steps it covers, a sequence diagram (`autonumber`), an optional decision
  flow, and a cases table keyed to the arrow numbers;
- each case is **handled** (cite the code and the test), a **gap** (nothing handles it; give the smallest fix), or a
  **question** (the owner decides, or it couldn't be verified);
- a review column (Agree / Wrong / Ask + note) saved to the page's shared store, plus the page's own comments.

## The method, in order

1. **Journeys first.** Before any flow or test, write the journeys document (one file in the repo, merged by the owner):
   - every kind of person who meets the product, numbered (P1…), with who they are and what they want. Include the
     lost or curious visitor with no account, the one whose payment failed, the one who left, the one who wants their
     data gone, the customer's customer, support staff and admin;
   - per person, their journeys (J1…), each a list of numbered steps (J3.4 = journey 3, step 4): what they do, what
     they see, which email arrives. Mark the unhappy steps (wrong code, failed payment, bad file) as such;
   - each step's status: built, in PR #n, not built (issue #n), or later.
   The step ids are shared by everything after: flows cite them, tests are named by them, the owner tests by hand
   from them.
2. **Flows per journey.** One flow per trigger-to-done path, each listing the journey steps it covers. Interview or
   read the code (below), then ask every arrow the failure questions.
3. **Two pages, cross-linked.** The journeys page (people, journeys, steps, a pass / fail / blocked result per step,
   and for each step the flows behind it) and the flows page (below). Each step links to its flows and each flow to
   its steps. Publish both as artifacts with shared review marks.
4. **Gaps become issues, highs first.** Triage each gap: high = money wrong, data lost or leaked, a person stuck with
   no way out; medium = wrong but recoverable; low = rough edge. One issue per gap (or per tight cluster), its number
   and severity written back into the case. Fix the highs before new features. Questions go to the owner with a
   proposed answer; the answer becomes a rule in the case.
5. **Test the journeys as a person.** Run the steps on a real build (staging or local), in a real browser, phone and
   desktop sizes, happy and unhappy paths. Split the journeys into small groups, one tester agent each, with the
   numbered checklist; each reports pass / fail / blocked per step with evidence (screenshot, URL). Re-check every
   fail yourself before filing it: tester agents report false failures.
6. **Each fix: test first, review, retest.** The fix's test fails before the fix. A fresh reviewer (security reviewer
   for money, auth, erasure, tenancy) reads the diff. When it merges, mark the case handled with the test's name,
   retest the journey steps it touches and write the result with the date.
7. **Keep both pages current.** Stale results hide real progress and real gaps. Rebuild and republish the same URLs
   whenever a case or step result changes; never let a result older than the last fix stand.

## Two modes

**Define (no code yet).** The owner describes a feature. You interview, then write the flows as the design. Every case is
a question or a decided rule; nothing is "handled" yet. The page becomes the spec the builders and test writers use.

**Review (code exists).** Read the code, draw what it really does, and list cases with file:line. The owner reviews and
finds what you missed. Gaps become issues.

Most work mixes both: review what is built, define what is planned, on the same page.

## Interview: how to ask

Ask in rounds of 3–5 questions, each one concrete, each with your proposed answer so the owner can just say yes.
Never ask for a quality bar or "anything else?". Stop asking when a round brings no new case.

Round 1, the shape:
- Who are all the people? (Include the one who never signed up, the one who left, the one on the other side: the
  customer's customer, support staff, admin.)
- What starts the flow, and what is "done" for each person?
- Which systems does it touch? (Your apps, database, queue, outbox, cache/edge, payment provider, email, storage, models.)
- What must never happen? (Money taken twice, an email lost, a safety text changed, one tenant seeing another's data.)

Round 2, per arrow, the failure questions (keep the ones that are real for that arrow):
- It fails, it times out, it succeeds but the reply is lost.
- It is sent twice (double click, retry, provider redelivery). Is the receiver idempotent, and on what key?
- Messages arrive out of order. What decides the order: a timestamp (what precision?), a version, or re-reading the source?
- The process crashes right after a side effect and before recording it (or the reverse). Is the effect in the same
  transaction as the state change (outbox), or can one happen without the other?
- The person leaves, presses Back, refreshes, opens two tabs, comes back days later, on another device.
- Input is wrong, expired, reused, huge, empty, in another language or script.
- The ids belong to another account (tenancy). The person's role doesn't allow it.
- Rate limits, quotas, daily limits; what the person sees when they hit one.
- Offline, slow network, the third party is down.
- Something was changed outside our system (in the provider's dashboard, by support, by hand in the database).

Round 3, lifecycle and money:
- Every state the main object can be in, and every transition. Draw it as a flowchart. Are there states with no exit?
- Every message the person receives (email, banner, page). For each: what triggers it, can it be lost, can it be sent twice,
  is it re-checked before sending (the state may have changed since it was queued)?
- Money: what is charged, refunded, disputed, prorated, retried; what happens on a card that needs authentication;
  what the person can see and download afterwards.
- What the support person and the admin need to see to fix a stuck case, and the runbook step.

Round 4, what is decided: read back each question-status case with your proposed rule; the owner says yes or changes it.

## Writing the flows

- One flow per trigger-to-done path. Split when a branch has its own trigger (a webhook, a timer, a retry job).
- Mermaid `sequenceDiagram` with `autonumber`. Keep message text short and free of `;`, quotes, `()` and `{}`.
  Use `alt`/`opt`/`par` for branches. Real participant names (the app, API, database, queue, provider), not "system".
- The cases table is the point. 6–15 cases per flow. Each case names the arrow number. "Now" says what really happens,
  verified in code (cite `file:line`) in review mode, or the decided rule in define mode.
- Mark a gap only when you can say the concrete bad outcome (a lost email, a stuck state, a double charge, a leak).
- Put planned-but-not-built flows on the page too, with their cases as questions: that is where the edge cases are cheapest.
- Big codebases: send one research agent per area with the schema in `references/flow-schema.md`, each writing a JSON
  file; you check a sample of their citations, then build the page. Agents are cheaper on a mid-size model.

## The page

`assets/build.ts` turns every `*.json` flow file in a folder into one HTML page (run with `bun build.ts "<title>"`;
set `ISSUES_URL` to link the issue numbers and `JOURNEYS_URL` to link each journey step to the journeys page).
Each flow shows its gap and question counts in the side navigation; the page header totals them.
Publish it as an artifact with the `db` and `user` capabilities so review marks are shared; the page's own comments work
without any setup. Mermaid renders natively in artifacts. Read the marks back (the artifact's `marks` collection), turn
each Wrong/Ask into a fix in the flows and each confirmed gap into an issue, and republish to the same URL.

## After every merge: the follow-up sweep

Step 7 only happens if something reminds you. `assets/followup.ts` lists every open item on the pages (a gap or
question case, a failing, blocked or open step) whose linked issue has closed or whose linked pull request has merged:

    bun assets/followup.ts --repo owner/name [--since 2026-12-01] [--check] flows.html journey-results.json

It reads the built flows page, flow JSON files and a journeys results export (any JSON with a status and an issue
number or link). A bare `#n` in an open row is read as an issue of that repo, so write other numbers without the
`#` ("step 3", not "step #3"). For each line: re-check the case in the code on main, retest the journey steps, write the result
with the date and republish. "not planned" means the item stays open with a new issue.

Run it automatically in two places:
- **A Claude Code hook.** `assets/followup-hook.ts` is a PostToolUse hook on Bash: after a merge (`gh pr merge` without `--auto`, or `gh api` on a pulls/N/merge path) it runs the
  sweep for every configured repo and hands the list back to Claude as context. Add it to `~/.claude/settings.json` under
  `hooks.PostToolUse`, matcher `Bash`, command `bun <skill folder>/assets/followup-hook.ts`, timeout 120. List the
  pages in `~/.claude/requirements-flows.json`: `[{"repo": "owner/name", "files": ["/abs/path/flows.html"]}]`. Keep
  the page sources in a lasting folder, not a temp one.
- **Every loop tick.** A merge by auto-merge or by someone else doesn't pass through the hook, so a long-running
  session also runs the sweep with `--check` on each wakeup.

## Done when

- every kind of person has journeys with numbered steps, and every step has a result no older than the last fix
  that touched it;

- every person and trigger the owner named has a flow;
- every arrow has been asked the failure questions, and each real case has a status;
- no question is left without the owner's answer or an issue;
- every gap has an issue, and every handled case cites a test (a case without a test is a gap in the tests).
