# Writing lesson prose

Rules for the words on a lesson page: the order of ideas, the sentences, and the final check. Read this before
drafting or rewriting any lesson section. The rules come from four places: the reader's feedback on these notes,
Matt Pocock's writing skills (grounding), Vercel's writing guidelines (sentences, second-read test), and
riekelt's technical-writer skills (banned constructions, rewrite checks).

The reader is learning the material for the first time and reads each page once, top to bottom. They come to these
notes to build a **mental model**: a set of ideas where each one rests on the ones before it. Every rule below
serves that reader, and section 1 is the one that matters most.

## The blueprint: plan the explanation before writing anything

Before any prose, build the lesson's **blueprint**: a hierarchy of its ideas, saved as
`<module>/blueprints/<page-slug>.md`. The page, its Mental model and its mind map all follow it.

- **Level 0 is what the reader already knows**, and nothing else: things everyone knows, or things earlier lessons
  taught (by title). Never start higher.
- **Each level up rests only on the levels below it**, and exists **because the level below hits a limit**. Write
  that limit down, with the example that shows it.
- **Every item has a concrete example**, ideally the same running example throughout.
- **Names come last.** Taxonomies (lists of types, categories, scales) go in a final "Names" level, as labels for
  things the reader has already built. Never open with a list of names and explain them afterwards.

Example (the start of the Agent Building Blocks blueprint):

```
LEVEL 0 · Already known
  An LLM call: text in, text out.   A workflow: steps that run in order.
LEVEL 1 · One call, different inputs
  1.1 Question only → answers from training        e.g. "What does enumerate() do?"
      limit: knows nothing newer than its training
  1.2 + a text you give it → answers from new facts  e.g. library v3 docs
      limit: the text must fit in one call
  ...
NAMES · for what you built
  Building blocks = …   Agent types = …
```

The `framing-questioner` agent reviews the blueprint before drafting. The page is written in blueprint order, and the
`teach-back-reader` agent checks the page against it.

## How to explain: the shape every explanation takes

Before any of the rules below, this is what an explanation looks like. A rule-compliant page can still explain
nothing; this shape is what makes it teach.

1. **Start from one concrete case** the reader can picture: a real question, a real input, real numbers.
2. **Name the one thing that changes** across the items you're about to explain ("who decides what the LLM reads,
   and when").
3. **Show each item happening to that case**: what goes in, who does what, what comes out.
4. **End on the takeaway**: the pattern the items form, in one or two sentences.

A list of definitions that uses words it hasn't explained is not an explanation.

**Before** (passes every lint rule, teaches nothing):

> An agent can be described in two ways. The first is the agent type: how much one agent does with its LLM. Four
> types form a scale:
> - Direct prompting: the prompt goes straight to the LLM.
> - Prompt augmentation: your code adds context before the call, such as a persona, examples or retrieved documents.
> - Dynamic context augmentation: memory and tools update the context during the task.
> - Autonomous agent: the LLM plans and carries out complex tasks.

What's wrong: no case to picture; "how much it does with its LLM" and "a scale" never say what is measured; "context"
and "update the context" are never explained; nothing lets you tell type 2 from type 3 with an example.

**After:**

> Take one question to the code assistant: "What does `enumerate()` do in Python?" An agent can handle it in four
> ways. They differ in one thing: **who decides what the LLM gets to read, and when.**
>
> 1. **Direct prompting.** Your code sends the question as it is. The LLM answers from what it learned in training.
> 2. **Prompt augmentation.** Before the call, your code adds text: a persona ("you are a patient Python tutor"), a
>    few example answers, or docs it looked up. It's still one call, and your code chose everything the LLM reads.
> 3. **Dynamic context augmentation.** The LLM can ask for more while it works. It reads the question, decides it
>    needs the docs, calls a search tool, reads the result, then answers. Now the LLM, not your code, decides what
>    to fetch.
> 4. **Autonomous agent.** The LLM gets a goal instead of a question: "make this script handle CSV files". It writes
>    its own plan, carries out the steps with tools, checks the result, and re-plans when something fails.
>
> Each type hands the LLM more control. In types 1 and 2 your code decides everything before the call. In type 3
> the LLM decides what to fetch, and in type 4 it decides the whole plan.

**Write it yourself, in order.** Don't patch a page sentence by sentence with find-and-replace: a swapped word
("The course orders four types on a scale" → "Four types form a scale") removes the problem the rule names and
leaves the missing explanation in place. When a sentence has to change, reread its paragraph and rewrite the
explanation.

## Non-negotiables: read these first, every time

These come from the reader's corrections. A page that breaks one is not done, however correct its facts are.

1. **Everything stands on its own.** Every heading, sentence, table cell, mind-map line, quiz and DeepDive question
   makes sense to someone who skipped every other lesson. No lesson numbers ("1.2's"), nicknames ("v2", "the demo",
   "P2", "the ACME chain") or coined labels ("answer blocks", "two labels"). Name a thing by what it does; link an
   earlier lesson by its title only as extra reading.
   **Never point at the source either.** The reader may not have the course, its videos or its pages. Don't write
   "the course says/calls/shows", "the course's example", "the video", "the course page", "in the course's words".
   Make the point yourself, with the example on this page: "This is called process-centric modeling", not "The
   course calls this process-centric modeling". If a claim needs a correction, state the correct claim. The
   `SourceBadge` on the heading is the only attribution a section needs.
2. **Headings and mental-model steps say what the section teaches, in plain words.** A newcomer reading only the
   table of contents knows what each section is about. A count always names its noun and what it does: "Four agents
   that answer the user", never "Four answer blocks".
3. **Concrete first.** Say what we're building or asking, with the real example and real numbers, before any
   abstraction.
4. **Brief, like a good human note.** Say each thing once, in the fewest words that keep it clear: a short
   explanation, then the example. Don't restate a table or diagram in prose. Budgets: a mental-model step ≤ 35 words;
   a stage's Question/Answer ≤ 2 sentences; a paragraph ≤ 5 sentences (about 100 words). Before adding a paragraph,
   ask what the reader would lose without it; if nothing, cut it. Side detail goes in a collapsible or nowhere.
5. **Connected flow.** Each paragraph picks up the previous one's point; each stage hands its open question to the
   next.
6. **Accurate.** Course content follows the course's own definitions and facts: no fact added, dropped or bent.
   Your own additions carry the `mine` badge. Numbers in examples are computed, not estimated. If you can't check a
   claim against the source, drop it.
7. **Fair comparisons.** Compared designs get the same goal, inputs, data and rules.
8. **Mermaid shown as code** is followed by its rendered diagram. **Pages describe current content only**, never
   the history of edits.
9. **Done means checked, for every change to page text**, including find-and-replace, one-line fixes and subagent
   output: the lint passes (`npm run lint-lessons -- <file>`), the first-time reader (`REVIEWERS.md` §2) has read
   the changed sections, its findings are fixed, and the page is stamped
   (`node .claude/skills/study-notes/scripts/lesson-hook.mjs stamp <file>`). The project's Stop hook refuses to
   finish until each changed page passes. Never stamp a page the reader hasn't read.
10. **Subagents that write or edit page text** get this file's path in their brief and must follow it. Their output
    goes through the lint and the reader like your own.

## 0. Authoring process

Every new lesson, and every rewrite of a lesson's structure, goes through these stages in order. Don't skip one
because the material looks simple: the problems these stages catch are invisible from the author's side.

0. **Build the blueprint** (see "The blueprint" above), save it, and run the `framing-questioner` agent on it. Fix
   the blueprint until its weakest points are resolved. Everything below follows the blueprint.
1. **Read the source for its argument, not its outline.** Write down the lesson's driving question: the one
   question every section must serve. Mark every place where the source moves to a new topic without saying why.
2. **Draft the mental model** (section 1): numbered steps, each with its "because", plus the running example.
3. **Run the framing questioner** (`REVIEWERS.md` §1) on the source and the draft mental model. Revise the model
   until the three weakest points it names are fixed.
4. **Don't wait for the user's approval of the mental model in chat.** The user reviews the rendered page, not a
   summary of it, and the two reviewer agents cover the checks before that. Ask the user first only when there is a
   real choice to make (which course concept a page belongs to, a new page versus an existing one), as one short
   question.
5. **Draft the page** in the order of the confirmed model, following sections 1–8.
6. **Build, lint, then run the first-time reader** (`REVIEWERS.md` §2, the teach-back test) on the built page. The
   reviewer reports; you fix; a new reviewer checks again until A–C have no failures. Never let a reviewer fix its own
   findings, and never treat "passes the lint" as "readable". Compare its explain-back
   with the confirmed model. Fix every lost point, restructuring where a link is missing. Re-run it if the fixes were
   large. For course material, also run the source checker (`REVIEWERS.md` §3).
7. **Run the final check** (section 9), then hand the page to the user with its URL and a short note on what the
   reviewers found and how it was fixed.

When the user's questions reveal a gap later, treat it as a structural defect: re-check the whole chain (swap,
forward-reference and interruption tests), restructure if needed, and only then answer the specific question.

For small additions to an existing lesson (one new capture, a few paragraphs), stages 1, 2 and 6 still apply:
check where the new material sits in the existing mental model, update the model if it changes, and have the
first-time reader read the changed sections. The same goes for mechanical edits (renames, find-and-replace): they
change sentences, so the reader checks them too.

## 1. Map the mental model first (the core rule)

Before writing anything else, work out the chain of ideas the reader has to climb, step by step. Then put that
chain at the top of the page and build the page in exactly that order.

### Work out the chain yourself

Sources often present topics side by side without saying how they connect. A course may list two modeling methods,
or agent types followed by workflow patterns, as if they were separate. Finding the connection is your job, not the
reader's:

- **Find the relation between each pair of neighboring ideas.** Does one cause the next, enable it, replace it,
  or solve a problem the other creates? "Generalizing the workflow is why the modeling method has to change" is a
  relation. "Next, modeling methods" is not.
- **Write the link as a "because" sentence.** Step N leads to step N+1 because… If you can't finish the sentence,
  the chain has a gap. Find the missing idea, and add it as a `mine`-badged section if the source skipped it.
- **Show every break, shift or "therefore" with an example.** When a step says that something stops working, or
  that something follows, show it happening on a concrete case. "A flowchart can't capture run-time choices" is a
  claim. Three questions that take three different paths through the same assistant is the evidence. The reader
  needs the evidence.
- **Correct misreadings the source invites.** If the source's wording suggests the wrong model ("replace each step
  with an agent", "generalize"), say what it actually means and what it doesn't.
- **Prefer one example that runs through the whole chain.** Use the same system at every step, ideally one the
  reader has built, so each step visibly changes something the reader already knows.

### Put the map on the page

Every lesson starts with a section titled **Mental model**. It must be readable in about 15 seconds:

- The driving question, in one line.
- A numbered list of the steps, 3–6 of them. Each step is a bold name: a short, plain phrase (about 3–9 words) that
  a newcomer understands without the rest of the page ("Errors in one step spread down the chain", "Four agents that
  answer the user"). Never a coined label or a bare count ("Four answer blocks", "Two labels that miss the job").
  Then at most two short sentences
  (about 25 words in total): the idea, and the "so" or "because" that leads to the next step. Never name a step as an
  instruction to the reader ("Read the demo", "Follow the hand-off", "Compare the requests"): it says what to do, not
  what the reader learns. Don't open steps with questions either: the user found that question-led steps lose the short,
  connected summary the map is for.
- A last line, **Short version:**, with the step names chained by arrows ("split → errors spread → plan context →
  check → respond").
- Every item must make sense on its own, because the reader meets the map before anything else on the page. Don't
  refer to other lessons by number or label ("3.1's three parts", "the demo", "P2"); say what the thing is.
- Nothing else. The running example's details, notes on terms and the diagram legend go in a short section after
  it (e.g. "The running example: a code assistant"), or into the stage where they're needed. If a step needs more words
  to make sense, the explanation belongs in its stage.
- Every step is the same kind of thing: an idea the reader adds to the model. A conclusion ("so the model breaks", "so you need X") is never a step of its own. It is the "because" that links
  two steps, and it belongs at the end of the step that produced it.
- Optional: a small diagram of the journey, when it adds something the list doesn't.

Example of one step:

```html
<li><a href="#stage-2"><strong>Errors spread down the chain.</strong></a> A misread figure becomes negative growth,
  then budget advice. <em>So</em> the error has to be caught at the step that made it.</li>
```

The rest of the page follows the map. Each major section matches one step, in the same order. Its heading is
`Stage N · <step name>` with `id="stage-N"`, and each step name in the map links to it. **Each stage opens with the
question it answers and a direct answer**, on separate lines (`<br />` before the Answer), so the reader sees at once
what the stage settles:

```html
<h2 class="lesson-heading" id="stage-2">Stage 2 · Errors spread down the chain</h2>
<p><strong>Question:</strong> <em>What does that dependency cost?</em><br />
  <strong>Answer:</strong> an early mistake passes
  down and grows. A misread figure becomes negative growth, then wrong budget advice.</p>
```

The rest of the stage is the evidence for that answer. The lesson's mind map has the same shape as the map.

### Test the chain before writing

- **Swap test:** if two sections could swap places without breaking anything, they aren't linked. Find the link,
  or admit that one of them is an aside and move it into a collapsible.
- **Forward-reference test:** if a section uses an idea that a later section introduces, reorder.
- **Interruption test:** an aside placed between two linked steps hides their link. Move it after the link, or into
  a collapsible.

### Plan the rest in your working notes

- **Prerequisites:** the concepts the reader already has, from earlier lessons (link them) or general knowledge.
- **New concepts:** every concept the page introduces, in the order the map introduces them.

The same rule applies to explanations in chat: lead with the map, then fill in the steps.

## 2. Ground every concept before using it

A concept is **grounded** when the reader already knew it, or an earlier block on this page explained it. A
sentence that leans on an ungrounded concept loses the reader, even if it contains no jargon.

- Introduce the idea and its name together: say what it is, then name it. Never use a term first and define it
  later.
- Keep a running list of grounded concepts while drafting. Before each block, check that everything it uses is on
  the list.
- If a block needs a concept nothing has grounded, add a grounding block before it. A link to the lesson that
  teaches it is optional further reading, never the grounding itself.
- **Another lesson is never a reference on its own.** "1.2's spectrum", "2.1's legend", "P2", "the course 1
  project", "v2" or a table column of lesson numbers mean nothing to a reader who skipped or forgot that lesson.
  Restate the idea in a clause where it's used, then optionally link the lesson by its **title**. This applies to
  every sentence, table cell, checklist item, mind map line, quiz and DeepDive text.
- A running example carried over from an earlier lesson gets a short section of its own near the top: what it is,
  and why this page uses it. Don't open with a "Before you start" list of earlier lessons' labels.
- Labels you invent (level ②, stage 3, "the swap test") are concepts too. Ground them before the first reference.
- Counts and shorthand are labels too: "the seven process-centric steps" means nothing to a reader who hasn't met
  them. In a summary or a mental model, say what the thing does ("list the tasks, fix their order, write if-then
  rules"), then give its name. Refer back by count only right after the list that defines it.
- Don't let numbered lists collide. When a page has nested numbered things (the lesson's journey, and a method with
  its own steps inside it), give them different words: **stages** for the journey, **steps** for the method. "Step 5"
  must never mean two things on one page.
- When the same word covers two different roles, split it before the reader confuses them. Example: "agents" in a
  fixed workflow are **workers** with one task each; the agent that chooses the steps is the **decider**.
- When several concepts share words (prompt strategy, prompt augmentation, prompt chaining), place them in one
  hierarchy and add a "names that sound alike" table.

## 3. Connect the sections

- Open each major section with a sentence that carries the previous section's subject forward ("Every agent has the
  same five components. What sets agents apart is…"). Do not open with a recap ("Now that we've covered…").
- When the course jumps between ideas without linking them, add the link as a `mine`-badged bridge section, with a
  worked example. The best examples are things the reader has already built.
- Each paragraph must change what the next paragraph can say. Ask of every paragraph: what does it give the reader
  that the previous one didn't? If you cut it, what breaks?
- End a section on its last fact. No closing sentence that explains why the section mattered.
- **The prose flows, paragraph by paragraph.** Each paragraph's first sentence picks up the previous paragraph's
  point, and each stage ends by handing its open question to the next stage. Explain an output after showing it,
  walking through it ("The first plan… To fix that, the second…"), instead of a lead-in fragment before it. The user
  rejected a page whose sections were correct but read as compressed blocks: "there needs to be a connected thought
  flow".
- **Name things, don't count them.** When text refers to parts of a diagram or table ("the first two designs", "the
  third"), name each one and, if position helps, say where it is ("classic automation, top"). A diagram whose boxes
  have no arrows between them can be drawn in any order; pin the order (in Mermaid, `A ~~~ B ~~~ C`).
- **Concrete context everywhere a reader starts.** A mental-model step names the actual case in plain words (whose
  budget, which deadline, what numbers), because the reader meets it before anything else on the page.

## 4. Sentences

- **One claim per sentence.** Aim for about 20 words; split anything over 30.
- **At most one colon per sentence.** Never chain clauses with colons or semicolons ("X: Y, so Z: W"). Write two
  sentences instead.
- **Active voice with a named actor:** "your code fetches the data", not "the data is fetched".
- **Keep the condition with its claim.** "If your code fetches the data before the call, it's augmentation", not
  three short sentences.
- **Avoid staccato.** Three or more short sentences in a row read as choppy; merge them.
- **Keep articles** ("the agent", not "agent"), and avoid noun stacks longer than three words.
- **Second-read test:** read each sentence once at speaking pace. If you have to read it again, rewrite it by
  naming who does what, and what happens.
- **Read-aloud test:** read each paragraph aloud and rewrite what you wouldn't say to a colleague.

## 5. Words

- **One term per concept,** for the whole page and the whole module. Don't rotate synonyms. Use the course's term
  when it has one.
- Plain words: "is", "uses", "has", not "serves as", "leverages", "comprises".
- Spell out acronyms on first use: "retrieval-augmented generation (RAG)".
- A number or a named example beats an adjective: "4 tools", not "several tools"; "the weather API", not "external
  data sources".
- Don't use these patterns:

| Pattern | Example | Instead |
|---|---|---|
| Filler | "essentially", "basically", "note that", "in practice", "just", "really", "very" | Delete |
| Inflated adjectives | crucial, robust, fundamental, seamless, powerful | A number, a named property, or nothing |
| LLM vocabulary | delve, leverage, unlock, pivotal, nuanced, landscape, realm | The plain word |
| Importance announcement | "The key point is", "What matters is", "It's worth noting" | State the point |
| Not-X-but-Y | "This isn't a technical choice, it's an organizational one" | State the positive claim |
| Meaning sentence at the end | "That distinction matters." | Delete; end on the last fact |
| Recap opener or closer | "Now that we've seen…", "Overall…", "In short…" | Carry the subject forward, or end on the last fact |
| Trailing participle | "…, highlighting the need for X" | Delete the tail, or make X its own sentence |
| Easy/simple | "simply call", "it's easy to" | Describe what to do |

## 6. Headings

- A heading tells a newcomer what the section teaches, in plain words, with no coined labels, nicknames or bare
  counts. Test: read the table of contents alone. Would someone who never saw the page know what each section is
  about?

  | Don't | Do |
  |---|---|
  | Four answer blocks | Four agents that answer the user |
  | Two labels that miss the job | Agents named by the job they do |
  | Test the old model on v2 | Test the old model on the any-question assistant |
  | Five components | The five parts every agent has |

- Question headings only for genuine questions the section answers in its first sentence (FAQ-style collapsibles,
  "Does agent-centric mean no flowchart?"). The mental model and quizzes may use questions.
- The first sentence under a heading does not repeat the heading.

## 7. Format follows the content

- **Prose** carries an argument or explanation. **Lists** carry three or more parallel items. **Numbered lists**
  carry ordered steps.
- **Tables** only when items have two or more properties the reader compares across. A two-column table of prose
  is a list.
- **Diagrams** get one sentence before them saying what to look at ("Solid arrows are fixed; dashed arrows are
  what the agent may choose").
- **Mermaid source shown as code** (e.g. to teach the notation) is always followed by the rendered diagram, with the
  same node text, so the reader sees code then picture.
- **Callouts** only for an aside that would derail the main line if it were inline, or for the one rule the reader
  must remember from a section. More than one callout per section usually means the prose is weak.
- **Bold** marks the one phrase the reader must catch in a paragraph, never decoration. Bold-lead bullets
  ("**Term:** description") are fine when the terms are parallel.
- Emoji belong in diagram nodes only, not in prose or as bullet markers.

## 8. Examples and comparisons

- Prefer examples the reader has built (earlier exercises, the course project) over invented ones.
- When comparing approaches, give every variant the same goal, inputs and available actions, and say what differs.
- Keep course content and own notes apart with `SourceBadge` on the heading, never with "the course says" in the text.
  When rewriting course material, don't add or drop a fact.

## 8b. Quiz questions

- Each question tests a link in the mental model ("why does X lead to Y?"), or applies an idea to the running
  example, restated in the question ("A three-step chain has a node called 'Process'; why does that make a wrong
  answer hard to trace?").
- Never ask the reader to recall an example the page gave, or a question whose answer is the only option that
  sounds reasonable.
- Wrong options are real misconceptions a learner could hold, not filler.
- The course's own quiz questions stay, word for word. Write new questions around them.
- **Every quiz and DeepDive question stands on its own.** The reader may open it without the page fresh in mind, so
  restate the system in the question ("A chain reads a quarterly report in three steps: …") instead of naming it
  ("the ACME chain", "the two-intent ticket", "the demo"). The user flagged a DeepDive question that assumed they
  remembered an earlier lesson's example.

## 9. Final check

Run this on every page before calling it done (the lint covers the mechanical part; this list covers the rest):

1. Every concept is grounded before its first use, including invented labels.
2. The page opens with a Mental model section; every link has a "because", every claimed break has an example,
   and the sections follow the map in order (swap, forward-reference and interruption tests pass).
3. Each sentence passes the second-read test; no sentence chains two colons.
4. None of the banned patterns from section 5 remain.
5. Which sentence still sounds like a language model? Rewrite it.
6. When rewriting course material, compare against the source: no fact added or lost.
7. Every quiz question passes section 8b.
8. Read only the headings and the mental model: does each make sense to a newcomer, in plain words?
9. Length: which paragraph could go without the reader losing anything? Cut it.
10. Lint passes, the reader ran on the changed text, its findings are fixed, the page is stamped.
