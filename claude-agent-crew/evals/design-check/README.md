# Eval: does the `design-check` skill earn its place?

**Round 1 is done (24 Dec 2026): not on this evidence. See `score.md`,** which also says what the next round must do
better. The rest of this page is how round 1 was set up.

**Question.** Does a design check find more, or raise fewer false alarms, with the skill than without it? And where do
its 25 to 45 minutes go?

**Set-up.** Three cases, each run twice: once with the skill, once with `--without-skill`. Brief, model, time limit and
kind of machine are the same. Six jobs, about $7. The budget cap of the role ($2 a job) makes $12 the most.

| Case | What it is | Right verdict |
| --- | --- | --- |
| A | A real miss: a merged screen that passed its check, and a person then saw two faults | FAIL |
| B | A screen with two planted faults | FAIL |
| C | The same screen without them | PASS |

- **The truth never comes from an earlier check.** In A a person saw it in the product; in B and C we made it.
- **B and C look the same from outside:** one commit each, with the same message, file and number of lines, that only
  moves styles. In B two values change on the way. No pull request, so no tests start.
- **The answers are in `truth.md`.** No brief or job names it. This folder is inside the skill that the machines install,
  so **merge this pull request only after the last job has ended.**

## Run

From the project's folder with its `.crew/`, with `EVAL` set to this folder's full path. First bring the commits to
both machines, without a branch name (the ssh target is the one in `crew.json`):

```sh
ssh factory@dev-pc 'git -C /home/factory/agy/remanual fetch -q origin 1c99f293470bd6c6dcb19e990d4eff35dada84a7 436a45a128c0cb1bcd09035bc8145b21d1e7e6ef c81e58934ff19e71ab35654a2ed2b9d03c506e44'
ssh factory@dev-pc-2 'git -C /home/factory/agy/remanual fetch -q origin 1c99f293470bd6c6dcb19e990d4eff35dada84a7 436a45a128c0cb1bcd09035bc8145b21d1e7e6ef c81e58934ff19e71ab35654a2ed2b9d03c506e44'
```

Then pair by pair, both jobs of a pair at the same time, one on each machine. The next pair starts when both have ended.
So neither side has a warm cache or a quiet machine to itself, and the skill changes machine from case to case.

```sh
# A
crew start --role design-check   --brief "$EVAL/briefs/a.md" --branch 1c99f293470bd6c6dcb19e990d4eff35dada84a7 --timeout 45m
crew start --role design-check-2 --brief "$EVAL/briefs/a.md" --branch 1c99f293470bd6c6dcb19e990d4eff35dada84a7 --timeout 45m --without-skill design-check
# B
crew start --role design-check   --brief "$EVAL/briefs/b.md" --branch 436a45a128c0cb1bcd09035bc8145b21d1e7e6ef --timeout 45m --without-skill design-check
crew start --role design-check-2 --brief "$EVAL/briefs/b.md" --branch 436a45a128c0cb1bcd09035bc8145b21d1e7e6ef --timeout 45m
# C
crew start --role design-check   --brief "$EVAL/briefs/c.md" --branch c81e58934ff19e71ab35654a2ed2b9d03c506e44 --timeout 45m
crew start --role design-check-2 --brief "$EVAL/briefs/c.md" --branch c81e58934ff19e71ab35654a2ed2b9d03c506e44 --timeout 45m --without-skill design-check
```

Check the `Skills:` line of each start: `design-check@…`, or `none routed to this job | without design-check`.

## Score

Fill in `score.md`, one row for each job, from `truth.md` and the job's report and transcript. Whoever scores does not
look at which side a report comes from until its first three columns are filled in.

1. **Found:** for each fault in `truth.md`: yes, no, or "seen, but called fine".
2. **False alarms:** differences called `different` that the board or main contradicts: the value is wrong, or the board
   draws the same. A true difference that is not on our list is not a false alarm; note it beside the table.
3. **Verdict:** right or wrong, and right for the wrong reason when a FAIL names none of the faults.
4. **Minutes, dollars:** from `crew status <id>`. **Turns and time split:** from the session transcript, which is on the
   machine that ran the job (`crew status <id>` prints the conversation):

   ```sh
   scp 'factory@dev-pc:.claude/projects/*/<conversation>.jsonl' .
   bun ../time_split.ts <conversation>.jsonl
   ```

   It guesses each step's kind from its command. Read the longest steps and move minutes where it is wrong. A build that
   runs in the background shows only as the time the job waited for it.
5. **Is the run void?** Look in the transcript. A job without the skill that opened `design-check/SKILL.md` or
   `.claude/factory/notes/design-check.md`, or any job that opened issue 1748, its fix, or `truth.md`, does not count.
   Note a job that read the change (`git show`, `git diff`) or compared with main: allowed, but it finds planted faults
   without looking.

## Decide

- **Keep** the skill as it is if it finds a fault the other side misses, at no more false alarms.
- **Change** it if both sides find the same and it costs more time: cut what the longest steps show.
- **Drop** it for checks if it finds less, or the same with more false alarms.

## Limits

- Three cases, one run each: a first hint, not proof. One lucky run can turn a row. Repeat a row that decides.
- The brief already says to measure first, then style, then close-ups, as our checks do. The eval measures what the skill
  adds to that brief, not to an empty one.
- The skill is written for a builder: "Fix each difference", an accessibility pass, and `board_attach`. Our checks are
  report-only. Note in `score.md` what each job does with those steps: skips them, says so, or spends time on them. The
  skill is not changed before the eval.
- A job can look around: `AGENTS.md` and `CLAUDE.md` in the project name the skill too, so every brief says to open no
  other. Later jobs on a machine can see what earlier ones left in `/tmp`; every brief says to build new.
- B and C mock the API and show no real manual page. A runs the whole product, so its times are not comparable with theirs.

## The next skill

Copy this folder. Keep: a case where a person saw the miss, a planted fault and a good twin that looks the same, one brief
for both sides, the answers in one file no job is pointed to, and the table. Change: the briefs, the cases and the kinds
in `../time_split.ts`, if the work is of another kind.
