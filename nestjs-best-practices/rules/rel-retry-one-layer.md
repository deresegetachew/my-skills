---
title: Retry at One Layer, and Only What Is Safe to Repeat
impact: HIGH
impactDescription: Retries at every layer multiply load on a dependency that is already failing, and repeat side effects
tags: reliability, retries, backoff, idempotency, resilience
---

## Retry at One Layer, and Only What Is Safe to Repeat

A retry helps when the failure is short and the call is safe to run twice. It hurts when three layers each retry three times: one user action becomes 27 calls to a service that is already struggling. And a timeout does not mean the call failed. It may have gone through.

**Incorrect (retries stacked, on a call that is not safe to repeat):**

```typescript
const client = new ProviderClient({ maxRetries: 3 });            // layer 1: the SDK

async createShipment(order: Order) {
  return retry(() => client.shipments.create(order), { attempts: 3 }); // layer 2: no key, so a timeout books twice
}
// layer 3: the queue runs this job with attempts: 5
```

**Correct (one layer owns the retry; the call carries a key):**

```typescript
const client = new ProviderClient({ maxRetries: 0, timeout: 2_000 }); // the SDK does not retry

// The job queue (or the outbox) owns the retry: backoff with jitter, a cap, then a dead letter.
async createShipment(order: Order, signal: AbortSignal) {
  return client.shipments.create(
    { reference: order.id, items: order.items }, // the provider deduplicates by reference
    { signal },
  );
}
```

Rules:
- **One layer:** retry at the entrypoint, in the service, or in the queue. Pick one, and turn off the retries in the SDKs and HTTP clients underneath.
- **Safe by default:** retry reads freely. Retry a write only when running it twice is harmless: the downstream deduplicates by a key, or the write is a conditional update. Say so in the code.
- **Messages too:** a message or event handler has no `GET` or `POST` to tell you. Treat it as unsafe until it is idempotent ([rel-idempotent-consumers](rel-idempotent-consumers.md)).
- **Backoff:** exponential, with jitter and a cap. Retries in lockstep arrive as a new spike.
- **Do not retry what cannot succeed:** a validation error, a refused address or a missing record goes straight to a dead letter or back to the caller. Client errors are not outages.
- **Fit the budget:** attempts × timeout, plus backoff, fits inside the caller's timeout ([rel-timeouts-everywhere](rel-timeouts-everywhere.md)).
- **Honour `Retry-After`** when a server sends it.

One way to do it: [`@nestjs/resilience`](https://docs.nestjs.com/reliability/resilience) retries only safe methods (`GET`, `HEAD`, `OPTIONS`, GraphQL queries) unless the handler says `@Retry({ idempotent: true })`. On message handlers only a `@Retry()` on the handler itself turns retries on.

Reference: [rel-circuit-breaker-bulkhead](rel-circuit-breaker-bulkhead.md), [rel-idempotency-keys](rel-idempotency-keys.md)

**How to check it:**
- A test with a fake dependency that fails twice counts the calls: exactly the attempts of one layer.
- A test with a fake that answers after the timeout asserts the write happened once downstream.
- Lint or review: an SDK client is built with its retries off wherever a queue or a policy retries above it.
