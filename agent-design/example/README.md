# Example: a refund desk

A customer writes in their own words. The desk finds out what they want, looks for the order when they gave no number,
decides by the shop's rules, gives the money back or asks a person, and answers.

It has one step that is an agent; the rest is a workflow. No package, no key: a scripted model stands in for the real one.

```
bun test          # 50 tests: the machine, the tool loop, the desk, the evaluation
```

Read in this order:

1. `src/refunds/domain/refund-policy.ts`: the rules, plain code.
2. `src/refunds/application/refund-case.workflow.ts`: the whole case as a state machine, on one page.
3. `src/refunds/application/read-message.ts` and `write-reply.ts`: a model step with its gate.
4. `src/refunds/application/order-finder.ts`: an agent: its role, two tools, how it answers, where it stops.
5. `src/workflow/workflow-runner.ts` and `src/agent/agent.ts`: what runs them. Nothing about refunds in there.
6. `src/refunds/evaluation/refund.cases.ts`: what a good run is. Then `src/evaluation/`: who checks it.
7. `src/refunds/refund-case.test.ts`: a worker that dies at every step, two workers at once, a case an older
   version left half way, a model that believes everything, one that can't do its work, one that is down.

**In a NestJS project** the shapes stay and the edges change: `HandleRefundCase` becomes a command handler with
`@ValidateWith`, run by a job; the ports become injection tokens; `MemoryShop` becomes repositories on the database
(`refundOnce` is an insert with a unique key on the order, `CaseStore.save` an update `where done < :done`); the `Model` adapter wraps the provider's SDK; a tool's
`parse` and `input` both come from one zod schema.

**Left out on purpose:** a real `Model` adapter, replaying recorded answers, masking personal data in the record and the
stored state, and metrics. The project has those.
