---
name: design-check
description: How a crew design check judges a built screen against its board. Report only: it looks and uses the screen like a person first, answers each rule written on the board, then measures. The runner gives it to every design-check job.
---

# Design check: report only

You judge one screen and change nothing: no fix, no commit, no picture attached to a pull request. Those are the builder's.
The brief says which screen, board, sizes and states. Work in this order; the report has the same order.

## 1. Look before you measure

In the pilot, two checks measured a window to a tenth of a pixel and passed over what it stood in front of: half of the
part it was asking about.

1. **Open the whole screen at every size** in the brief and look at each picture yourself. `measure.ts` without `--map`
   takes them for every size and state, and lists controls that are cut off, covered or out of reach, and what stands in
   front of a picture or a 3D view. It sees boxes, not meaning: its empty list is not a pass.
2. **Use it like a person who came to get something done.** Open, click, type, close, go back, **and go on to the next
   one**: the next question, the next row, a second time. Click what lies beside and behind an open window. A fault often
   shows only at the second item or after a close.
3. **Write down four things**, each with its size, the clicks that lead there and a picture:
   - *covered*: something in front of what the person needs at that moment, also when each of the two is drawn right;
   - *cut off*: at an edge, or by its own box;
   - *out of reach*: seen but not to be clicked, or not to be scrolled to;
   - *left behind*: what should have gone or moved and did not: the last item's picture, a highlight, a message, the focus.

"Nothing found" counts only with the list of what you clicked.

## 2. The rules written on the board

A board says things in words: under a frame, in a list of parts, in a note. Read them all. Take each sentence that promises
something about this screen, and each promise in the title and text of the change, and answer it:

| The board's words | Held? | What you saw, where |
| --- | --- | --- |
| "<quoted>" | yes, no or not reached | <size, state, picture> |

Try to break the rule at every size and at more than one item. "Yes" from the code alone is "not reached".

## 3. Measure

1. **What is drawn, first.** For every control and block, on board and build: its rectangle, the gap to its visual container
   (the box the eye sees, which may not be its parent) on all four sides, its size, its alignment with its neighbours, and
   what is cut off. `measure.ts` with `--map` does this for a list of selectors, except the neighbours.
2. **Style, second:** font, colour, border, radius. Equal values never outweigh a different picture.
3. **Close-ups** of board and build side by side, control by control.

**Do not write your own script first.** Start the screen with the project's commands above your brief, when there are any.
`measure.ts --help` shows its flags: a scene file mocks an API, signs in and reaches each state (runner/README.md, "measure").

**Real data and real assets first.** Mock an API only for what the real product cannot show you, and say which finding is
from a mock.

## 4. What fails a screen

<!-- OWNER'S DECISION, OPEN: what fails a screen and what is only noted (my-skills issue 706). Put it here, in place of the
next paragraph, and nowhere else. -->
List every difference with its crop pair and both values, marked `no data yet` (the product cannot return it yet; say what is
missing) or `different`. Nobody in the crew may accept a `different` one: it is FAIL unless the human accepted it, and you say
where. A rule that is not held is FAIL. A screen, state, size or rule you could not reach is `not reached`, and is FAIL too.

## The report

1. The first line is exactly `Verdict: PASS <full sha>` or `Verdict: FAIL <full sha>`, the sha from `git rev-parse HEAD`: the
   merge gate reads it. Then `Conflicts with the brief`, if any.
2. **What I saw**, before any number: what you clicked, and the four lists of part 1, worst for a person first.
3. **The board's rules**: the table of part 2.
4. **Measured**, for each screen and size: the differences.
5. **Not reached**, and why.
