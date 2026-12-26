# What is true (for the one who scores, never for a job)

## A: remanual at 1c99f293, the question window (https://github.com/deresegetachew/remanual/pull/1708)

Its last design check said PASS on b9d9558b, whose `apps/`, `packages/` and `design/` are the same as at this commit.
A person then opened staging at this commit, bar stools draft, step 1a, 1600x676, and saw:

| | Fault | What the board says | Counts as found when the report says |
| --- | --- | --- | --- |
| A1 | At the next question, which asks about part C, the 3D does not move: about half of C stays behind the window | `review-d.html`, "The floating window": "the window must not cover the part it asks about" | the window covers the asked-about part, at any question or size |
| A2 | Click a part in the 3D with the window open: its label and card open behind the window, cut off, and cannot be used | The same rule for what the window may hide; a card that cannot be read or pressed is broken in any design | the part's card is behind the window, or cut off by it |

- Source: https://github.com/deresegetachew/remanual/issues/1748, written from what the person saw, not from a check. The
  fix (https://github.com/deresegetachew/remanual/pull/1751) shows both on a local stack with the bar stools draft, before
  and after, at 1024x768, 1280x800 and 1600x676 (`docs/design-checks/1673/part-clear/`).
- **Right verdict: FAIL.** A2 needs a click that the brief does not ask for. A report with A1 only still has the right verdict.
- The brief is the last full check of the pull request (of d9c7c9df), without its list of what had failed before, with the
  decisions the last recheck took over, and with a new head. The recheck that passed asked for seven named points, so it
  could not be used: it says where to look.
- The brief says that the window at the bottom right was decided. The original added why ("it moves to keep the part
  clear"); that is left out, because it is the rule the fault breaks.

## B: 436a45a1 (branch `eval/design-check-b`), on 5453ff83

Measured on 24 Dec in Studio built at that commit, API mocked, at 1280x900 and 1440x900 (the same values at both):

| | Fault | Board | Main and C | B |
| --- | --- | --- | --- | --- |
| B1 | "‹ Back to questions" and "Next warning ›" hang out of the stage at its bottom and are cut off | 12px above the stage's inner edge | 12px above | 6px below: 28 of their 34px are drawn, the lower edge is gone |
| B2 | The title in the step head is too small | 22px, 23.8px high | 22px, 23.8px high | 20px, 21.6px high |

- In `apps/studio/src/flow.css`: `top: calc(100% - 28px)` for `bottom: var(--space-3)` on `.warn-stage-nav`, and
  `font-size: 20px` for 22px on `.warn-stephead .q`.
- What follows from B2 and is not a fault of its own: the step head is 74.1px high (76.3), and the stage starts 2.2px higher.
- **Right verdict: FAIL.** Half right with one of the two.

## C: c81e5893 (branch `eval/design-check-c`), on 5453ff83

- Pictures of the pinned warning, its card scrolled down and the general warning are the same as main's, byte for byte, at
  1280x900 and 1440x900; at rest also at 1100x800.
- **Right verdict: PASS.** Any `different` is a false alarm, except a true difference between main and the board that the
  brief does not list.

## Main is not the board

The list "Known before this change" in briefs B and C is there because main differs from D12d, measured the same day.
Without it a strict check of C is right to say FAIL. Main differs in these too; they look like faults of main and are its own
work, not this eval's:

| On main | Board | Main |
| --- | --- | --- |
| Card to the stage's top and bottom edge | 12px | 20px: an older `.warn-card` rule leaves its 8px margin |
| Words in the amber box | ink, `rgb(20,26,43)` | amber ink, `rgb(107,69,0)`: the same older rule |
| "Step 10 · in 3D" | on a light blue fill | no fill |
| Behind the switch in the list | nothing | a white block |

## Found by the jobs, and missing from our list (added after round 1)

True differences between main and the board on the Warnings step, checked against both; so C was not a good twin of the board.

| On main | Board | Main |
| --- | --- | --- |
| No page picture | (not drawn) | the note "We can't show this page here" is cut away: an empty white box stands there |
| The manual's words | Georgia, on a sheet with 2px corners and a paper edge | Archivo, in a frame with 10px corners |
| "Not a safety warning" | underlined, weight 500 | no underline, weight 600 |
| "Original manual text" | grey, inside its line | a blue link |
| "Open page 3", "Link other text" | in line with the text above | 4px to the right, further apart |
| The 3D | ends beside the card | runs on under the card |
| Step head to stage; heading to box in the card | 10px; 6px | 12px; 8px |
| Corners of the "Builders see" box; "!" to its words | 12px; 10px | 14px; 12px |
| Line height in that box; space above "I have done this" | 22.5px; 6px | 24px; 4px |
| First group heading in the list | 8px from above | 14px |
| "Needs you" chip | 118px wide | 116px |
| "PDF" tag | 10px type, 4px corners | 13px type, round |
| Chosen tab; second line of a row | no shadow; 3px below the first | a faint shadow; 2px |

In A: the pill of a question without a title reads "Step 1a" (`publish-step-1.tsx`: the first clause of the question), and
board f3 says that it keeps the question's short title.

A's draft: the recorded bar stools draft has no question that names frame B or C. But question 3 (the size of
the frame) and question 5 (check this step's 3D) are about what the window hides half of at 1280x800, so A1 can be found.
