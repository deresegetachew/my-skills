---
title: Fail Fast with a Breaker, and Cap Heavy Work
impact: HIGH
impactDescription: Without them one slow dependency or one heavy route takes every request down with it
tags: reliability, circuit-breaker, bulkhead, fallback, resilience
---

## Fail Fast with a Breaker, and Cap Heavy Work

A timeout limits how long one call waits. When a dependency is down, every call still waits that long. A **circuit breaker** stops calling it for a while and fails at once. A **bulkhead** caps how many runs of a heavy operation happen at the same time, so they cannot starve everything else. A **fallback** gives a useful answer in place of an error.

**Incorrect (every request waits for a dependency that is known to be down):**

```typescript
@Get(':id/shipping-quotes')
async quotes(@Param('id') id: string) {
  return this.carrier.getQuotes(id); // 2 s per request, for as long as the carrier is down
}

@Get('export')
async export() {
  return this.orders.exportCsv();    // twenty at once slow the whole service
}
```

**Correct (one breaker per dependency, a cap on the heavy route, a cheap fallback):**

```typescript
// One breaker object per dependency, shared by every caller of that dependency.
async quotes(order: Order): Promise<ShippingQuote[]> {
  try {
    return await this.carrierBreaker.run((signal) => this.carrier.getQuotes(order, signal)); // has a timeout inside
  } catch (error) {
    if (error instanceof BreakerOpenError) return this.flatRateQuotes(order); // local data only
    throw error;
  }
}

async export() {
  return this.exportSlots.run(() => this.orders.exportCsv()); // 2 at a time, a short queue, then 503
}
```

Rules:
- **One breaker per dependency**, shared by every route, handler and job that calls it. Not one per call site.
- **A breaker needs a timeout.** It learns only from calls that finish. A call that hangs is never counted.
- **Tune it to the dependency:** enough calls in the window that two errors at night do not open it, and an open time close to how long the dependency takes to recover. Client errors (4xx) are not failures.
- **Open means 503**, with `Retry-After`. A full bulkhead is also a 503, not a 429: the server is at capacity for everyone.
- **Fallbacks are cheap and independent.** A fallback never calls the dependency it stands in for. Use it only where a degraded answer is acceptable.
- **State is per process.** With several instances each one has its own breaker and its own bulkhead limit. Size the limits per instance.
- **Alert on transitions:** a breaker opening, and a bulkhead rejecting requests ([obs-traces-metrics-alerts](obs-traces-metrics-alerts.md)).

One way to do it: [`@nestjs/resilience`](https://docs.nestjs.com/reliability/resilience) has these as decorators on controllers, resolvers, message handlers and gateways, for example `@Timeout('1.5s')`, `@Bulkhead({ maxConcurrent: 2, maxQueue: 3, queueTimeout: '10s' })` and `@Fallback('flatRateQuotes')`, with named presets per dependency. The same settings exist as policy objects for code inside services. A small wrapper of your own works too; either way it is one shared policy, not code per call site.

Reference: [rel-timeouts-everywhere](rel-timeouts-everywhere.md), [rel-retry-one-layer](rel-retry-one-layer.md)

**How to check it:**
- A test fails the fake dependency until the breaker opens, then asserts the dependency is no longer called and the route answers at once.
- A test holds the heavy operation open and asserts the request over the limit gets a 503.
- A test asserts the fallback runs without touching the dependency.
