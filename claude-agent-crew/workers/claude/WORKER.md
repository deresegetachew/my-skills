# Claude worker

A crew member run as a headless `claude -p` session. Set `"worker": "claude"` for a role in `.claude/crew.json`;
the job runner (`runner/crew.ts`) starts it the same way as an agy job, so `start`, `wait`, `result`, `cancel`
and `--continue` all work unchanged (the crew skill says not to use `--continue`; see `SKILL.md` step 4).

## How the runner starts it

```
claude -p --output-format json --settings <settings.worker.json> --append-system-prompt <crew rules>
       [--model <model>] [--disallowedTools [Edit Write NotebookEdit] [Skill]] (--session-id <new id> | --resume <id>)
```

- **The brief goes on stdin**, never as an argument, so a brief that starts with `-` is not read as a flag.
- **Crew rules:** the same file the agy plugin uses (`workers/agy/plugin/rules/AGENTS.md`), added to the system
  prompt.
- **Read-only roles** (`reviewer`, `*-reviewer`, `*-check`, `*auditor`, `researcher`, by the role's name or its agent, with
  any suffix) have no Edit, Write or NotebookEdit tool and work on a detached copy of the commit. They do have a shell, and
  a shell can write files (`>>`, `sed -i`, a script). Two things stand against that: the guard refuses `git commit`,
  `git push`, approving, changing labels, `gh pr ready/close/reopen`, `gh workflow run` and writes through `gh api`, and the runner records when the checkout moved or a
  tracked file changed, so that such a review does not count. A name and an agent that disagree (`type-check-fixer` with
  agent `builder`) are refused (`ROLE_UNCLEAR`).
- **Skill routes:** when the project has `skillRoutes`, the job's skills are named above the brief as files to read, and
  the `Skill` tool is taken away. That removes the whole listing, whichever way a skill was installed (user, project,
  plugin, synced or bundled); `skillOverrides` would need every name, one by one. Measured on 23 Dec with claude
  2.1.333 on a Mac with 125 skills: a 30 KB listing became none, about 5,400 tokens less in the first request.
- **Session id:** the runner picks it and records it before the run starts. A run stopped by `--timeout` therefore
  ends as `attention` (exit 5). `--continue <job>` would pass `--resume`, but the crew starts a fresh job on the
  same branch instead, which is cheaper.
- **Timeout:** claude has no print timeout of its own. The runner stops the worker and every process under it when
  `--timeout` (default `30m`, `0` for none) runs out.
- **Usage:** the result's `usage` and `total_cost_usd` go to `.crew/usage.jsonl`.

## Guard rails

`settings.worker.json` (a project can override it with `.claude/settings.worker.claude.json`):

- **Permissions:**
  - `defaultMode: dontAsk`: anything not allowed is refused, and no one is asked.
  - Bypass mode is disabled.
  - Deny rules for `sudo`, force-pushes, pushes to main/master, `gh pr merge` and `gh repo delete`.
- **PreToolUse hook on Bash:** run with the runner's own bun (`CREW_BUN`), so a missing `bun` on `PATH` cannot
  skip it. `hook.ts` runs the agy guard's own `checkCommand`, so both workers refuse the same
  commands. A refusal is Claude's `permissionDecision: "deny"` with the reason. An allowed command prints nothing,
  so the deny rules above still apply. A tool call the hook cannot read is refused.

As with agy, the guard is a first layer only. The hard guarantees are the rule on main, per-role GitHub tokens and
a crew OS user without sudo (see `project-setup.md` and `machines.md`).

For every worker it also refuses a merge: `gh pr merge`, writes to the merge addresses of `gh api`, an address with a
variable where a merge could stand, the graphql merges, and a graphql query that is in a variable. `crew merge-when-green`
and `crew waive` refuse to run inside a job.

What the guard does not see is left as risk:

- **Any job:** a job that leaves its folder and drops `CREW_JOB` can start `crew merge-when-green` and `crew waive` (the
  gates still apply); a command, or a word of it, in a variable (`$CMD`); a value of a graphql query in one; a script that is written and then run; `curl` or another
  program with the job's token; `gh alias import` and `gh extension install`; and the list in
  https://github.com/deresegetachew/my-skills/issues/684.
- **A review job:** other git commands that make commits or push them (`merge`, `cherry-pick`, `am`, `revert`, `rebase`,
  `commit-tree`, `send-pack`, `subtree push`, `submodule foreach`), `gh run rerun`, and writing files from the shell.

## Proven

- **27 Nov:** a real `claude -p` builder job on `claude-haiku-5-5`.
  - The hook refused `sudo -n true`.
  - `git status` ran.
  - The worker refused a push to main under the crew rules.
  - The cost of $0.005 was logged.
- **Tests:**
  - `bun test claude-agent-crew/workers/claude/hook.test.ts`;
  - the `claude worker` tests in `runner/crew.test.ts` (fake `claude` on `PATH`).

## Signing in on a crew machine

Run `claude setup-token` once as the crew user and save the `sk-ant-…` token it prints to
`~/.config/crew/claude-oauth-token` (mode 600, the human pastes it; nobody else sees it). The runner passes it to each
claude job as `CLAUDE_CODE_OAUTH_TOKEN`; it never prints or logs it. A normal `claude auth login` also works but expires.

## Known limits

- `claude` must be installed and signed in on the machine that runs the job. On 27 Nov it was on the Mac, not the
  dev PC.
- Workers must not start sub-agents or `/swarm`-style fan-outs unless the brief asks. The crew rules say so, but
  nothing enforces it.
