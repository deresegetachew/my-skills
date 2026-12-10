---
title: Every Consumer Expects the Same Message Twice
impact: CRITICAL
impactDescription: Delivery is at least once; a consumer without a record of what it handled repeats the effect
tags: reliability, idempotency, inbox, messaging, outbox, queues
---

## Every Consumer Expects the Same Message Twice

A relay that crashes after publishing sends the message again. A broker redelivers a message that was not acknowledged. A person requeues a dead letter. So a handler for a message, an event or a job runs at least once, and sometimes twice.

Each consumer keeps an **inbox**: a record of the message ids it has processed. It writes that record in the same transaction as the effect, and skips a message it has already recorded.

**Incorrect (the handler trusts that a message arrives once):**

```typescript
@EventPattern('order.paid')
async onOrderPaid(@Payload() event: OrderPaidEvent) {
  await this.shipments.createFor(event.orderId); // a redelivery books a second shipment
}
```

**Correct (the record and the effect commit together):**

```typescript
@EventPattern('order.paid')
async onOrderPaid(@Payload() event: OrderPaidEvent) {
  await this.db.transaction(async (tx) => {
    // inbox has a primary key on (consumer, message_id)
    const first = await tx.query(
      `INSERT INTO inbox (consumer, message_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      ['shipping', event.eventId],
    );
    if (first.rowCount === 0) return; // already handled: skip
    await this.shipments.createFor(tx, event.orderId);
  });
}
```

Two deliveries that run at the same time meet at the primary key. The second waits for the first transaction, then skips.

Rules:
- **A stable id:** every delivery of a message carries the same id. Derive it from the data (for example `order-paid:<order id>`), or take the id the outbox gave the message. Never generate it per send.
- **Per consumer:** the record is keyed by consumer and message id. Two handlers of one event each handle it once. Keep consumer names stable: a renamed consumer sees every past message as new.
- **Same transaction:** when the effect is a database write, the record commits with it. When the effect is a call to another system, pass that system an idempotency key derived from the message id.
- **In flight:** if the first delivery is still running, do not acknowledge the duplicate. Let the transport redeliver it later.
- **Prune:** delete old records on a schedule. Keep them longer than any redelivery, requeues from the dead-letter table included.
- **Requeue keeps the id:** a dead letter that is requeued keeps its id, so consumers that already handled it skip it.

One way to do it: [`@nestjs/outbox`](https://docs.nestjs.com/reliability/outbox) gives each `@OnOutboxMessage(topic, { consumer })` handler an inbox, and [`@nestjs/idempotency`](https://docs.nestjs.com/reliability/idempotency) puts `@Idempotent()` on an event handler. The table above needs no package.

Reference: [rel-transactional-outbox](rel-transactional-outbox.md), [rel-idempotency-keys](rel-idempotency-keys.md), [micro-use-patterns](micro-use-patterns.md)

**How to check it:**
- A test delivers the same message twice, and asserts one effect.
- A test delivers it twice at the same time, against the real database, and asserts one effect.
- Review: every `@EventPattern`, `@MessagePattern`, queue processor and outbox handler either writes an inbox record or names why a repeat is harmless.
