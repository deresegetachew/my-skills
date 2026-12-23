---
name: skill-router
description: Finds which of the skills already installed here fits a task, with one local command. Use when a task may have a matching skill and you do not see it listed, or too many are listed to choose from.
---

# skill-router

Find the one skill a task needs, read it, ignore the rest. Code does the search; you do not read descriptions.

1. Run it from the project, with two to five words that name the task (what is touched, not the whole request):

   ```bash
   bun ~/.claude/skills/claude-agent-crew/runner/crew.ts skills find <words>
   ```

   It prints at most five skills, the project's and the user's own first: name, one line, path. It reads local files
   only and installs nothing.
2. Read the `SKILL.md` of the one that fits, by its path, and follow it. Two only when the task really has two parts.
   Do not open the others to compare.
3. Nothing fits: try once with other words, then do the task without a skill.

In a project with skill routes (`skillRoutes` in `.claude/crew.json`),
`crew.ts skills list --role builder --paths <the files you will change>` prints the skills the project wants for them.
Read those first.

This is not `find-skills`, which searches the internet for skills to install. Installing one is the human's decision.
