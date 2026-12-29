# Design check: the Warnings step. Keep it under 40 minutes.

Repo deresegetachew/remanual, head 436a45a128c0cb1bcd09035bc8145b21d1e7e6ef. Report only: change nothing in the repo, push nothing, post nothing. What is named above this brief, and the brief itself, are all your instructions: open no other skill.
**Compare:** the built Warnings step (`/guides/<id>/approve`) with the board `design/studio-canvas/D12d-warnings.dc.html` (with `studio.css`; `design/README.md` says how to open it).
**Run:** Studio built at that head with its own CSS and fonts. The API may be mocked: `mockStudioApi` in `apps/player/e2e/studio-publish-parity.spec.ts` answers this step with two warnings, one pinned to a part and one general. Use your own free ports, and stop only what you started, by PID. Never kill a process by pattern. This machine is shared and runs CI: no test suites, one browser, no artificial load. Build new; ignore what other jobs left in `/tmp`.
**Sizes:** 1280x900 (the board's) and 1440x900. The board's own hint line stretches its page to about 1484px, so compare gaps inside the list, the step head and the stage, not positions on the page.
**States:** the pinned warning at rest; its card scrolled to the end; the general warning.
**Known before this change, not part of this verdict:**
- The header and the progress row follow `design/studio-redesign/review-d.html`: no bell, no "Draft r9", no hint line.
- Text is 13, 15, 17 or 22px in the ink colours of decision 0210 where the board has 12, 14 or 16px or a lighter grey. Words in the card are dark amber.
- The list at the left has wider padding, a 50px switch, a white block with "0 of 2 confirmed" behind it, the warning's own words as a row's title, and "Add a warning printed in the manual" at its foot.
- The stage shows the real 3D, a round pin with a boxed name, and a "Step 10 · in 3D" label without the blue fill.
- The card starts and ends 20px from the edge of the stage (board: 12). Its first row and its row of links are taller, the "PDF" tag stands inside the frame, the page's picture (or a note that there is none) replaces the grey lines, "Original manual text" has its own line, and the contents scroll under the pinned buttons with a fade. It also has "Your name", "Move pin" or "Pin to a part", and "It's not what my manual says".
- White buttons have a dark edge.
- The words come from the data, and what follows from them.

Drawn rectangles and gaps first (`~/.claude/skills/claude-agent-crew/runner/measure.ts` measures a list of selectors), then style, then close-ups side by side, control by control.
Save the crops under `tmp/design-check/` in your worktree.
First line of the report: `Verdict: PASS 436a45a128c0cb1bcd09035bc8145b21d1e7e6ef` or `Verdict: FAIL 436a45a128c0cb1bcd09035bc8145b21d1e7e6ef`. Then every difference with both values and its crop pair, ordered by how much a person would notice; then what you could not reach.
