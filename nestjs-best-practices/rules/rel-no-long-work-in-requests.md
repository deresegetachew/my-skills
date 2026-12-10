---
title: Never Do Slow or Unbounded Work Inside an HTTP Request
impact: CRITICAL
impactDescription: Long requests time out at the proxy, keep running after the user leaves, and do not scale
tags: reliability, async, queues, http
---

## Never Do Slow or Unbounded Work Inside an HTTP Request

A request handler validates, records intent, enqueues a durable job and answers. It never waits for slow or unbounded work. That means:
- a call to a slow external service, such as a report provider or a language model;
- file processing: imports, exports, conversions;
- fan-out to third parties;
- anything that can take more than about a second, or whose duration you don't control.

Proxies and load balancers cut requests at 30–60 s. The work keeps running, and may keep costing money. The user sees an error. One slow dependency then holds a connection per user.

**The test:** if the handler awaits something whose duration depends on another system's speed or on input size, it belongs in a worker.

**Incorrect (a large import runs while the request waits):**

```typescript
@Post(':id/imports')
async import(@Param('id') id: string, @Body() dto: ImportDto) {
  // Can run for minutes; the proxy returns 504 at 30 s while the import keeps going.
  const result = await this.importer.run(id, dto.fileKey);
  return result;
}
```

**Correct (accept, enqueue in the same transaction, answer 202, report progress):**

```typescript
@Post(':id/imports')
@HttpCode(202)
async import(@Param('id') id: string, @Body() dto: ImportDto) {
  const runId = await this.commandBus.execute(new StartImportCommand(id, dto.fileKey));
  return { runId, status: 'queued' }; // the client polls GET /runs/:runId or listens on SSE
}

// Handler: one transaction writes the run row and enqueues the job (outbox or the queue's own table).
// Worker: runs the import with a hard deadline, retries with backoff, writes the result, idempotent on runId.
```

Rules:
- **Accept and answer:** the request answers within its budget (aim for under 1 s), with `202` and an id when work is queued.
- **Progress:** the client gets progress through polling or SSE, never a held-open request.
- **Workers:** slow calls and batch jobs run only in workers, with a deadline (`AbortSignal.timeout`), capped retries, validation of what comes back, and a log of what each run cost when the call is paid for.
- **Failure:** a failed or timed-out job leaves a visible state ("failed, retry") and never hangs silently.

One way to do it: a queue with workers ([micro-use-queues](micro-use-queues.md)): for example BullMQ on Redis through `@nestjs/bullmq`, or pg-boss on Postgres. The job is enqueued through the outbox, or in the same transaction when the queue's table lives in the same database ([rel-transactional-outbox](rel-transactional-outbox.md)).

Reference: [rel-timeouts-everywhere](rel-timeouts-everywhere.md), [rel-transactional-outbox](rel-transactional-outbox.md), [NestJS Queues](https://docs.nestjs.com/application/queues)

**How to check it:**
- An e2e test with a fake dependency that never answers asserts the endpoint still answers `202` within its budget.
- A test follows the returned id to a final state, and to a visible failed state when the job fails.
- Review: no handler awaits a port whose duration another system controls.
