---
title: A Multi-Step Process Is Durable State, Not Memory
impact: HIGH
impactDescription: A process held in memory loses its place on every deploy, and repeats or skips its steps
tags: reliability, workflows, sagas, compensation, cqrs, queues
---

## A Multi-Step Process Is Durable State, Not Memory

Some processes take hours or days and span several systems: charge, reserve, wait for a delivery, refund if it never comes. Such a process must survive deploys and crashes, run each side effect once, undo its finished steps when it fails, and show where it stands.

Pick the tool by what the process needs:
- **A job queue** for one unit of background work. A single delayed action ("cancel if not paid within an hour") is a delayed job plus a status column.
- **An in-memory saga or event handler** (`@nestjs/cqrs` sagas, `@OnEvent`) only for a reaction you can afford to lose. They run in memory: an event published just before the process stops never reaches them, and a saga that waits for a second event forgets the first on a restart.
- **A durable workflow** for several steps that wait for timers or outside events, must survive restarts, and must compensate.

**Incorrect (the process lives in one call stack and one timer):**

```typescript
async fulfil(order: Order) {
  await this.payments.charge(order);          // a crash here: charged, nothing reserved
  await this.warehouse.reserve(order);
  setTimeout(() => this.checkDelivered(order.id), THREE_DAYS); // gone on the next deploy
}
```

**Correct (each step is recorded; a restart continues from the record):**

```typescript
// fulfilments: primary key (order_id); columns step, wake_at, updated_at
// Started in the transaction that saves the order, so no order exists without its process.
await this.db.transaction(async (tx) => {
  await this.orders.insert(tx, order);
  await this.fulfilments.start(tx, order.id);            // step = 'charge'
});

// A worker claims rows that are due, runs the current step, and records the next one.
async advance(f: Fulfilment) {
  switch (f.step) {
    case 'charge':
      await this.payments.charge(f.orderId, { idempotencyKey: `${f.orderId}:charge` });
      return this.fulfilments.moveTo(f.orderId, 'reserve');
    case 'reserve':
      await this.warehouse.reserve(f.orderId, { idempotencyKey: `${f.orderId}:reserve` });
      return this.fulfilments.moveTo(f.orderId, 'await-delivery', { wakeAt: inDays(3) });
    case 'await-delivery':                               // woken by the timer: it never arrived
      await this.warehouse.release(f.orderId, { idempotencyKey: `${f.orderId}:release` });
      await this.payments.refund(f.orderId, { idempotencyKey: `${f.orderId}:refund` });
      return this.fulfilments.moveTo(f.orderId, 'refunded');
  }
}
```

Rules:
- **State in the database:** the current step, the wake-up time and the results live in rows. Any process on any host can pick the instance up.
- **Start in the business transaction:** the process starts in the transaction that writes its business rows. Signals work the same way: a webhook updates the row and wakes the process in one transaction, and answers `2xx` only after that commit.
- **Steps run at least once:** pass an idempotency key to every side effect, compensations included. Derive it from the instance and the step.
- **Compensate:** every step that changes another system has an undo, and a failed or cancelled process runs the undos of the steps it finished.
- **Step names are a contract:** an instance that is still running resumes against the code you deploy. Renaming, removing or inserting a step before one that a running instance has passed is a new version. Keep the old version registered until its instances have finished.
- **Signals carry an id** when their sender can run twice, such as a webhook that is retried.
- **Keep the history short:** a process that runs for good continues as a new instance from time to time.
- **Protect what it stores:** the stored inputs and results hold business data. Encrypt them where that data is sensitive, and pick ids that say nothing sensitive.

One way to do it: [`@nestjs/workflows`](https://docs.nestjs.com/reliability/workflows) runs such a process as one `async` method whose steps are journaled in your database. Its page says there is no workflow server to run (introduction). Its CQRS entry point lets events start and signal workflows, so [sagas become durable](https://docs.nestjs.com/recipes/cqrs#durable-sagas). The table and worker above need no package.

Reference: [rel-transactional-outbox](rel-transactional-outbox.md), [rel-idempotency-keys](rel-idempotency-keys.md), [rel-durable-background-work](rel-durable-background-work.md)

**How to check it:**
- A test stops the worker in the middle of a step, starts a new one, and asserts the process finishes with each side effect done once (the fake provider sees one key per step).
- A test fails a late step and asserts the earlier steps were undone.
- A test rolls back the business transaction and asserts no process was started.
- Review: a change to a step name or to the order of steps ships as a new version.
