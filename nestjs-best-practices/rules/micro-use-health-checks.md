---
title: Implement Health Checks for Microservices
impact: MEDIUM-HIGH
impactDescription: Health checks enable orchestrators to manage service lifecycle
tags: microservices, health-checks, terminus, kubernetes
---

## Implement Health Checks for Microservices

Implement liveness and readiness probes using `@nestjs/terminus`. Liveness checks determine if the service should be restarted. Readiness checks determine if the service can accept traffic. Proper health checks enable Kubernetes and load balancers to route traffic correctly.

**Incorrect (simple ping that doesn't check dependencies):**

```typescript
// Simple ping that doesn't check dependencies
@Controller('health')
export class HealthController {
  @Get()
  check(): string {
    return 'OK'; // Service might be unhealthy but returns OK
  }
}

// Health check that blocks on slow dependencies
@Controller('health')
export class HealthController {
  @Get()
  async check(): Promise<string> {
    // If database is slow, health check times out
    await this.userRepo.findOne({ where: { id: '1' } });
    await this.redis.ping();
    await this.externalApi.healthCheck();
    return 'OK';
  }
}
```

**Incorrect (liveness checks a dependency, and a check has no timeout):**

```typescript
@Get('live')
@HealthCheck()
liveness() {
  // The database is down, so the orchestrator restarts every container.
  // A restart does not repair a database.
  return this.health.check([() => this.db.pingCheck('database')]);
}
```

**Correct (liveness says the process is alive; readiness checks what the application can't work without):**

```typescript
import {
  HealthCheck,
  HealthCheckService,
  HealthIndicatorService,
  MemoryHealthIndicator,
  TypeOrmHealthIndicator,
} from '@nestjs/terminus';

@Controller('health')
export class HealthController {
  constructor(
    private health: HealthCheckService,
    private db: TypeOrmHealthIndicator,
    private memory: MemoryHealthIndicator,
    private queueHealth: QueueHealthIndicator,
  ) {}

  // Liveness probe - is the process broken? No dependencies here.
  // An answer shows the process is alive. Indicators that look only at the process itself are fine.
  @Get('live')
  @HealthCheck()
  liveness() {
    return this.health.check([
      () => this.memory.checkHeap('memory_heap', '150mb'),
    ]);
  }

  // Readiness probe - can it serve requests right now?
  // Every check has a timeout. An expensive check is cached between probes.
  @Get('ready')
  @HealthCheck()
  readiness() {
    return this.health.check([
      // Slow is 'degraded', not 'down'; no answer within 1 s is 'down'
      () => this.db.pingCheck('database').degradedAfter('200ms').withTimeout('1s'),
      () => this.queueHealth.isHealthy('queue').cacheFor('5s'),
    ]);
  }
}

// Custom indicator: HealthIndicatorService runs the operation and marks it up or down
@Injectable()
export class QueueHealthIndicator {
  constructor(
    private readonly healthIndicatorService: HealthIndicatorService,
    @InjectQueue('emails') private readonly queue: Queue,
  ) {}

  isHealthy(key: string) {
    return this.healthIndicatorService
      .check(key)
      .attempt(() => this.queue.getWaitingCount())
      .withSuccessData((waiting) => ({ waiting }))
      .withTimeout('1s');
  }
}

// Shutdown: Terminus reports 'shutting_down' with a 503 as soon as SIGTERM arrives,
// and delays the shutdown so the orchestrator stops routing traffic first.
// Set the delay slightly longer than the readiness probe interval.
// It needs shutdown hooks: app.enableShutdownHooks() in main.ts.
@Module({
  imports: [
    TerminusModule.forRoot({
      gracefulShutdownTimeoutMs: 6000,
    }),
  ],
  controllers: [HealthController],
  providers: [QueueHealthIndicator],
})
export class HealthModule {}
```

Rules:
- **Liveness has no dependency checks.** If it fails, the container is restarted, and a restart does not repair a database or another service.
- **Readiness checks only what the application can't work without.** A dependency with a fallback or a circuit breaker is not a reason to take the instance out of rotation.
- **Every check has a timeout** (`.withTimeout()`), shorter than the probe's own timeout. Pass the check's `signal` to the operation, so it is cancelled too. The `timeout` option of the built-in indicators and `HttpHealthIndicator` are deprecated: chain `.withTimeout()`, and use `FetchHealthIndicator` for HTTP.
- **Cache expensive checks** (`.cacheFor()`): probes arrive every few seconds.
- **Keep probes out of the request metrics**, and remember that a passing check does not show that anything is being served. Alert on silence and on error rates as well ([obs-traces-metrics-alerts](obs-traces-metrics-alerts.md)).

### Kubernetes Configuration

```yaml
# Kubernetes deployment with probes
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api-service
spec:
  template:
    spec:
      containers:
        - name: api
          image: api-service:latest
          ports:
            - containerPort: 3000
          livenessProbe:
            httpGet:
              path: /health/live
              port: 3000
            initialDelaySeconds: 30
            periodSeconds: 10
            timeoutSeconds: 5
            failureThreshold: 3
          readinessProbe:
            httpGet:
              path: /health/ready
              port: 3000
            initialDelaySeconds: 5
            periodSeconds: 5
            timeoutSeconds: 3
            failureThreshold: 3
          startupProbe:
            httpGet:
              path: /health/live
              port: 3000
            initialDelaySeconds: 0
            periodSeconds: 5
            failureThreshold: 30
```

Reference: [NestJS Health checks](https://docs.nestjs.com/reliability/terminus), [devops-graceful-shutdown](devops-graceful-shutdown.md)

**How to check it:**
- An e2e test stops the fake database: `/health/live` answers 200 and `/health/ready` answers 503.
- A test with a dependency that never answers asserts `/health/ready` answers within the check's timeout.
- A test sends SIGTERM and asserts `/health/ready` answers 503 while in-flight requests finish.
