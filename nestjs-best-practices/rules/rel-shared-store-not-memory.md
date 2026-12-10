---
title: Reliability State Lives in a Shared Store, Never in the Instance
impact: CRITICAL
impactDescription: State kept in memory or on the container's disk disappears with the instance, and is invisible to the others
tags: reliability, storage, migrations, deployment, scaling
---

## Reliability State Lives in a Shared Store, Never in the Instance

Outbox messages, idempotency records, locks, process state and inbox records exist to survive a crash and to be seen by every instance. In memory they do neither. On the container's disk (a file, SQLite) they go away when the task is replaced.

**Incorrect:**

```typescript
const seen = new Map<string, Receipt>();   // idempotency records: lost on deploy, one per instance
const pending: OutboxMessage[] = [];       // unpublished messages: lost on a crash
const locks = new Set<string>();           // every instance thinks it holds the lock
```

**Correct:**

```typescript
// Tables in the application's own database, created by its migrations:
//   outbox, outbox_dead_letters, inbox, idempotency_keys, job_leases, process instances
// The outbox and process tables must be in the same database as the business rows: they commit together.
// Idempotency records and locks may live in Redis instead, when it is configured to keep them.
```

Rules:
- **A database server, shared by all instances.** Even with one instance: a restart is enough to lose in-memory records.
- **Same database for what commits together:** the outbox and the process state are written in the business transaction, so they live where the business rows live.
- **Refuse to start without it:** in production, fail startup when the store is missing or in memory. An in-memory default is for tests and local runs.
- **Migrate before the new version starts:** create these tables through the project's migrations ([db-use-migrations](db-use-migrations.md)). In production the application does not migrate at startup: a schema that is behind fails it. CI checks the migration status.
- **Redis, if used:** persistence on, and no eviction (`maxmemory-policy noeviction`). An evicted idempotency record is a double charge; an evicted lock is two holders. Give each service its own key prefix.
- **Size the pool:** relays, renewals and claims each take a connection for a short statement. Count them next to the request load.
- **Clocks:** leases compare times written by different hosts. Keep the hosts on NTP, and the lease well above any skew.
- **Prune:** inbox and idempotency records are deleted on a schedule, after their window.
- **Test the store itself:** run its tests concurrently, against the database engine and major version used in production.

One way to do it: the NestJS packages for the [outbox](https://docs.nestjs.com/reliability/outbox), [idempotency](https://docs.nestjs.com/reliability/idempotency), [locks](https://docs.nestjs.com/reliability/locks) and [workflows](https://docs.nestjs.com/reliability/workflows) each take a store on your database, refuse an in-memory store in production unless told otherwise, and ship a contract test suite for a store of your own.

Reference: [rel-durable-background-work](rel-durable-background-work.md), [db-use-migrations](db-use-migrations.md)

**How to check it:**
- A startup test with production settings and no store asserts the application refuses to start.
- A CI step fails when a migration is pending.
- A test writes a record through one application instance and reads it through a second.
- Lint: no module-level `Map`, `Set` or array used as a queue, lock or dedupe record in application code.
