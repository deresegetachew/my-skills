---
title: Unsafe Endpoints Take an Idempotency Key
impact: CRITICAL
impactDescription: A client that retries after a lost response charges, creates or sends twice
tags: reliability, idempotency, http, api, payments, retries
---

## Unsafe Endpoints Take an Idempotency Key

A client cannot tell a lost request from a lost response, so it retries. Without protection the retry either fails ("already paid") or runs the handler a second time while the first is still in flight.

The client generates one key per attempt and sends it with every retry, in the `Idempotency-Key` header. The server runs the handler once per key, stores the result, and answers every retry with that result.

**Incorrect (a state check alone; two concurrent retries both pass it):**

```typescript
@Post(':id/pay')
async pay(@Param('id') id: string, @Body() dto: PayOrderDto) {
  const order = await this.orders.findOne(id);
  if (order.status !== 'pending') throw new ConflictException('Already paid');
  return this.payments.charge(order, dto); // both requests reach this line
}
```

**Correct (one run per key, kept in a shared table):**

```typescript
// idempotency_keys: primary key (scope, key); columns fingerprint, status, response, expires_at
@Post(':id/pay')
async pay(@Param('id') id: string, @Body() dto: PayOrderDto,
          @Headers('idempotency-key') key: string, @CurrentUser() user: User) {
  if (!key) throw new BadRequestException('Idempotency-Key header is required');

  const claimed = await this.keys.claim({ scope: user.id, key, fingerprint: hash('POST', `/orders/${id}/pay`, dto) });
  // claim() is INSERT ... ON CONFLICT DO NOTHING, then a read of the row that won
  if (claimed.state === 'completed') return claimed.response;          // replay the stored result
  if (claimed.state === 'in-flight') throw new ConflictException('Request in progress'); // with Retry-After
  if (claimed.state === 'mismatch') throw new UnprocessableEntityException('Key reused for another request');

  try {
    const receipt = await this.payments.charge(id, dto, { idempotencyKey: `${user.id}:${key}` });
    await this.keys.complete(user.id, key, receipt);
    return receipt;
  } catch (error) {
    await this.keys.settle(user.id, key, error); // store a 4xx, release the key on a 5xx
    throw error;
  }
}
```

In a real application this lives in one interceptor, not in each handler.

Rules:
- **Required where it matters:** every endpoint that moves money, or creates something a user would notice twice, rejects a request without a key.
- **Scoped to the caller:** keys are namespaced per user or tenant. Without a scope, one user's key can replay another user's response.
- **Shared store:** the records live in the database or in Redis, even for one instance. In memory they are lost on every deploy ([rel-shared-store-not-memory](rel-shared-store-not-memory.md)).
- **What is stored:** results below 500 are stored and replayed: the same request gets the same answer. A 5xx releases the key, so the client can try again with it.
- **Lifetimes:** the record lives longer than the client keeps retrying. The in-flight lock only needs to cover a crash, and is renewed while the handler runs.
- **Downstream:** pass the provider a key derived from the caller and the idempotency key. That covers a failure after the charge and before the record is written.
- **Keep the state check:** a key deduplicates the retries of one attempt. Two taps make two keys. Keep the check in the service, ideally as a conditional update (`UPDATE ... WHERE status = 'pending'`).
- **Sensitive responses:** encrypt stored responses that hold personal or payment data. Keep them small.
- **Browsers:** for cross-origin clients, add `Idempotency-Key` to the CORS allowed headers, and expose `Retry-After` (from the docs page's production checklist: "Let browsers send the header").

One way to do it: [`@nestjs/idempotency`](https://docs.nestjs.com/reliability/idempotency) does this with `@Idempotent({ required: true })` on the handler and a `scope` function on the module, for HTTP routes, GraphQL mutations and message handlers.

Reference: [rel-idempotent-consumers](rel-idempotent-consumers.md), [rel-retry-one-layer](rel-retry-one-layer.md)

**How to check it:**
- An e2e test sends the same request twice with one key. It asserts one side effect and the same response.
- A test sends it twice at the same time. One runs; the other gets a conflict or the replay.
- A test without a key gets a 400. A test with another user's key runs the handler again.
- Review: list the `POST`, `PUT`, `PATCH` and `DELETE` routes that move money or create records, and check each one.
