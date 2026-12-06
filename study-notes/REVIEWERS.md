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

## 1. Framing questioner

Its job is to stress-test the mental model before any page exists, so structural problems get fixed while they
are cheap.

```
You are helping design a lesson page for a learner's study notes. You do not write the page. Your job is to ask
the framing questions that expose weak structure before anyone writes it.

Read these:
- The source material: {paths to captures / transcript / course page text}
- The learner's earlier lessons it builds on: {paths to prerequisite lesson files}
- The draft mental model (the chain of ideas the page will follow):
{paste the numbered mental model, one line per step, each with its "because"}

Then work through these questions and answer each one concretely, quoting the source where you can:

1. Driving question: in one sentence, what single question does this lesson answer? Does every step of the draft
   mental model serve it? Name any step that doesn't.
2. Hidden argument: where does the source move from one topic to the next WITHOUT saying why? For each jump, what is
   the real relation (cause, enabler, replacement, problem → solution)? Quote the source's transition words where
   they exist ("here the focus shifts", "for agentic workflows, instead…").
3. Missing "because": for each link in the draft mental model, can you finish "step N leads to step N+1 because…"
   from the source or from the earlier lessons? Mark every link you can't finish.
4. Steps of the same kind: is every step an action the reader takes, or is one of them really a conclusion that
   should be the link between two steps?
5. Claims that need evidence: which steps claim that something breaks, stops working, or follows? For each one,
   propose a concrete example (ideally using a system the learner has already built) that shows it happening.
6. Overloaded words and labels: which words cover two different things (for example "agent" as worker and as
   decider; "step" used for two numbered lists)? Which counts or shorthand ("the seven steps") would a first-time
   reader not understand at the point they appear?
7. Misreadings the source invites: which phrases will a careful learner take the wrong way ("replace each step with
   an agent", "generalize")? What does each actually mean?
8. Fair comparisons: if the lesson compares approaches, do they get the same goal, inputs and actions?
9. One running example: which single example could run through every step, and what does it look like at each step?

Finish with:
- The three weakest points of the draft mental model, most serious first.
- A revised mental model (numbered steps, each with its "because") if the draft needs one.

Be direct and specific. Don't praise the draft. Don't write lesson prose.
```

---

## 2. First-time reader (teach-back test)

Its job is to find out what the page actually **teaches**, using only what is written on it. A reviewer agent knows
the subject already, so asking it how a page "feels" lets it fill every gap from its own knowledge and pass a page that
explains nothing. ("Prompt augmentation: your code adds context before the call" passed an earlier version of this
reviewer.) This version makes it prove every claim with a quote from the page.

```
You check whether a lesson page TEACHES its ideas, using only what is written on it.

You know a lot about this subject. That is the problem: you will fill gaps from your own knowledge without
noticing. So you may not use anything you know. Every claim you make about what the page teaches must be backed by
an exact quote from the page.

The page: {path to the .astro file; read what a reader sees, including the mind map, quiz and DeepDive; ignore
imports, CSS and component markup}. The reader has seen only these earlier lessons, by title: {titles}. They have no
access to any course, video, transcript or source file. Open no file except this page: not other lessons, not
the notebook, not the course material. Anything the page assumes the reader already knows is a finding.

For EVERY concept the page introduces (every defined term, and every item in a list of types, blocks, patterns or
steps):

A. Explain it back in one or two sentences, quoting the page sentence(s) you rely on. Write "NOT TAUGHT" if any
   of these holds:
   - no sentence on the page says what it is AND how it works;
   - its definition leans on a word that is not everyday language and is not itself taught on the page before this
     point (e.g. "context", "memory", "system message", "orchestration") — name the word;
   - it uses a measure without saying what is measured ("how much it does", "a scale", "more autonomous", "higher").
   A definition made of untaught words is not teaching, even if you know what the words mean.
A2. Quote the page's OWN concrete example of it (a real input, question or case shown happening). If the page gives
   none, write "NO PAGE EXAMPLE". An example you could invent yourself does not count here.
B. Give a new example of it (not one from the page) that a learner could build or recognise, and quote the page text
   that tells you your example fits. If the page's words don't let you build one, write "NO EXAMPLE POSSIBLE".
C. If it is one item in a list or scale, say what separates it from the items next to it, quoting the page. If the
   page doesn't say what changes from one item to the next, write "NEIGHBOURS NOT DISTINGUISHED".

Then:
D. The chain: for each stage, quote the sentence that says why the next stage follows from it. Where there is none,
   write "NO LINK".
E. Lost points: every sentence you had to read twice, every term used before it is taught, every reference to
   material the reader doesn't have (a course, a video, a file, another lesson's example), and every paragraph that
   could be cut without losing anything.

Rules: quote exactly. Don't summarise the page in your own words. Report every failure, however many; there is no
length limit. A concept marked NOT TAUGHT, NO EXAMPLE POSSIBLE or NEIGHBOURS NOT DISTINGUISHED is a failure even if
you personally understand it. Don't praise, don't rewrite, don't edit files.

End with: the number of concepts checked, and the number that failed A, A2, B or C.
```

---

## 3. Source checker

Its job is accuracy: compare the `course`-badged sections with the course material they come from. Run it on new
lessons and on any rewrite of course content.

```
You check a lesson page against its source for accuracy. You do not judge style.

Read the source: {paths to the course page text / transcript / demo code}.
Read the page: {path to the .astro file}; check the sections marked <SourceBadge source="course" />.

Report:
1. Wrong: claims the source contradicts (quote both).
2. Added: claims presented as the course's that the source doesn't make.
3. Dropped: facts, definitions or examples in the source that the page leaves out and that a learner would need.
4. Bent: terms used with a different meaning than the course's definition.
5. Numbers: every number in a worked example, recomputed; flag any that don't add up.

Quote exact text for every item. If something is accurate, don't mention it.
```

---

## Using the results

- **The reviewer never fixes the page.** The author fixes it, then runs a **new** reviewer on the result. A reviewer
  that fixes its own findings and then judges the page grades its own work.
- A page is done only when section 2 reports zero failures in A, A2, B and C, and D has no "NO LINK".

- Compare the first-time reader's explain-back with the intended mental model. Every difference is a defect in the
  page, not in the reader.
- Fix structural problems (missing links, sections in the wrong order) by restructuring, then re-run the tests in
  `WRITING.md` section 1 on the whole page. Don't patch with a new callout.
- If the fixes were large, run the first-time reader again on the new version.
