---
title: Every Outbound Call, Query and Server Socket Has a Timeout
impact: CRITICAL
impactDescription: A missing timeout turns one slow dependency into an outage
tags: reliability, timeouts, retries, circuit-breaker, http, database
---

## Every Outbound Call, Query and Server Socket Has a Timeout

SDK defaults are minutes, or forever. One hung dependency then holds every request, connection and worker slot until the whole service stops. Set an explicit budget everywhere, and fail fast with a clear error.

**Incorrect (defaults everywhere):**

```typescript
const mail = new MailClient({});                         // no request timeout
const model = new ModelClient();                         // the SDK default is minutes
const pool = new Pool({ connectionString });             // unbounded pool, no statement timeout
await fetch(url);                                        // waits forever
await app.listen(3000);                                  // Node default server timeouts
```

**Correct (explicit budgets, retries with backoff, breakers):**

```typescript
const mail = new MailClient({ connectTimeout: 2_000, requestTimeout: 5_000 });
const model = new ModelClient({ timeout: 120_000, maxRetries: 0 });   // only called from workers; the job retries
const pool = new Pool({ connectionString, max: 20, idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000, statement_timeout: 10_000 });
await fetch(url, { signal: AbortSignal.timeout(5_000) });

const server = app.getHttpServer();
server.requestTimeout = 30_000;
server.headersTimeout = 35_000;
server.keepAliveTimeout = 65_000;   // longer than the load balancer's idle timeout
```

Rules:
- **Timeouts:**
  - Every outbound client gets a connect timeout and a total timeout, set from config, never left to the SDK default: HTTP, SDKs, mail, storage, CDN, models, billing.
  - The database pool has a `max`, and a connection and `statement_timeout`. Long reports run in workers, with their own higher limit.
  - The HTTP server sets `requestTimeout`, `headersTimeout` and `keepAliveTimeout`. A global interceptor cuts handlers at the request budget.
- **A time budget, end to end:** time per attempt, times the number of attempts, plus backoff, fits inside the caller's timeout and the load balancer's. Work it out per route, and write it down next to the setting.
- **Cancel, don't just stop waiting:** every method that does I/O takes an `AbortSignal` and passes it on, to `fetch`, the database driver, the SDK. Without it the timed-out work keeps running in the background, and its result is dropped.
- **Microservice calls:** every `client.send()` has a timeout (the RxJS `timeout` operator). It waits forever otherwise.
- **A timeout is a 504**, not a 408. A 408 blames the client, and some clients and proxies repeat it automatically, even for a `POST`.
- **Retries and breakers:**
  - Retries are only for safe or idempotent calls, at one layer ([rel-retry-one-layer](rel-retry-one-layer.md)).
  - Calls a user waits on get a circuit breaker, so a down dependency fails in milliseconds, not seconds ([rel-circuit-breaker-bulkhead](rel-circuit-breaker-bulkhead.md)).
- **Errors:** a timeout produces a typed error the caller can act on, and a plain error the client can act on, and a log line with the dependency's name and the time it took.

One way to do it: [`@nestjs/resilience`](https://docs.nestjs.com/reliability/resilience) puts a timeout on a handler with `@Timeout('1.5s')` and hands the handler the attempt's `AbortSignal`. `AbortSignal.timeout()` and the client's own timeout options, as above, need no package.

Reference: [rel-no-long-work-in-requests](rel-no-long-work-in-requests.md), [obs-traces-metrics-alerts](obs-traces-metrics-alerts.md), [Microservices: handling timeouts](https://docs.nestjs.com/microservices/basics#handling-timeouts)

**How to check it:**
- Each adapter's contract test proves the timeout against a fake that never answers, and asserts the fake saw the abort.
- A test adds up the route's budget (attempts × timeout + backoff) and compares it with the configured caller timeout.
- Lint: no `fetch(` without a `signal`, no `client.send(` without `timeout(`, no client constructed without a timeout option.
