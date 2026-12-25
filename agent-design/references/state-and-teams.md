# State, memory and teams of agents

## Three lives of state

| | Lives | Kept in | Example |
|---|---|---|---|
| The run's state | one run | the workflow's state, plain data, saved after each step | `RefundCaseState` |
| The conversation | one visit | its own store, cut to what the next step needs | the messages of a tool loop |
| What is known | for good | the domain's own repositories | orders, refunds |

- "Persistent" means it is there after a restart. A map in memory is not.
- What an agent "remembers" about a customer is business data: it goes through a repository, with an owner, a purpose
  and an end date, like any other personal data.
- Clear an agent's own memory between two people. In the example an agent is made new for every run.

## Two at once

The classic fault is **check, then act**: two agents read "10 kg in stock", both take 6. Each did the right thing.

1. **Check and change in one step**, inside the tool: one statement with the condition in it, or a unique key. The tool
   refuses and changes nothing when the condition fails (`refundOnce`).
2. Where the step must wait for something in between: a number that must still be the same, or lower, when it saves
   (`CaseStore.save` compares the steps done), or a lock on the row.
3. When they conflict, a rule decides (first wins), or it starts over with fresh data, or a person does.

Never rely on "only one runs at a time" unless code makes it so.

## When a step fails

In this order: **try again** (only what is safe to repeat and only passing faults, in one layer: the adapter) →
**another way** → **undo** what was done before it → **a person** → **say clearly** what happened and what comes next.
Write the undo when you write the step, not when it is first needed.

## A team: only when one agent is not enough

Good reasons: a list of tools so long that it picks wrong; two jobs with instructions that pull apart (write and check);
parts that can run at the same time; data that only one of them may see. "It is a big task" is not one: that is a
workflow.

- **Draw it first**: boxes for agents, tools and people; arrows for what travels. Every box is reached, none is a dead
  end, no two do the same job.
- **An orchestrator** hands out the work and holds the state. It is a **workflow in code** when the order is known, and
  an agent only when the order is open. Agents that pass work to each other without one are harder to follow and to
  stop: avoid them.
- **Shapes**: one after another (each needs the last one's result), at the same time (none needs another's), one of
  several (a label decides), make and check (a second one judges, a few rounds at most), one that splits the work and
  joins it.
- **A label is a closed list** (a value object), checked before code branches on it, with a way out for "none of these".
- **What travels** is a typed value, only what the receiver needs: add what it lacks, drop what it must not see, and
  put it in its words. Never a whole conversation.
- **Shared state changes only through tools that check it.** An agent never writes it directly.
- **One limit for the whole team**: tokens, time and steps are counted together, not each for itself.
- Each agent has its own evaluation, and the team has one. The team's decides.

## Looking things up (retrieval)

- A search is a tool like any other: it says what it covers, and gives back its sources with each piece.
- Who may see a document is decided by code **before** the search, not by the prompt after it.
- Answers name their source, and a gate or a check makes sure the source says it. No source found is an answer too.
