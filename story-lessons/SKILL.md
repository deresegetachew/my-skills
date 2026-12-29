---
name: story-lessons
description: Turn study notes or a topic into an audio storybook that teaches by story (characters, choices, a mock laptop, hand sketches, a notebook with a mind map, optional voices, pictures and runnable TypeScript), bootstrapped from a working template. Use when the user asks for "a story about X", a story lesson, to turn a note into a story or "something like the storybook", or to add a chapter to one.
---

# Story lessons

One person with a real problem. Each concept appears because the story just hit a wall that needs it, so the reader
can retrace the concepts by retracing the story. Check every addition against that.

The template in `assets/story/` is the starting point: keep its look and layout, and change what this story needs.
How to write the script, the tags and the config is in [REFERENCE.md](REFERENCE.md); read it before writing.

## 1. Interview first

Read any notes the user points at, then ask with AskUserQuestion (two rounds of up to four). Skip what they have
already answered. Offer a suggestion with each question.

1. **Source**: which notes or topic, and what should a reader be able to explain afterwards?
2. **Premise and audience**: who listens, and what everyday job does the story sit in? Offer two or three jobs.
3. **Characters**: who tells it, who has the problem, who mentors. Does the author appear, and if so what may be
   said about them, with which picture? Never write biography they have not given.
4. **Voices**: none (lines are read on screen), or Gemini through Vertex AI, which needs their own Google Cloud
   project and costs money.
5. **Pictures**: none, or which style?
6. **Code**: a runnable TypeScript track beside the story, or none?
7. **Publishing**: only on their machine, or where (any static host serves `dist/`)? Public or private?

## 2. Bootstrap

```bash
<this skill>/assets/new-story.sh <new-dir> [--no-code]
cd <new-dir> && npm install && npm run check && npm start   # PORT=8123 npm start if 8000 is taken
```

It builds and plays at once, with no keys, pictures or voices. The starter story ("The Busy Bench") shows each
feature once: use it as the example of the syntax, then replace all of it, in `story.txt` and `story.config.json`
together. Delete the config blocks and chapters the story does not use (no `about` chapter, no author button).

## 3. One scene, then stop

List the concepts in the order one problem forces them, and agree the premise. Then write **one scene** (a few lines,
the failure, one choice, the note), build it, and let the user play it. Record it if there are voices. Change what
they say before writing the rest. Do not build ten first.

## 4. What you may change

| File | Controls | Change freely? |
|---|---|---|
| `story.txt` | words, choices, order, which screen each line uses | yes, this is the work |
| `story.config.json` | names, voices, colours, labels, books, recaps, drawings, tables, mind map, links, sounds | yes |
| `art-style.json`, `art-scenes.txt` | picture style and scenes | yes |
| `code/` | the TypeScript the story teaches | yes |
| `index.html` | colours, moods, layout | small edits; keep the layout |
| `player.js` | how screens work | only for a new kind of screen; nothing story-specific goes in it |
| `pack.py`, `check-story.mjs`, `record.py`, CI | build, checks, voices | only to fix or extend |

Anything that is one story's (a name, label, colour, cue) belongs in the config. If it has to go into `player.js`,
add a config key for it and list it in REFERENCE.md.

## The shape of each part

A moment between people → the failure, shown → "what would you try?" (two wrong, one right; a wrong one plays out and
returns) → the fix, shown → a notebook note in plain words → a hook that forces the next part. A book ends with a
goodbye, a **looking back** chapter (the mentor asks, the narrator retells it from memory over the sketches, with
think pauses) and a recap card: it can, it will not.

## Writing rules

- People talk like people: hello first, then the request. No lesson speeches, no invented labels.
- One concept per part. Name the technical term after the reader has seen the thing work.
- Every fact a character or machine states must be right: prices, dates, what a model could plausibly say.
- A loop needs a result that changes the next step. A single tool call is not a loop.
- Say which replies are scripted. Do not present them as real model output.
- Explain big concepts as a conversation with the mentor, not as the narrator talking to themselves.
- Read for who-is-who and pronoun slips after every rewrite.
- A job everyone knows, where nobody is replaced, that can grow to every concept (a small hotel worked; a lost
  property desk did not).

## The code behind the story

Build it on the patterns already in the learner's own notes (their state machine, tool helper, memory, routing), not
on new ones. Read those files first. It must run without a key, on example replies written beside each call. After
that, run it once with a real model if the user has a key: the stand-in cannot show a safety rule the model can talk
its way around.

## Before publishing

1. A fresh agent reads the whole script as a first-time listener (jumps, things used before they are introduced,
   contradictions). Then one story-editor pass (stakes, a thread that runs through, characters who change) and one
   accuracy pass against the source notes. Cut as well as add: taking every finding makes a lecture.
2. Play every choice once, and check at phone width that nothing sits under the buttons.
3. Check `dist/` for anything private: names, photos, addresses, keys, project ids. Publishing is the user's call.
4. Never publish a person's email or contact details unasked. Characters are original: never a copy of another
   work's, and never a real person without their yes.

## Keep the alternatives

People compare before choosing. While deciding on a look or cover, keep each version (in `experiments/NN-name/`) and
show them side by side; remove the choosers from the published page. Offer one edition of a story: two confused the
listener.
