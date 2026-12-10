---
title: Handle Async Errors Properly
impact: HIGH
impactDescription: Prevents process crashes from unhandled rejections
tags: error-handling, async, promises
---

## Handle Async Errors Properly

NestJS automatically catches errors from async route handlers, but errors from background tasks, event handlers, and manually created promises can crash your application. Always handle async errors explicitly and use global handlers as a safety net.

**Incorrect (fire-and-forget without error handling):**

```typescript
// Fire-and-forget without error handling
@Injectable()
export class UsersService {
  async createUser(dto: CreateUserDto): Promise<User> {
    const user = await this.repo.save(dto);

    // Fire and forget - if this fails, error is unhandled!
    this.emailService.sendWelcome(user.email);

    return user;
  }
}

// Unhandled promise in event handler
@Injectable()
export class OrdersService {
  @OnEvent('order.created')
  handleOrderCreated(event: OrderCreatedEvent) {
    // This returns a promise but it's not awaited!
    this.processOrder(event);
    // Errors will crash the process
  }

  private async processOrder(event: OrderCreatedEvent): Promise<void> {
    await this.inventoryService.reserve(event.items);
    await this.notificationService.send(event.userId);
  }
}

// Missing try-catch in scheduled tasks
@Cron('0 0 * * *')
async dailyCleanup(): Promise<void> {
  await this.cleanupService.run();
  // If this throws, no error handling
}
```

**Correct (explicit async error handling):**

```typescript
// Fire-and-forget only for an effect you can afford to lose, and always with a catch
@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  async createUser(dto: CreateUserDto): Promise<User> {
    const user = await this.db.transaction(async (tx) => {
      const saved = await this.users.insert(tx, dto);
      // Must not be lost (the welcome email): recorded in the same transaction,
      // sent after commit by a handler that is retried. See rel-transactional-outbox.
      await this.outbox.add(tx, { topic: 'user.created', payload: { userId: saved.id } });
      return saved;
    });

    // Can be lost (warming a cache): not awaited, so catch explicitly.
    // A crash here drops it, and nothing retries it. That must be acceptable.
    this.recommendations.warmCache(user.id).catch((error) => {
      this.logger.error('Failed to warm the recommendations cache', error.stack);
    });

    return user;
  }
}

// In-memory event handlers: catch, because nobody awaits them
@Injectable()
export class AnalyticsListener {
  private readonly logger = new Logger(AnalyticsListener.name);

  @OnEvent('order.created')
  async handleOrderCreated(event: OrderCreatedEvent): Promise<void> {
    try {
      await this.analytics.track('order_created', event);
    } catch (error) {
      // An unhandled rejection here would reach the process-level handler.
      // Logging is enough only because this reaction may be lost.
      this.logger.error('Failed to track order', { event, error });
    }
  }
}

// A reaction that must happen (reserve stock, send a confirmation) is not an in-memory handler.
// It is an outbox handler: an error is rethrown so the relay retries with backoff,
// and an error that can never succeed goes to the dead-letter table, with an alert.
@Injectable()
export class StockReservationHandler {
  async reserve(message: OutboxMessage<OrderCreated>): Promise<void> {
    try {
      await this.inventory.reserve(message.id, message.payload.items); // idempotent on message.id
    } catch (error) {
      if (error instanceof OutOfStockError) throw new PermanentFailure(error.message); // dead letter now
      throw error; // transient: let the relay retry
    }
  }
}

// Scheduled tasks: catch and report, and run on one instance
@Injectable()
export class CleanupService {
  private readonly logger = new Logger(CleanupService.name);

  // A plain @Cron() fires on every instance of the application.
  // Take a lease first, so one instance runs the tick: see rel-one-instance-jobs.
  @Cron('0 0 * * *')
  async dailyCleanup(): Promise<void> {
    await this.leases.runOnOneInstance('cleanup:daily', async (signal) => {
      try {
        await this.cleanup.run(signal);
        this.logger.log('Daily cleanup completed');
      } catch (error) {
        // The scheduler has no caller to tell: log, count and alert here
        this.logger.error('Daily cleanup failed', error.stack);
        this.metrics.counter('scheduled_job_failures_total').add(1, { job: 'cleanup:daily' });
      }
    });
  }
}

// Global unhandled rejection handler in main.ts
async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const logger = new Logger('Bootstrap');

  process.on('unhandledRejection', (reason, promise) => {
    logger.error('Unhandled Rejection at:', promise, 'reason:', reason);
  });

  process.on('uncaughtException', (error) => {
    logger.error('Uncaught Exception:', error);
    process.exit(1);
  });

  await app.listen(3000);
}
```

Handling the error is not the same as keeping the effect. A `.catch()` that logs keeps the process alive, and the work is still lost. Choose per effect:
- **It may be lost:** fire-and-forget with a catch, or an in-memory event handler with a try/catch.
- **It must happen:** record it in the transaction and let a relay deliver it with retries ([rel-transactional-outbox](rel-transactional-outbox.md)), to an idempotent handler ([rel-idempotent-consumers](rel-idempotent-consumers.md)). No un-awaited promise for this work ([rel-durable-background-work](rel-durable-background-work.md)).
- **It runs on a schedule:** one instance per tick ([rel-one-instance-jobs](rel-one-instance-jobs.md)).

Reference: [Node.js Unhandled Rejections](https://nodejs.org/api/process.html#event-unhandledrejection)
