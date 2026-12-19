---
name: design-check
description: Compare a built screen with its design reference by taking Playwright screenshots at phone and desktop sizes, listing the differences and fixing them. Use for any task that builds or changes UI, when the project has design references (see CLAUDE.md).
---

**Project notes:** if `<notes>/design-check.md` exists (`notes` in `.claude/factory.json`, by default `.claude/factory/notes`), read it first. It holds this project's additions to these instructions. A note adds checks or detail; it never removes a rule here.

# Design check

Arguments: the screen(s) to check, named after `/design-check` in your prompt.

1. **Find the reference:** `design.references` in `.claude/factory.json` (for example `design/screens/<Name>.html`)
   and `design.renders` (the rendered PNGs), or what CLAUDE.md points to. The reference must be a file in the repo:
   a link to a design tool that you cannot open is not a reference. If there is none, say so and skip to step 6.
2. **Run the built screen** (`design.preview`, or the project's dev server) with the same data as the reference.
3. **Screenshot both** with Playwright at 390×844 (phone) and 1440×900 (desktop), or the size the reference was drawn
   at, where the screen has both, full page and full width (a capture cut off at one side proves nothing), `prefers-reduced-motion: reduce`. Save to `tmp/design-check/` (git-ignored).
4. **List the differences** a person would notice: layout and alignment, spacing, type size and weight,
   colours (must come from the design tokens), exact copy, missing or extra elements, states (empty, error,
   selected, disabled). Ignore font hinting and sub-pixel noise.
   - **When the reference is HTML and CSS, measure, don't judge by eye.** Render the reference and the built screen at
     the same size and compare matched elements by computed style: font family and size, padding, background, radius,
     width and height, grid tracks. Take the values to build with from the reference's CSS, not from a picture.
   - **Always check:** every text node uses the design's fonts (form controls often fall back to the browser font);
     no card or panel has zero padding; nothing is wider than the viewport; a fixed-height design does not make the
     page scroll; bars do not wrap over several rows on a phone.
   - **States the design does not draw** (empty, error, a failed check, skipped) use the same layout, padding and type
     as the drawn state. Seed data that reaches them.
   - A test that reads the CSS source is not a design check; it cannot see layout. Keep one rendered comparison per
     screen as a test, in the suite CI already runs.
5. **Fix** each difference, in the shared component that owns it rather than on the one screen, and re-check the
   other screens that use that component. Then repeat from step 3 until the list is empty or every remaining item is
   intentional. If the PRD and the reference disagree, the PRD wins: note it in the pull request.
6. **Accessibility pass:** axe (`@axe-core/playwright`), 44 px tap targets, a visible focus ring, and RTL if
   the product supports right-to-left languages.
7. Attach the final phone and desktop screenshots to the pull request once its head is pushed: the board tool
   `board_attach` (`target: "pr"`, `id`, `files`, `note: "phone and desktop"`), or `factory attach pr <n> <files>` where
   your rules allow it. They are kept on the
   hub and shown in the web UI; GitHub can't take an image from an agent, and none goes in git. Attach again after a
   new push: the dev manager counts only images for the head.

For new design work (a brief, a round of options, scoring designs) use the `design-brief` skill, and `design-iterate` to take a chosen design to a target score; this one only checks a built screen against its reference.
