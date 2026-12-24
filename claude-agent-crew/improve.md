# Flow and self-review

You run the crew, so its speed is your work. The human must not have to ask "why did this take so long?": you ask it
first, find the measured cause, and say what you will change.

## Few things at once

Parallel work only helps while there is a free place for it. More than that makes everything late: the jobs of ten
pull requests mix in the test queue, and none of them finishes. (In the pilot ten branches shared five test places: an
11 minute job waited 94 minutes. The same runs, replayed two at a time and tested only after their review, took 10
minutes instead of 34.)

- **At most two pull requests in test at a time.** They share all test machines; the next one starts when one of them
  is merged or fails. Tying one pull request to one machine leaves places empty while its last job runs.
- **One list decides**: `crew queue` (runner README). `next` takes the next reviewed ones until two are in test. (In the
  pilot two waiting scripts held the same pull request, and the second closed it 17 minutes into its test.)
- **Reviewed ones only.** A builder opens a draft; `crew queue next` marks it ready after its reviews pass. The
  project's tests skip drafts: they start when a pull request is marked ready, and again on a push to a ready one,
  because a merge needs green tests on its exact head. Before a fix, turn it back into a draft
  (`gh pr ready --undo <pr>`); the new head needs its review again first.
  GitHub tests the merge it made at the last push: `crew queue next` has it made anew against main as it is now, by
  closing and reopening the draft, which keeps the reviewed head.
- **Pull requests before the main branch's own tests.** Where pull requests run only the tests their change needs, main
  runs the full suite at quiet hours. Setting that up is a CI change: agree it with the human.
- **Stop starting.** Nothing new is built while four reviewed pull requests are unmerged, counting those in test.
  Finish, review, or look at why they wait.
- **Finish first.** What is nearest to merged goes before what is newest; what unblocks the queue, such as the fix of a
  test that is broken on main, goes before everything. Look what a rerun or a push cancels before you do it.
- **Start jobs only with `crew start` or `crew run`** (`--queue` waits for a place), never with your own
  check-then-start script. A machine's job limit (`maxJobs`) is separate from the two in test.

Two suits a few machines of your own. Count yours: test places divided by the jobs one run needs, and never fewer than
one. Change one number at a time, with the human, and measure. When a machine is added or removed, bring the numbers up
with the human before the next task.

## The self-review loop

After a merge, take one minute: did a step take half as long again as usual? If not, write nothing. Do the full round
when something stands out, and at least every three hours (set a timer, or do it the first time a wait returns after
three hours). Look at `crew list`, `crew results`, `.crew/usage.jsonl` and the test runs, and take **the one thing that
cost the most time**, not five. Try one change at a time: no new one until the last is measured. Do it only if it saves
more than it costs; it then counts as work, not overhead.

1. **See.** Which step took clearly longer than usual, or happens so often that its usual time is the biggest cost?
   Count how often times how long.
2. **Ask why until the answer is a number.** Split the time: waiting, setting up, working, done again. "The tests are
   slow" is no answer. "Two test files take 10 minutes, and 9 of those build an image" is one. One look is not a
   measurement: look twice, or over many runs, before you tell anybody a cause.
   - Waiting: what held the places? Was it needed?
   - Working: did this change need all of that? What is the slowest part?
   - Done again: a flaky test, a red branch, a push that threw a run away, a review sent back? What would have caught
     it earlier?
   - You: did you start too much, brief badly, cancel something by accident, or leave something idle?
3. **Write two or three ideas**, each with what it saves (minutes times how often), **for** and **against** (risk, work,
   what gets worse). "Do nothing" is one of them.
4. **Choose one** and do it. What changes how the human's team works, costs money or touches production: discuss it
   with the human first, before building or trying it.
5. **Measure again** after it has run a day or ten times. Did it save what you said? Keep, change or take it back, and
   say so honestly.

Keep one list where the human sees it (the crew's page, or one pinned issue), newest first. It is about time, and for
you and the human; what a worker must know goes in the lessons file (`SKILL.md`, Lessons).

| Field | Example |
| --- | --- |
| What we saw | A small change ran all tests: 113 machine minutes |
| Why, measured | It added a package, so the lockfile changed, and the rule was "lockfile means everything" |
| Ideas, for and against | Read the lockfile's change: less to run / more rules to get wrong. Leave it: simple / 2 h per case |
| Chosen, expected | Read the change; 69 chosen test files instead of all |
| Measured after | (filled in later, with the date) |

A row without "measured after" is not finished. Tests are never weakened, dropped or given a longer limit to hide that
they are slow.

## Tell the human in their words

Say the cause in one sentence a person outside the project understands, then the number, then what you do about it.
Show waiting and working apart: "34 minutes: the longest test job 8, the rest waiting".
