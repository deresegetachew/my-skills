---
name: agent-design
description: How we design, build and evaluate AI agents - workflow or agent, state machines, tools, limits, teams, and evaluation on four dimensions at three levels - in clean DDD and hexagonal code, with a running reference example. Use when adding or changing anything that calls a model, when writing a tool, prompt or evaluation for one, and when reviewing such code.
---

# Designing agents

**One sentence:** let code decide everything code can decide, give the model the part that needs reading, writing or
searching, put both in a state machine, and prove with an evaluation that it works.

The rules have names, so a review can point at one. The code they come from runs:
[`example/`](example/README.md), a refund desk in small files, no key and no package needed (`bun test`).
**Compare your code with the example, not with your memory of these rules.** For everything that is not about models,
`nestjs-clean-code-ddd-hexagonal` and `nestjs-best-practices` hold.

Read next, when you need it: [evaluation](references/evaluation.md) · [state and teams](references/state-and-teams.md)

## 1. Choose the design (before any code)

Two questions: **what are the steps, and who picks the next one?** Take the first row that does the job.

| Design | Who picks the next step | Use it when | Cost |
|---|---|---|---|
| Plain code | code | a rule, a sum or a lookup answers it | none |
| One model call with a gate | code | one text must be read or written | one call |
| **Workflow** (a state machine) | code | the steps are known; some need a model | few calls, same path every time |
| **Agent** (a tool loop) | the model | the path depends on what is found on the way | many calls, another path every time |
| Team of agents | an orchestrator | one agent has too many tools or two jobs that conflict | the most |

- `design-simplest-first` Start at the top row. Write down why the row above is not enough.
- `design-agent-as-a-step` An agent is **one step inside a workflow**, for the one part whose path is open. The rest
  stays code. In the example the model finds which order is meant; it does not run the refund.
- `design-draw-first` Draw the states before writing them: what goes in, each step, each way out, and where a person
  takes over. The drawing is then made from the code (`diagramOf`), so it stays true.

The example's machine. Three steps use a model (`read`, `find`, `reply`), three are code:

```mermaid
stateDiagram-v2
  [*] --> read
  read --> decide
  read --> find
  read --> person
  find --> decide
  find --> person
  decide --> refund
  decide --> person
  decide --> reply
  refund --> reply
  person --> reply
  reply --> [*]
```

## 2. Where it lives (DDD and hexagonal)

| Layer | Holds | In the example |
|---|---|---|
| Domain | the rules, the values, the ports. **Never knows there is a model** | `RefundPolicy`, `Money`, `RefundRequest`, `Refunds` |
| Application | the workflow, each model step, each agent's role and tools | `refund-case.workflow.ts`, `read-message.ts`, `order-finder.ts` |
| Infrastructure | the provider's SDK, databases, fakes | `MemoryShop`; the real `Model` adapter |
| Shared kernel | the state machine and the tool loop, free of any business | `workflow/`, `agent/` |
| Evaluation | test cases and evaluators. Reads runs, never the inside of an agent | `evaluation/`, `refunds/evaluation/` |

- `arch-model-is-a-port` (CRITICAL) `Model` is an interface in our words. The provider's types, its timeout, its one
  retry layer and its breaker stay in the adapter. Tests use a scripted model.
- `arch-rules-in-code` (CRITICAL) Whatever must always be true (who may see what, how much may be paid, what happens
  first) is domain code. A prompt may repeat a rule to help the model; it never is the rule.
- `arch-answer-becomes-a-value` (CRITICAL) What a model says enters through a **gate** that turns it into a domain value
  or refuses it (`RefundRequest.fromReading`). No raw model text goes further in, and nothing of an answer that was cut
  off (`complete`) is used.
- `arch-long-work-is-a-job` A step waits for a model, so a workflow runs in a worker, never inside a web request
  (`rel-no-long-work-in-requests`), and no transaction is open during a call.

## 3. The state machine

- `state-one-typed-state` One read-only object holds everything the run knows, as **plain data**: it is stored as JSON,
  and an object of a class comes back without its methods. A step returns only the fields it adds. A value nobody
  measured is left out, never a guessed 0 or `true`.
- `state-code-picks-the-next-step` The next step is fixed, or read from the state by code. A step that can go several
  ways names them all (`oneOf`); one it did not name stops the run.
- `state-saved-after-each-step` (CRITICAL) The state is saved after every step, with the step to go on with. A worker
  that dies goes on there; no finished step runs again. The store refuses a state that is not further than its own
  (`CaseMovedOn`), so of two workers on one case one stops, and its job counts as done.
- `state-has-a-version` (CRITICAL) A new version of the code meets cases the old one left half way. The saved state
  carries a number (`STATE_VERSION`) that goes up when its shape or the steps change; another number is moved over on
  purpose or goes to a person, never read as if it fitted.
- `state-effects-once` (CRITICAL) A step can run twice: it may die after its effect and before the save. So every effect
  is safe to repeat, with a key of the business (`refundOnce`: one refund an order), checked and written in one step.
- `state-every-way-ends` (CRITICAL) A model that can't do its step is an outcome (`LimitReached`), not a crash that a
  queue tries again for ever. Each model step says what comes then: `read` and `find` go to a person; `reply`, which may
  come after a payment, sends the plain outcome whatever is wrong with the model. A model that is down before that is a
  failed job: the adapter tries again once, the queue a few times, and the last try goes to a person.

## 4. Agents and tools

- `agent-one-role` The instructions say who it is, what it does, **what it does not do**, and what to do when unsure.
- `agent-few-tools` A handful of tools, only those of the role. `order-finder` can look up; it has no tool that pays.
- `agent-hands-in-an-answer` It answers through a `submit` tool with a gate, not in words that code must read.
- `agent-limits` (CRITICAL) Every agent has a limit on turns, tokens, calls in one turn and the same call again; the
  whole run has one on steps, and each try one on time. None has a default: whoever builds it chooses. The stop signal ends every
  wait for a model or a lookup, never an effect that is under way.
- `tool-is-a-use-case` A tool is a use case with a description. It checks its input, **and it checks for itself whether
  the thing is allowed**, whatever the model says.
- `tool-scoped-by-code` (CRITICAL) Whose data a tool may touch comes from the sign-in, never from the model.
  `list_orders` takes no customer, so no message can ask for another's.
- `tool-errors-go-back` A wrong tool, a wrong input or a `Refusal` goes back to the model in words it can act on. A
  fault of ours (a database that is down) does not: it ends the step, and the model never reads its text.
- `tool-description-is-the-prompt` Say what it gives, when to use it and when not. Wrong tool picked? Mend this first.

## 5. Prompts and what the model sees

- `prompt-outside-text-is-data` (CRITICAL) Text from a customer, a file, the web **or a tool's result** stands marked as
  data (`asData`). That lowers the risk; `arch-rules-in-code` and `tool-scoped-by-code` are what stop the harm.
- `prompt-only-what-it-needs` Each step gets what it needs, filtered by code. `write-reply` sees the outcome in words,
  not the order or the limits, so it can't give them away.
- `prompt-grounded` Where it can be checked, the gate checks that an answer comes from the source: an order number the
  customer never wrote is refused.
- `prompt-lives-with-its-gate` Instructions, input and gate stand in one file, and a change to any of them runs the
  evaluation again.

## 6. Prove it: evaluation

Four things to measure, three places to look. Details, the ladder of checks and how to start a suite:
[references/evaluation.md](references/evaluation.md).

| | Result alone | One step | The whole path |
|---|---|---|---|
| **Task completed** | is the money back? *(this decides)* | can't tell | within the step limit? |
| **Quality** | right, clear, friendly? | well formed? | does it use what the tools gave? |
| **Tools** | can't see | right tool, good input? | needed ones called, forbidden ones not? |
| **System** | time and tokens in all | of one call | which step used them? |

- `eval-before-prompt-changes` (CRITICAL) No prompt, tool, model or limit changes without a run before and after.
- `eval-end-state-decides` Check what happened in the world, whole: which order, **how much**, how often. Not what the
  agent says it did. Code limits what a model may touch; whether it picked the right one only this shows.
- `eval-code-first` The cheapest check that can catch it: a rule in code, then a match, then a judge. A judge answers
  **yes, no or unknown** to one question, and is measured against people before it is trusted.
- `eval-nothing-unchecked-passes` (CRITICAL) A question the judge can't answer, a case without a check and a suite without
  cases are not a pass. The first waits for a person, the others are refused.
- `eval-both-sides` As many cases where it must *not* act as where it must, and some that are written to do harm.
- `eval-many-runs` Each case runs several times on a fresh subject. Report how often **all** runs pass where every
  customer must get it right.
- `eval-blind-means-empty` A level leaves out what it can't see.
- `eval-regressions-block` Two suites: regression (stays at 100 %; a test in CI expects `EvaluationSuite.broken` to name
  none) and capability (what it can't do yet, never blocks). A failure from real use becomes a new case.
- `eval-the-evaluators` Test the evaluators on a good and a bad run first, with scripted models.

## 7. What every run leaves behind

- `run-record` (CRITICAL) Each run gives a record: steps, tool calls with input and result, model calls, tokens, time.
  Evaluation, cost and finding a fault all read this one record. It holds what customers wrote: mask or drop personal
  data before it is kept, and give it an end date. The example does not: it keeps nothing.

## Reviewing agent code

1. Which row of table 1 is this, and does the change say why not the one above?
2. Take the worst message you can think of and a model that obeys it. Follow it through the code: what can it reach?
   (`gullibleModel` in the example is this question as a test.)
3. Kill the worker after each step. What happens twice?
4. Where does it stop, and what does the user see then?
5. Which evaluation case would have failed before this change?

A CRITICAL rule broken is a FAIL. Name the rule and the file in the example that shows it done.

---

From the owner's course notes on agentic AI (workflows, state machines, multi-agent systems, evaluation), put together
with our DDD rules. The code is our own.
