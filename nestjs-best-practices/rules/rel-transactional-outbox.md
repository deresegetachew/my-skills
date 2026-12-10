---
title: Side Effects Go Through a Transactional Outbox and a Durable Queue
impact: CRITICAL
impactDescription: Without it, effects are lost on crash, sent twice, or sent for data that rolled back
tags: reliability, outbox, eventual-consistency, queues, idempotency
---

## Side Effects Go Through a Transactional Outbox and a Durable Queue

Saving data and publishing an event are two writes to two systems. No transaction spans both. This is the dual-write problem:
- **Save, then publish:** a crash between the two loses the event.
- **Publish, then save:** a failed save leaves an event for data that does not exist.
- **Retry the publish on error:** a timeout after a successful send looks like a failure, and the retry sends it twice.

Anything that publishes from memory has this problem: `EventEmitter2`, `ClientProxy.emit()`, the CQRS `EventBus`, a call to a queue on its own connection.

The fix is to turn the event into a row. Record the intent **in the same transaction** as the change. A relay then publishes committed rows, retries failures with backoff, and moves what never succeeds to a dead-letter table. Use it when a state change must cause something elsewhere:
- an email or webhook;
- a billing sync;
- a cache purge or a search index update;
- another module's or another service's reaction.

This is eventual consistency done on purpose.

**Incorrect (inline effect after commit; lost on crash, no retry):**

```typescript
await this.repo.save(account);                    // committed
await this.billing.setQuantity(account.id, n);    // throws → logged, never retried → billing drifts
this.eventEmitter.emit('account.changed', account); // a crash before this line loses the event
```

**Correct (a plain outbox table and a relay; no package needed):**

```typescript
// outbox: id uuid primary key, seq bigserial, topic, key, payload jsonb, attempts int,
//         next_attempt_at, leased_until, lease_token, published_at
await this.db.transaction(async (tx) => {
  await this.accounts.save(tx, account);
  await tx.query(
    `INSERT INTO outbox (id, topic, key, payload) VALUES ($1, $2, $3, $4)`,
    [randomUUID(), 'account.changed', account.id, { version: 1, accountId: account.id }],
  );
}); // the row commits with the account, or rolls back with it

// Relay: a worker, on any number of instances. Claim with a lease, publish outside the transaction.
const claimed = await this.db.query(
  `UPDATE outbox SET leased_until = now() + interval '30 seconds', lease_token = $1
    WHERE id IN (SELECT id FROM outbox
                  WHERE published_at IS NULL AND next_attempt_at <= now()
                    AND (leased_until IS NULL OR leased_until < now())
                  ORDER BY seq LIMIT 50 FOR UPDATE SKIP LOCKED)
   RETURNING id, topic, payload, attempts`,
  [token],
);
for (const message of claimed.rows) {
  try {
    await this.publisher.publish(message, AbortSignal.timeout(10_000)); // shorter than the lease
    await this.db.query(`UPDATE outbox SET published_at = now() WHERE id = $1 AND lease_token = $2`, [message.id, token]);
  } catch (error) {
    await this.outbox.rescheduleOrDeadLetter(message, token, error);    // backoff with jitter, then dead letter
  }
}
```

A queue whose table lives in the same database, and whose enqueue can run on your transaction, can be the outbox and the queue at once. A queue that enqueues on its own connection (Redis, or its own pool) cannot: that is the second write again. In that case keep the outbox, and let the relay add the job with the message id as the job id, so a republished message is not added twice.

Rules:
- **Same transaction:** every cross-system or cross-module effect is recorded in the transaction that made the change. Never "save, then call". Pass the transaction handle, never the root database handle: a row written in autocommit is the dual write again.
- **Nothing is published inside the transaction.** The relay publishes after commit ([rel-no-network-in-transactions](rel-no-network-in-transactions.md)).
- **Payloads:** a payload is a snapshot taken when the row is written. Give it a version: a message written by the previous release can be delivered after a deploy.
- **One message per destination.** The same event for two destinations is two rows in the same transaction.
- **Order:** messages that share a key are published in the order they were added. Give each ordered stream its own key. A retrying message holds back the rest of its key.
- **At least once:** the guarantee is at-least-once delivery. Every consumer is idempotent ([rel-idempotent-consumers](rel-idempotent-consumers.md)). A handler reads the current state when it can, rather than trusting an old payload.
- **Retries and dead letters:**
  - Retries back off exponentially, with jitter and a cap. Size them to how long the downstream can be down.
  - An error that cannot succeed later goes to the dead-letter table at once.
  - Dead letters keep the error of each attempt, raise an alert ([obs-traces-metrics-alerts](obs-traces-metrics-alerts.md)), and can be requeued by a person, with the same id. Protect those routes: dead letters hold full payloads.
- **Several instances:** relays claim with a lease and a token. A later write for a message must present the token, so a relay that stalled past its lease cannot overwrite the one that took over. Keep the publish timeout well below the lease.
- **Watch the lag:** alert on the age of the oldest unpublished message, and on the count of dead letters.
- **Shutdown:** the relay stops claiming, finishes its publishes and releases its leases ([devops-graceful-shutdown](devops-graceful-shutdown.md)).
- **Events between modules:** modules react to each other through these events, not by importing each other's internals.

One way to do it: [`@nestjs/outbox`](https://docs.nestjs.com/reliability/outbox) implements this: `outbox.add(tx, { topic, payload })` inside your transaction, `@OnOutboxMessage(topic, { consumer })` handlers with an inbox, a relay with leases, and a dead-letter service. Postgres queues such as pg-boss or Graphile Worker are another way, when the enqueue runs on your transaction.

Reference: [rel-durable-background-work](rel-durable-background-work.md), [rel-shared-store-not-memory](rel-shared-store-not-memory.md), [arch-use-events](arch-use-events.md), [micro-use-queues](micro-use-queues.md)

**How to check it:**
- A test fails the transaction after the message was added, and asserts nothing is published.
- A test stops the relay after it published and before it recorded that, restarts it, and asserts the consumer's effect happened once.
- A test with a handler that always fails asserts the message reaches the dead-letter table, with an alert.
- Lint: no `emit(`, `publish(` or queue `add(` on an in-memory or separate connection in a command handler, for an effect that must not be lost.
