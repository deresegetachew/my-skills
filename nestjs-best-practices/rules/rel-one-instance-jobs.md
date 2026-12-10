---
title: A Scheduled Job Runs on One Instance, and Does Not Overlap Itself
impact: CRITICAL
impactDescription: Every instance fires every cron job; three instances export, bill or email three times
tags: reliability, scheduling, cron, locks, leases, fencing, scaling
---

## A Scheduled Job Runs on One Instance, and Does Not Overlap Itself

`@nestjs/schedule` runs every `@Cron()`, `@Interval()` and `@Timeout()` job in every process. With three instances a nightly job runs three times. And a job that takes longer than its interval starts again beside itself.

The usual fixes have holes:
- A `RUN_JOBS=true` instance works until a rolling deploy has two of them, or that instance is the one that dies.
- A key set in Redis with a TTL works until its holder pauses for longer than the TTL. Another instance takes the key, and the first one wakes up and finishes its run.

A job needs a **lease** that its holder keeps renewing in a store every instance shares, and a **fencing token** on the writes that cannot be undone.

**Incorrect (runs once per instance, and overlaps itself):**

```typescript
@Cron('0 2 * * *')
async exportInvoices() {
  await this.accounting.send(await this.invoices.forYesterday()); // three instances, three exports
}
```

**Correct (a lease row in the shared database; no package needed):**

```typescript
// job_leases: primary key (key); columns holder, token bigint, expires_at
@Cron('0 2 * * *')
async exportInvoices() {
  const lease = await this.db.query(
    `INSERT INTO job_leases (key, holder, token, expires_at)
     VALUES ($1, $2, 1, now() + interval '30 seconds')
     ON CONFLICT (key) DO UPDATE
       SET holder = $2, token = job_leases.token + 1, expires_at = now() + interval '30 seconds'
       WHERE job_leases.expires_at < now()
     RETURNING token`,
    ['invoices:nightly-export', this.instanceId],
  );
  if (lease.rowCount === 0) return;          // another instance holds it: skip this tick
  const token = lease.rows[0].token;         // grows with every acquisition

  // Renew every ttl / 3 while running. Abort the run when a renewal is refused.
  await this.leases.whileHeld('invoices:nightly-export', this.instanceId, async (signal) => {
    const invoices = await this.invoices.dueForExport(signal);   // what is due, not "yesterday"
    await this.exports.write(invoices, token);                   // fenced: see below
  });
}
```

```sql
-- A fenced write: a holder that paused past its lease cannot overwrite a newer run.
UPDATE stock SET in_stock = $1, fencing_token = $2
 WHERE product_id = $3 AND fencing_token <= $2;
```

Rules:
- **One instance per tick:** the first instance to fire takes the lease. The others skip the tick. Nothing is queued.
- **No overlap:** a tick that finds the previous run still going is skipped.
- **A stable key:** name the lease yourself. A key derived from the class or method name changes on a rename, and during a rolling deploy the old and new instances each run the job.
- **Renew, and listen:** the holder renews at a third of the TTL, and aborts the run when a renewal fails. Pass the abort signal to what the job calls.
- **Fence what cannot be undone:** a lease cannot stop a holder that is paused. Write the token in the same statement as the data, and refuse a lower one.
- **Do what is due:** missed ticks are not caught up. A crashed owner costs up to one TTL of ticks. Write the job so the next run picks up everything outstanding.
- **Shutdown:** hand the lease back on shutdown, so the next tick anywhere takes it at once ([devops-graceful-shutdown](devops-graceful-shutdown.md)).
- **Know it ran:** a job that silently stops being scheduled raises no error. Alert when a named job has not reported within its expected window ([obs-traces-metrics-alerts](obs-traces-metrics-alerts.md)).

One way to do it: [`@nestjs/locks`](https://docs.nestjs.com/reliability/locks) adds `@OnOneInstance({ key })` and `@WithoutOverlapping()` next to `@Cron()`, and gives the job its `fencingToken` and `signal` through `LocksContext`. A queue's own scheduler (BullMQ's `Queue#upsertJobScheduler()`, a Postgres queue's cron) is another way to get one run across instances.

Reference: [Task scheduling: running on several instances](https://docs.nestjs.com/application/task-scheduling#running-on-several-instances), [rel-durable-background-work](rel-durable-background-work.md)

**How to check it:**
- A test starts two application instances on one database, fires the same tick on both, and asserts one run.
- A test holds a run open through the next tick, and asserts the tick is skipped.
- A test pauses a holder past its lease, lets a second instance write, resumes the first, and asserts the stale write is refused.
- Lint: no `@Cron`, `@Interval` or `@Timeout` method without a lease, in a service that can run more than one instance.
