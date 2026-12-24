# agy worker

How to run `agy` headless, read its JSON result, and its known limits.

## Running headless

```bash
agy --agent <role> \
  --model <model> \
  --settings claude-agent-crew/workers/agy/plugin/settings.worker.json \
  --output-format json \
  -p "<brief>"
```

Always pass `--model`.

## Model tiers

| Tier | Model | Use for |
| --- | --- | --- |
| Small fixes | `gemini-4-hydrogen-medium` | A short brief, a few files |
| Building | `gemini-4-hydrogen-high` | Standard building and tests |
| Second pool | `claude-sonnet-5-5-medium` | Single short reviews: this pool is small, see Quota |
| Heavy | `gemini-4-carbon-medium` | Hard reasoning only (`designer`, complex design) |

`agy models` lists what the account has today.

## Skill routes

A job gets the same "read these files first" lines as on claude, and a real run followed them (23 Dec). agy's own
skill listing is not hidden: that run still had 57 skills listed, also with `--disable-slash-commands`. Which files it
opened is not recorded (`opened` is `null` in the usage log).

## Quota

All machines of one account share its quota: one pool for Gemini and one for Claude and GPT models, each for five hours and for the week. Fourteen Gemini `high` building jobs took a five-hour pool from 100% to 6% in two hours (24 Dec). The Claude and GPT
pool is much smaller: three Sonnet building jobs took it from 88% to 0% in eight minutes, and its week from 94% to 50%. Build
with Gemini, keep the other pool for single short reviews, and look before each batch:

```bash
agy -p /usage
```

## Proven facts and limits (27 Nov)

- `--agent <role> --output-format json` runs headless.
- Agent frontmatter must set `mainAgent: true` to be launched via `agy --agent <name>`.
- The tools are `read_file`, `edit_file`, `write_file`, `run_command` and `search_web` (24 Dec, 1.6.4). A name agy does not know is
  dropped without a word: agents that named `view_file`, `grep_search` and `find_by_name` were left with `read_file` alone.
- **Review agents run commands** (`run_command`, no file tools). The runner sets `CREW_READ_ONLY=1` for a review job, agy passes
  it on to the hook, and a commit, push, approval, label or write through `gh api` that is written out is refused (tried live,
  24 Dec). It is the same guard as for `claude` and lets the same ways round it through (a script written and then run, other
  programs, `gh` commands it does not know): `workers/claude/WORKER.md` lists them, issue 684 has the fix that would hold,
  a token that can only read.
- `PreToolUse` hooks receive JSON with `cwd`, `toolCall.name` (`"run_command"`), `toolCall.args.CommandLine`, and `lastUserInput`.
- Every agent also has `manage_task` (`list`, `status`, `kill`, `send_input`) and `send_message`, whatever its `tools:` says. Typed
  into a `bash` that was started before, a `git push` went past the guard (tried live, 24 Dec 2026, agy 1.6.4): the hook's matcher
  has `manage_task` too since then, and `send_input` is refused.
- A `PreToolUse` hook must **always** exit `0` and print JSON: `{"decision":"allow"}` to allow (an empty `{}` is treated as a refusal), or `{"decision":"deny","reason":"..."}` to refuse.
- Deny rules in settings match by command prefix (e.g. `command(git push)`); regex rules did not match.

## Agent tools (found in the remanual pilot, 27 Nov)

- **Every agent names its tools.** An agent without a `tools:` list gets only agy's small hosted set: `read_file`,
  `send_message`, `schedule`, `generate_image`, `manage_task` and `search_web`. It has no terminal and cannot edit
  files.
- **The names are:** `read_file`, `edit_file`, `write_file`, `run_command` and `search_web`.
- **agy runs hooks with a short PATH,** so the guard hook puts `$HOME/.bun/bin` on it. When the hook cannot run,
  agy refuses the command. That fails closed.
- **After changing the plugin, reinstall it on each machine:**
  `agy plugin install <my-skills>/claude-agent-crew/workers/agy/plugin`.
