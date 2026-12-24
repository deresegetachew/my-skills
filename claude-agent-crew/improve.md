# Flow and self-review

You run the crew, so its speed is your work. The human must not have to ask "why did this take so long?": you ask it
first, find the measured cause, and say what you will change.

## Few things at once

Parallel work only helps while there is a free place for it. More than that makes everything late: the jobs of ten
pull requests mix in the test queue, and none of them finishes. (In the pilot ten branches shared five test places: an
11 minute job waited 94 minutes. The same runs, replayed two at a time and tested only after their review, took 10
minutes instead of 34.)

- **At most two pull requests in test at a time.** They share all test machines. The next one starts when one of them
  is merged or fails. Tying one pull request to one machine leaves places empty while its last job runs.
- **Reviewed ones only.** A builder opens a draft; mark it ready after its reviews pass. Have the project's tests start
  at "ready for review", not at every push.
- **Pull requests before the main branch's own tests**; the full suite at quiet hours.
- **Stop starting.** While four reviewed pull requests wait, no new building starts. Finish, review, or look at why
  they wait.
- **Finish first**: what is nearest to merged goes before what is newest. Something that unblocks the queue goes first.
- One lock for all your starts on a machine. Two scripts that both "check, then start" pass the check together.

The numbers are a start, not a law. Test places and the time of the longest job decide them: change one number at a
time, with the human, and measure.

## The self-review loop

After every merge, and at least every three hours of work, spend a few minutes on it. Look at `crew pipeline` (or the
job records and the test runs) and take **the one thing that cost the most time**, not five.

1. **See.** Which step took clearly longer than usual (half as long again), or happens so often that its usual time is
   the biggest cost? Count how often times how long.
2. **Ask why until the answer is a number.** Split the time: waiting, setting up, working, done again. "The tests are
   slow" is no answer. "Two test files take 10 minutes, and 9 of those build an image" is one.
   - Waiting: what held the places? Was it needed?
   - Working: did this change need all of that? What is the slowest part?
   - Done again: a flaky test, a red branch, a push that threw a run away, a review sent back? What would have caught
     it earlier?
   - You: did you start too much, brief badly, or leave something idle?
3. **Write two or three ideas**, each with what it saves (minutes times how often), **for** and **against** (risk, work,
   what gets worse). "Do nothing" is one of them.
4. **Choose one** and do it. What changes how the human's team works, costs money or touches production: discuss it
   with the human first, before building or trying it.
5. **Measure again** after it has run a day or ten times. Did it save what you said? Keep, change or take it back, and
   say so honestly.

Keep one list where the human sees it (the crew's page, or one pinned issue), newest first:

| Field | Example |
| --- | --- |
| What we saw | A small change ran all tests: 113 machine minutes |
| Why, measured | It added a package, so the lockfile changed, and the rule was "lockfile means everything" |
| Ideas, for and against | Read the lockfile's change: less to run / more rules to get wrong. Leave it: simple / 2 h per case |
| Chosen, expected | Read the change; 69 chosen test files instead of all |
| Measured after | (filled in later, with the date) |

A row without "measured after" is not finished. Tests are never weakened, dropped or given a longer limit to save time.

## Tell the human in their words

Say the cause in one sentence a person outside the project understands, then the number, then what you do about it.
Show waiting and working apart: "34 minutes: the longest test job 8, the rest waiting".
