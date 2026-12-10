---
title: No In-Memory Background Work, Timers or Dedupe
impact: CRITICAL
impactDescription: In-process work vanishes on deploy and doubles with a second replica
tags: reliability, background-jobs, scheduling, scaling
---

## No In-Memory Background Work, Timers or Dedupe

Work that outlives the request must survive a restart, and must run once when there are two replicas. In-process promises, `setTimeout` or `setInterval` schedulers, in-memory retry loops and in-memory "already running" sets fail both tests.
- A deploy drops the work.
- A second replica runs it again, and pays for it twice.

**Incorrect:**

```typescript
void this.buildReport(reportId);                  // fire-and-forget: lost on restart
const running = new Set<string>();                // dedupe per process only
setTimeout(() => this.purgeCache(paths), 30_000); // retry held in memory
setInterval(() => this.sendWeeklyStats(), WEEK);  // runs once per replica
```

**Correct (a durable queue; the calls below are pg-boss on Postgres, one option among several):**

```typescript
await this.queue.send('report.build', { reportId }, { singletonKey: `report:${reportId}` });
await this.queue.send('cache.purge', { paths }, { retryLimit: 10, retryBackoff: true });
await this.queue.schedule('stats.weekly', '0 7 * * MON', {}, { tz: 'UTC' });   // one run cluster-wide
```

Rules:
- **No in-process background work:** no `void promise`, no un-awaited background calls, no in-memory retry loops in request or application code. Background work is a durable job.
- **Schedules:** use the queue's cron, or a lease, so they run once across replicas ([rel-one-instance-jobs](rel-one-instance-jobs.md)). Never `setInterval` or chained `setTimeout`. A plain `@Cron()` runs on every instance.
- **Dedupe:** use the queue's singleton keys, a unique constraint, or a lease row. Never an in-memory Set or Map ([rel-shared-store-not-memory](rel-shared-store-not-memory.md)).
- **Processes with several steps** are durable state too ([rel-durable-process](rel-durable-process.md)).
- **Shutdown:** graceful shutdown stops taking new jobs and finishes or releases the current ones ([devops-graceful-shutdown](devops-graceful-shutdown.md)).

One way to do it: a queue that keeps its jobs in a shared store, for example pg-boss on Postgres (shown above) or BullMQ on Redis through [`@nestjs/bullmq`](https://docs.nestjs.com/application/queues). For schedules, the queue's own scheduler or a lease ([`@nestjs/locks`](https://docs.nestjs.com/reliability/locks) is the official package for it).

**How to check it:**
- A test restarts the worker in the middle of a job, and asserts the job is picked up again.
- A test runs two workers on the same key, and asserts one run.
- Lint: no `void` promise, `setInterval` or chained `setTimeout` in request or application code.
