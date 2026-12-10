# Writing lesson prose

**Voice & reader:** Write like a thoughtful senior engineer explaining a concept over coffee to a smart peer who is new to this topic—warm, direct, zero hype, zero condescension. The reader is reading top to bottom for the first time, building understanding one paragraph at a time.

---

## 1. Voice exemplar (match this rhythm and density)

Notice how this sample starts where the reader is, chains each sentence from what came right before it, explains *why* without over-elaborating, and stops the moment the point lands:

> Instead of listing cases in `if`/`else` statements, you can hand the user's raw text straight to a Large Language Model (LLM) and return whatever it generates. Because the model learned language patterns and general facts during training, a greeting, a joke, and a trivia question all get sensible answers—with zero special-case rules and no `"hi"`-in-`"this"` bug.
>
> That flexibility comes with a tradeoff. An LLM picks words probabilistically rather than following a fixed code branch, so asking the exact same question twice can come back worded slightly differently. You gain adaptability, but you give up exact repeatability and pay for a model call each time.
>
> Look at the two weather queries, though. The model's knowledge froze when its training ended, so today's forecast was never in it. Asked *"Is it going to rain this weekend?"*, it can only admit it doesn't know—or invent a forecast that sounds plausible but has nothing behind it. To answer truthfully, the model needs a way to fetch live data.

*(Swap this excerpt anytime with a passage from your own notes whose voice you love.)*

---

## 2. How to think while writing

### The Blindfold Rule (build incrementally, never omnisciently)
You have read the whole course, repo, and later lessons; **the reader has not.** At any sentence `N`, treat everything below line `N` and every future lesson as not existing yet.
- **Start from the problem, not the finish line.** Introduce one new idea at a time: try the obvious approach → let it hit a wall → introduce the next idea as the fix.
- **Catch the reader's "wait, why?" micro-questions.** Pause after each paragraph as a newcomer. If a detail raises a question (*why did `"hi"` match `"this"`? why do outputs vary? how does a text model run Python?*), answer it right there in 1–2 plain sentences—or explicitly bracket it (*"we'll build how that works in a later lesson"*).
- **Show the mechanism right where you discuss it.** When explaining how code behaves or breaks, put the 5–12 line `CodeBlock` excerpt right there, even if the full runnable notebook lives at the bottom.
- **Stand completely on your own** (including inside tables and collapsibles). Restate any needed idea from an earlier lesson in plain words instead of citing lesson numbers (`1.2's`), nicknames (`v2`, `P2`, `the demo`), or class/tool names from another project without setting them up. State facts directly rather than writing *"the course says"* or *"the video shows"*—`<SourceBadge />` handles attribution.

### Plan the hierarchy as a tree first
Before drafting prose, outline the lesson as a **nested concept tree** ordered strictly by cause and effect—never a flat stack of sibling `<h2>`s or definitions before motivation:

```text
h2: 1. The problem: answering any user query
h2: 2. Three ways to build the function
  h3: 2.1 Hand-written rules (deterministic)
  h3: 2.2 An LLM-powered function
  h3: 2.3 An LLM with tools (the first agentic workflow)
h2: 3. Why the tool makes it an agent
h2: 4. Choosing the right design
```

- **`<h2>`** = 3–5 major conceptual pillars. **`<h3>`** = variants or sub-ideas nested under their parent. Keep headings concise and scannable—name the concept rather than listing every sub-item inside the heading (*"The five parts of an agent"*, not *"Five parts: persona, knowledge, prompting strategy, execution and tools, interaction"*).
- **Cause before labels:** let the reader feel the limit before naming the solution or formal definition. Explain what something does, then give its name (and spell out acronyms on first use).
- **Never open with a course-wide taxonomy** whose terms haven't been earned yet.

---

## 3. Craft habits for readable, unbroken prose

- **Chain sentences *Given → New*.** Start each sentence by picking up something the reader *just* saw, and end it with the one new idea it adds. That keeps thoughts connected without filler transitions.
- **Follow one tight arc per idea: Concrete → Mechanism → Consequence.** Show one concrete case, give one clear sentence explaining *why* it happens, state what breaks or follows, and stop—trust the reader.
- **Cut throat-clearing, never cut causality.** Delete filler, recap openers (*"Now that we've seen..."*), and closing importance tags (*"That distinction matters."*), but keep the causal hinges (*"because training data is frozen"*) that make the thought click.
- **Write natural 2–4 sentence paragraphs** with varied sentence rhythm and active voice (*"your code calls the tool"*). Prefer plain words over AI clichés (*use* instead of *leverage*; name the concrete property instead of *robust* or *crucial*). Keep emoji to Mermaid diagram nodes only.

---

## 4. Page flow and component roles

Give every Astro component a distinct job so each layer deepens understanding instead of repeating the same summary:

1. **Mental model (`<h2 id="mental-model">`)** — A 15–30 second plain-English roadmap: one sentence for the problem, then 3–5 stepping stones using only concepts a newcomer already understands.
2. **Concrete running example** — One set of test cases near the top, annotated by *what makes each case hard*, carried fairly through every design.
3. **Body (`<h2>` / `<h3>`)** — Prose carries the reasoning; short `CodeBlock` excerpts ground code behavior; tables compare 2+ properties across items; `LessonDiagram` shows flow with a 1-line reading guide (and renders any Mermaid shown as code); `LessonCallout` highlights one formal definition or a 3–4 line `Remember` box; `LessonCollapsible` tucks away optional side nuance. Avoid stacking prose + diagram + table for the exact same list when two already make it clear.
4. **Closing synthesis** — Practical decision rule (*when to use which design*, including where simpler approaches still win).
5. **Try it yourself (`NotebookView`)** — 1–2 sentences on what to watch for when running the notebook, without re-narrating the lesson.
6. **Required end-of-page sections:**
   - **`LessonChecklist`** — 3–5 concrete capabilities matching the lesson's pillars.
   - **`LessonQuiz`** — 3–4 standalone conceptual/applied questions (preserve course quiz questions verbatim when present; never lean on page labels like `Q1` or `v2`).
   - **`DeepDive`** — Real engineering tensions, tradeoffs, and production pitfalls above the body text, with standalone scenarios.
   - **`LessonMindMap`** — Mirrors the exact `<h2>`/`<h3>` concept tree of the page.

*Accuracy:* Keep `course`-badged sections faithful to the source's facts; tag your own bridges and engineering nuance with `<SourceBadge source="mine" />`. Compute real example numbers—never invent them.

---

## 5. Final check before calling a page done

1. **Blindfold read:** Read top to bottom pretending everything below your current line does not exist. Catch any omniscient summary, premature term, or skipped "wait, why?" question.
2. **Voice & flow check:** Read aloud at speaking pace. Does it match the Voice Exemplar—smooth *Given → New* flow, no choppy fragments, no over-elaboration, no repeated summaries across boxes?
3. **Outline check:** Read only `<h2>`/`<h3>` headings and the Mind Map—is the parent → child causal tree obvious?
4. **Build & lint:** `npm run build` and `scripts/lint-lesson.mjs` pass cleanly.
