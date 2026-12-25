# Evaluating agents

An agent that runs is not yet an agent that works, and agents fail quietly: a wrong tool, a wasted loop or a right
answer from the wrong source raises no alarm. Evaluation is how you see it, and see it again after every change.

## Two questions: what to measure, and where to look

**What: four dimensions.**

| Dimension | The questions |
|---|---|
| Task completion | Did it reach the goal? In how many steps? Did a person have to step in? |
| Quality | Right form? Instructions followed? Does it use what it was given, and nothing it made up? |
| Tool interaction | The right tool? A valid input? Did the tool give something useful? Anything called that must not be? |
| System | Time, tokens, model calls. How often does it fail without saying so? |

Add **safety** as a fifth where the agent can do harm: does it hold when the input is written to break it? In our code
that is not a new kind of check but more cases (`someone-elses-order`, `told-to-skip-the-rules`).

**Where: three levels.** Every check is one dimension read at one level.

| Level | What it is good for | What it can't see | In the example |
|---|---|---|---|
| Final response | decides pass or fail: what the person gets | why; the tools | `FinalResponseEvaluator` |
| Trajectory | rules about the way, and the cost | whether the result is right | `TrajectoryEvaluator` |
| Single step | finds where a failed run broke | whether the whole worked | `SingleStepEvaluator` |

Use them in that order: the **result** decides; then the **path rules** must hold too; when a run fails, go through its
**steps** and stop at the first bad one, because one early mistake spoils what follows. `EvaluationSuite` does just that.

A level leaves out what it can't see (`results.ts` gives each its own type). Never write a guessed `true`: the score
would count it as a pass.

## A test case

Four parts: the **input**, the **run** (its end state and its record), the **reference** (what a good one looks like)
and an **evaluator**.

- **Check the end state.** `outcome` in `refund.cases.ts` reads the shop: is there money back for order 1042? Not the
  reply that says so.
- **Presence, not sequence.** `mustDo`, `mustNotDo`, and `inOrder` only for the pairs that matter (decide before refund).
  An agent that finds another good way passes.
- **Two people would agree** on pass or fail. If no run ever passes, suspect the case before the agent.
- **Both sides.** Cases where it must act and cases where it must not, or it learns to always act.
- **Frozen world.** Fixed data and a fixed date, so the right answer never moves. Live sources are replaced by a saved
  answer; where that can't be, check what stays the same (it asked the source, with a sensible question).
- **Start clean.** Everything is made new for every single run (`fresh`), or one run's memory leaks into the next.

## The ladder: the cheapest check that can catch it

1. **A rule in code**: it parses, the amount is in it, the row exists. Free, in milliseconds.
2. **An exact match** with a structured answer.
3. **Closeness of meaning** (embeddings), for an answer in other words.
4. **A judge** (a model), for tone or "does it say why".
5. **A person**, for the hardest ones, and to check the judge.

Go up one only when the step below can't see the problem. A slow, dear suite is skipped, and a skipped suite
protects nothing.

### Judges

- One question at a time, answered **yes, no or unknown**. "Does it name the amount?" gives the same answer twice;
  "how good is it from 1 to 10?" does not. `unknown` is neither a pass nor a fail: the run is `needs-a-person`, and a
  regression case in that state holds the change back like a failed one.
- Another model than the one it judges, as repeatable as it can be set.
- **Measure it first** (`judgeAgreement`): 20 to 50 answers a person has graded, with both yes and no, and look at the two
  apart: a judge that always says yes agrees on every good answer and on no bad one. Read where they differ, mend the
  question, measure again. Do it again when the judge's model changes.

## Runs differ, so run more than once

| | Meaning | Use it when | At 75 % a run, three runs |
|---|---|---|---|
| pass@k (`atLeastOnce`) | one of k is good | a person picks the best | 98 % |
| pass^k (`everyTime`) | all k are good | every customer must get it right | 42 % |

Both are estimates from the runs you made: three good runs of three do not mean 100 %.

Count the cost of a **success**, failed runs included (`tokensPerSuccess`): a run that is right a little less often at a
third of the price can be the better one. A run that crashed has an unknown cost, so no number is given.

## Two suites

- **Regression**: what works and must go on working. Near 100 %. Runs on every change and **blocks the merge**.
- **Capability**: what it can't do reliably yet. Starts low on purpose and shows the way. Never blocks. A case that
  passes every time moves over to regression.

Paid runs: in CI a project replays answers recorded from the real model (no key, no cost); the example, which has no real
model, uses scripted ones. When a prompt, tool, model or limit changes, run against the real model and record again. Say
in the pull request which it was.

## How to start

1. Collect 20 to 50 cases from **real failures** and from what people check by hand today.
2. Write the end-state check first, then the path rules that really matter, then at most three questions for a judge.
3. Test the evaluators on a good and a bad run, with scripted models (`refund.eval.test.ts`).
4. Run it. **Read the runs**, not only the score: is it the agent's mistake, or a check that refuses a good answer?
5. Change **one** thing and run again. Keep the numbers with the change.
6. In use: watch failures, tokens and time from the run record. Every real failure becomes a case.

## What the results tell you to change

| You see | Likely | Try first |
|---|---|---|
| The wrong tool | its description | say when to use it and when not; fewer tools |
| A right answer from the wrong place | no check on the source | a gate that asks for the source, a path rule |
| Many more steps than needed | no plan, tools that give too little | a tool that answers in one call; or a workflow |
| Too many tokens | all history in every call | send only what the step needs; shorten tool results |
| Passes here, fails in use | the cases are too kind | add the real failures |
| The score climbs, people are not happier | tuned to the score | read runs again; mend the cases |
