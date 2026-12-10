---
title: Never Call the Network Inside a Database Transaction
impact: CRITICAL
impactDescription: External effects can't roll back; the system ends up pointing at data that doesn't exist
tags: reliability, transactions, consistency, outbox
---

## Never Call the Network Inside a Database Transaction

A transaction can roll back, but an upload, an email or a payment can't. If you call them inside a transaction and the commit then fails, the outside world holds a state the database never kept. Meanwhile the transaction holds row locks, and a pool connection, for as long as the slowest network call takes.

**Incorrect (charge and upload, then commit):**

```typescript
await this.db.transaction(async (tx) => {
  const order = await this.orders.create(tx, dto);
  const invoice = await this.invoices.render(order);        // CPU-heavy work while holding locks
  await this.fileStore.put(invoice);                        // network
  await this.payments.charge(order.id, order.total);        // network: the customer is charged
  await this.orders.markPaid(tx, order.id);
}); // if this commit fails, the customer paid for an order that does not exist
```

**Correct (commit the decision and an outbox event; effects follow in idempotent jobs, last step last):**

```typescript
await this.db.transaction(async (tx) => {
  const order = await this.orders.create(tx, dto, { state: 'awaiting-payment' });
  await this.outbox.add(tx, new OrderPaymentRequested(order.id));
});
// Worker, retried with backoff:
//   charge with an idempotency key derived from the order id, so a re-run does not charge twice;
//   render and upload the invoice under a key per order, so a re-run overwrites the same object;
//   mark the order paid in its own short transaction, or mark it failed and alert after the last retry.
```

Rules:
- **Inside a transaction:** only database work. No HTTP, SDK, storage, mail, queue publish or `await` on another system, unless that system is the same database (for example a queue table written through the same transaction).
- **After commit:** effects go through the outbox ([rel-transactional-outbox](rel-transactional-outbox.md)). Order the steps so a partial failure leaves a state that still works: prepare first, and make the change visible last.
- **Keep it short:** a transaction lasts milliseconds. Move CPU-heavy work (builds, image processing) out of it, and usually into a worker.
- **Visible states:** the user sees the intermediate state ("awaiting payment") until the effect is done.

One way to do it: an outbox table and a relay ([rel-transactional-outbox](rel-transactional-outbox.md)), or the official [`@nestjs/outbox`](https://docs.nestjs.com/reliability/outbox) package, whose `add()` takes your transaction. A queue whose table lives in the same database and joins your transaction (for example pg-boss on Postgres) works too.

Reference: [rel-transactional-outbox](rel-transactional-outbox.md), [db-use-transactions](db-use-transactions.md)

**How to check it:**
- A test makes the commit fail, and asserts no external fake was called.
- A test makes the external fake fail, and asserts the old state still works and the job is retried.
- Lint: inside a transaction callback, no call on an injected client other than the database (HTTP, SDK, storage, mail, queue on another connection).
