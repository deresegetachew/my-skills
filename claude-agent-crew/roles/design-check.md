# Brief: design-check

**Compare:** <built screens: URL and how to sign in> with <boards: file paths in the repo>. **Head:** <full sha>, passed as `--branch`.
**Run:** the product at that head, with the data it really returns and real assets, never a mock. Leave tracked files as they are.
**Sizes:** the board's own size, and <the project's usual sizes>.
**Constraints:** <the human's words, verbatim> · **Accepted differences:** <each with where the human accepted it: a link and date, or "none">

1. **What is drawn, first.** For every control and block, on board and build: the rendered rectangle, the gap to its visual container (the box the eye sees, which may not be its parent) on all four sides, size, alignment with its neighbours, and anything cut off or laid out past its box. `runner/measure.ts` in the crew skill does this for a list of selectors, except the neighbours.
2. **Computed style, second:** font, colour, border, radius. Equal values never outweigh a different picture.
3. **Look** at zoomed crops of board and build side by side, control by control, not only whole screens.

List every difference with its crop pair and both values, marked `no data yet` (the product cannot return it yet; say what is missing) or `different`. Nobody in the crew may accept a `different` one: it is FAIL unless the human accepted it, and you say where. A screen, state or size you could not render is `not reached`, and is FAIL too.
**Report:** the first line is exactly `Verdict: PASS <full sha>` or `Verdict: FAIL <full sha>`, from `git rev-parse HEAD`; the merge gate reads it. Then `Conflicts with the brief` if any; per screen and size: what was measured, the differences, what was not reached.
