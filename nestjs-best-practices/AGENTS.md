# NestJS Best Practices

**Version 1.2.0**
NestJS Best Practices
December 2026

> **Note:**
> This document is mainly for agents and LLMs to follow when maintaining,
> generating, or refactoring NestJS codebases. Humans may also find it
> useful, but guidance here is optimized for automation and consistency
> by AI-assisted workflows.

---

## Abstract

Comprehensive best practices and architecture guide for NestJS applications, designed for AI agents and LLMs. Contains 53 rules across 12 categories, in the order of their priority, from critical (architecture, reliability & async flows, dependency injection) to DevOps & Deployment. Each rule explains why it matters and compares incorrect and correct implementations, to guide automated refactoring and code generation.

---

## Table of Contents

1. [Architecture](#1-architecture) — **CRITICAL**
   - 1.1 [Avoid Circular Dependencies](#11-avoid-circular-dependencies)
   - 1.2 [Organize by Feature Modules](#12-organize-by-feature-modules)
   - 1.3 [Use Proper Module Sharing Patterns](#13-use-proper-module-sharing-patterns)
   - 1.4 [Single Responsibility for Services](#14-single-responsibility-for-services)
   - 1.5 [Use Event-Driven Architecture for Decoupling](#15-use-event-driven-architecture-for-decoupling)
   - 1.6 [Use Repository Pattern for Data Access](#16-use-repository-pattern-for-data-access)
2. [Reliability & Async Flows](#2-reliability--async-flows) — **CRITICAL**
   - 2.1 [Fail Fast with a Breaker, and Cap Heavy Work](#21-fail-fast-with-a-breaker-and-cap-heavy-work)
   - 2.2 [No In-Memory Background Work, Timers or Dedupe](#22-no-in-memory-background-work-timers-or-dedupe)
   - 2.3 [A Multi-Step Process Is Durable State, Not Memory](#23-a-multi-step-process-is-durable-state-not-memory)
   - 2.4 [Unsafe Endpoints Take an Idempotency Key](#24-unsafe-endpoints-take-an-idempotency-key)
   - 2.5 [Every Consumer Expects the Same Message Twice](#25-every-consumer-expects-the-same-message-twice)
   - 2.6 [Never Do Slow or Unbounded Work Inside an HTTP Request](#26-never-do-slow-or-unbounded-work-inside-an-http-request)
   - 2.7 [Never Call the Network Inside a Database Transaction](#27-never-call-the-network-inside-a-database-transaction)
   - 2.8 [A Scheduled Job Runs on One Instance, and Does Not Overlap Itself](#28-a-scheduled-job-runs-on-one-instance-and-does-not-overlap-itself)
   - 2.9 [Retry at One Layer, and Only What Is Safe to Repeat](#29-retry-at-one-layer-and-only-what-is-safe-to-repeat)
   - 2.10 [Reliability State Lives in a Shared Store, Never in the Instance](#210-reliability-state-lives-in-a-shared-store-never-in-the-instance)
   - 2.11 [Every Outbound Call, Query and Server Socket Has a Timeout](#211-every-outbound-call-query-and-server-socket-has-a-timeout)
   - 2.12 [Side Effects Go Through a Transactional Outbox and a Durable Queue](#212-side-effects-go-through-a-transactional-outbox-and-a-durable-queue)
3. [Dependency Injection](#3-dependency-injection) — **CRITICAL**
   - 3.1 [Avoid Service Locator Anti-Pattern](#31-avoid-service-locator-anti-pattern)
   - 3.2 [Apply Interface Segregation Principle](#32-apply-interface-segregation-principle)
   - 3.3 [Honor Liskov Substitution Principle](#33-honor-liskov-substitution-principle)
   - 3.4 [Prefer Constructor Injection](#34-prefer-constructor-injection)
   - 3.5 [Understand Provider Scopes](#35-understand-provider-scopes)
   - 3.6 [Use Injection Tokens for Interfaces](#36-use-injection-tokens-for-interfaces)
4. [Error Handling](#4-error-handling) — **HIGH**
   - 4.1 [Handle Async Errors Properly](#41-handle-async-errors-properly)
   - 4.2 [Throw HTTP Exceptions from Services](#42-throw-http-exceptions-from-services)
   - 4.3 [Use Exception Filters for Error Handling](#43-use-exception-filters-for-error-handling)
5. [Security](#5-security) — **HIGH**
   - 5.1 [Implement Secure JWT Authentication](#51-implement-secure-jwt-authentication)
   - 5.2 [Implement Rate Limiting](#52-implement-rate-limiting)
   - 5.3 [Sanitize Output to Prevent XSS](#53-sanitize-output-to-prevent-xss)
   - 5.4 [Use Guards for Authentication and Authorization](#54-use-guards-for-authentication-and-authorization)
   - 5.5 [Validate All Input with DTOs and Pipes](#55-validate-all-input-with-dtos-and-pipes)
6. [Observability](#6-observability) — **HIGH**
   - 6.1 [Traces, Metrics, Request IDs and Alerts from Day One](#61-traces-metrics-request-ids-and-alerts-from-day-one)
7. [Performance](#7-performance) — **HIGH**
   - 7.1 [Use Async Lifecycle Hooks Correctly](#71-use-async-lifecycle-hooks-correctly)
   - 7.2 [Use Lazy Loading for Large Modules](#72-use-lazy-loading-for-large-modules)
   - 7.3 [Optimize Database Queries](#73-optimize-database-queries)
   - 7.4 [Use Caching Strategically](#74-use-caching-strategically)
8. [Testing](#8-testing) — **MEDIUM-HIGH**
   - 8.1 [Use Supertest for E2E Testing](#81-use-supertest-for-e2e-testing)
   - 8.2 [Mock External Services in Tests](#82-mock-external-services-in-tests)
   - 8.3 [Use Testing Module for Unit Tests](#83-use-testing-module-for-unit-tests)
9. [Database & ORM](#9-database--orm) — **MEDIUM-HIGH**
   - 9.1 [Avoid N+1 Query Problems](#91-avoid-n1-query-problems)
   - 9.2 [Use Database Migrations](#92-use-database-migrations)
   - 9.3 [Use Transactions for Multi-Step Operations](#93-use-transactions-for-multi-step-operations)
10. [API Design](#10-api-design) — **MEDIUM**
   - 10.1 [Use DTOs and Serialization for API Responses](#101-use-dtos-and-serialization-for-api-responses)
   - 10.2 [Use Interceptors for Cross-Cutting Concerns](#102-use-interceptors-for-cross-cutting-concerns)
   - 10.3 [Use Pipes for Input Transformation](#103-use-pipes-for-input-transformation)
   - 10.4 [Use API Versioning for Breaking Changes](#104-use-api-versioning-for-breaking-changes)
11. [Microservices](#11-microservices) — **MEDIUM**
   - 11.1 [Implement Health Checks for Microservices](#111-implement-health-checks-for-microservices)
   - 11.2 [Use Message and Event Patterns Correctly](#112-use-message-and-event-patterns-correctly)
   - 11.3 [Use Message Queues for Background Jobs](#113-use-message-queues-for-background-jobs)
12. [DevOps & Deployment](#12-devops--deployment) — **LOW-MEDIUM**
   - 12.1 [Implement Graceful Shutdown](#121-implement-graceful-shutdown)
   - 12.2 [Use ConfigModule for Environment Configuration](#122-use-configmodule-for-environment-configuration)
   - 12.3 [Use Structured Logging](#123-use-structured-logging)

---

## 1. Architecture

**Section Impact: CRITICAL**

### 1.1 Avoid Circular Dependencies

**Impact: CRITICAL** — "#1 cause of runtime crashes"

Circular dependencies occur when Module A imports Module B, and Module B imports Module A (directly or transitively). NestJS can sometimes resolve these through forward references, but they indicate architectural problems and should be avoided. This is the #1 cause of runtime crashes in NestJS applications.

**Incorrect (circular module imports):**

```typescript
// users.module.ts
@Module({
  imports: [OrdersModule], // Orders needs Users, Users needs Orders = circular
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}

// orders.module.ts
@Module({
  imports: [UsersModule], // Circular dependency!
  providers: [OrdersService],
  exports: [OrdersService],
})
export class OrdersModule {}
```

**Correct (extract shared logic or use events):**

```typescript
// Option 1: Extract shared logic to a third module
// shared.module.ts
@Module({
  providers: [SharedService],
  exports: [SharedService],
})
export class SharedModule {}

// users.module.ts
@Module({
  imports: [SharedModule],
  providers: [UsersService],
})
export class UsersModule {}

// orders.module.ts
@Module({
  imports: [SharedModule],
  providers: [OrdersService],
})
export class OrdersModule {}

// Option 2: Use events for decoupled communication
// users.service.ts
@Injectable()
export class UsersService {
  constructor(private eventEmitter: EventEmitter2) {}

  async createUser(data: CreateUserDto) {
    const user = await this.userRepo.save(data);
    // Breaks the cycle: UsersService no longer knows OrdersService.
    // An in-memory emit can be lost on a crash. That is fine for a reaction that may be lost.
    // A reaction that must happen is recorded in the same transaction instead (rel-transactional-outbox);
    // the modules stay decoupled in the same way.
    this.eventEmitter.emit('user.created', user);
    return user;
  }
}

// orders.service.ts
@Injectable()
export class OrdersService {
  @OnEvent('user.created')
  handleUserCreated(user: User) {
    // React to user creation without direct dependency
  }
}
```

Reference: [NestJS Circular Dependency](https://docs.nestjs.com/fundamentals/circular-dependency), [arch-use-events](rules/arch-use-events.md), [rel-transactional-outbox](rules/rel-transactional-outbox.md)

---

### 1.2 Organize by Feature Modules

**Impact: CRITICAL** — "3-5x faster onboarding and development"

Organize your application into feature modules that encapsulate related functionality. Each feature module should be self-contained with its own controllers, services, entities, and DTOs. Avoid organizing by technical layer (all controllers together, all services together). This enables 3-5x faster onboarding and feature development.

**Incorrect (technical layer organization):**

```typescript
// Technical layer organization (anti-pattern)
src/
├── controllers/
│   ├── users.controller.ts
│   ├── orders.controller.ts
│   └── products.controller.ts
├── services/
│   ├── users.service.ts
│   ├── orders.service.ts
│   └── products.service.ts
├── entities/
│   ├── user.entity.ts
│   ├── order.entity.ts
│   └── product.entity.ts
└── app.module.ts  // Imports everything directly
```

**Correct (feature module organization):**

```typescript
// Feature module organization
src/
├── users/
│   ├── dto/
│   │   ├── create-user.dto.ts
│   │   └── update-user.dto.ts
│   ├── entities/
│   │   └── user.entity.ts
│   ├── users.controller.ts
│   ├── users.service.ts
│   ├── users.repository.ts
│   └── users.module.ts
├── orders/
│   ├── dto/
│   ├── entities/
│   ├── orders.controller.ts
│   ├── orders.service.ts
│   └── orders.module.ts
├── shared/
│   ├── guards/
│   ├── interceptors/
│   ├── filters/
│   └── shared.module.ts
└── app.module.ts

// users.module.ts
@Module({
  imports: [TypeOrmModule.forFeature([User])],
  controllers: [UsersController],
  providers: [UsersService, UsersRepository],
  exports: [UsersService], // Only export what others need
})
export class UsersModule {}

// app.module.ts
@Module({
  imports: [
    ConfigModule.forRoot(),
    TypeOrmModule.forRoot(),
    UsersModule,
    OrdersModule,
    SharedModule,
  ],
})
export class AppModule {}
```

Reference: [NestJS Modules](https://docs.nestjs.com/modules)

---

### 1.3 Use Proper Module Sharing Patterns

**Impact: CRITICAL** — Prevents duplicate instances, memory leaks, and state inconsistency

NestJS modules are singletons by default. When a service is properly exported from a module and that module is imported elsewhere, the same instance is shared. However, providing a service in multiple modules creates separate instances, leading to memory waste, state inconsistency, and confusing behavior. Always encapsulate services in dedicated modules, export them explicitly, and import the module where needed.

**Incorrect (service provided in multiple modules):**

```typescript
// StorageService provided directly in multiple modules - WRONG
// storage.service.ts
@Injectable()
export class StorageService {
  private cache = new Map(); // Each instance has separate state!

  store(key: string, value: any) {
    this.cache.set(key, value);
  }
}

// app.module.ts
@Module({
  providers: [StorageService], // Instance #1
  controllers: [AppController],
})
export class AppModule {}

// videos.module.ts
@Module({
  providers: [StorageService], // Instance #2 - different from AppModule!
  controllers: [VideosController],
})
export class VideosModule {}

// Problems:
// 1. Two separate StorageService instances exist
// 2. cache.set() in VideosModule doesn't affect AppModule's cache
// 3. Memory wasted on duplicate instances
// 4. Debugging nightmares when state doesn't sync
```

**Correct (dedicated module with exports):**

```typescript
// storage/storage.module.ts
@Module({
  providers: [StorageService],
  exports: [StorageService], // Make available to importers
})
export class StorageModule {}

// videos/videos.module.ts
@Module({
  imports: [StorageModule], // Import the module, not the service
  controllers: [VideosController],
  providers: [VideosService],
})
export class VideosModule {}

// channels/channels.module.ts
@Module({
  imports: [StorageModule], // Same instance shared
  controllers: [ChannelsController],
  providers: [ChannelsService],
})
export class ChannelsModule {}

// app.module.ts
@Module({
  imports: [
    StorageModule, // Only if AppModule itself needs StorageService
    VideosModule,
    ChannelsModule,
  ],
})
export class AppModule {}

// Now all modules share the SAME StorageService instance
```

**When to use @Global() (sparingly):**

```typescript
// ONLY for truly cross-cutting concerns
@Global()
@Module({
  providers: [ConfigService, LoggerService],
  exports: [ConfigService, LoggerService],
})
export class CoreModule {}

// Import once in AppModule
@Module({
  imports: [CoreModule], // Registered globally, available everywhere
})
export class AppModule {}

// Other modules don't need to import CoreModule
@Module({
  controllers: [UsersController],
  providers: [UsersService], // Can inject ConfigService without importing
})
export class UsersModule {}

// WARNING: Don't make everything global!
// - Hides dependencies (can't see what a module needs from imports)
// - Makes testing harder
// - Reserve for: config, logging, database connections
```

**Module re-exporting pattern:**

```typescript
// common.module.ts - shared utilities
@Module({
  providers: [DateService, ValidationService],
  exports: [DateService, ValidationService],
})
export class CommonModule {}

// core.module.ts - re-exports common for convenience
@Module({
  imports: [CommonModule, DatabaseModule],
  exports: [CommonModule, DatabaseModule], // Re-export for consumers
})
export class CoreModule {}

// feature.module.ts - imports CoreModule, gets both
@Module({
  imports: [CoreModule], // Gets CommonModule + DatabaseModule
  controllers: [FeatureController],
})
export class FeatureModule {}
```

Reference: [NestJS Modules](https://docs.nestjs.com/modules#shared-modules)

---

### 1.4 Single Responsibility for Services

**Impact: CRITICAL** — "40%+ improvement in testability"

Each service should have a single, well-defined responsibility. Avoid "god services" that handle multiple unrelated concerns. If a service name includes "And" or handles more than one domain concept, it likely violates single responsibility. This reduces complexity and improves testability by 40%+.

**Incorrect (god service anti-pattern):**

```typescript
// God service anti-pattern
@Injectable()
export class UserAndOrderService {
  constructor(
    private userRepo: UserRepository,
    private orderRepo: OrderRepository,
    private mailer: MailService,
    private payment: PaymentService,
  ) {}

  async createUser(dto: CreateUserDto) {
    const user = await this.userRepo.save(dto);
    await this.mailer.sendWelcome(user);
    return user;
  }

  async createOrder(userId: string, dto: CreateOrderDto) {
    const order = await this.orderRepo.save({ userId, ...dto });
    await this.payment.charge(order);
    await this.mailer.sendOrderConfirmation(order);
    return order;
  }

  async calculateOrderStats(userId: string) {
    // Stats logic mixed in
  }

  async validatePayment(orderId: string) {
    // Payment logic mixed in
  }
}
```

**Correct (focused services with single responsibility):**

```typescript
// Focused services with single responsibility
@Injectable()
export class UsersService {
  constructor(private userRepo: UserRepository) {}

  async create(dto: CreateUserDto): Promise<User> {
    return this.userRepo.save(dto);
  }

  async findById(id: string): Promise<User> {
    return this.userRepo.findOneOrFail({ where: { id } });
  }
}

@Injectable()
export class OrdersService {
  constructor(private orderRepo: OrderRepository) {}

  async create(userId: string, dto: CreateOrderDto): Promise<Order> {
    return this.orderRepo.save({ userId, ...dto });
  }

  async findByUser(userId: string): Promise<Order[]> {
    return this.orderRepo.find({ where: { userId } });
  }
}

@Injectable()
export class OrderStatsService {
  constructor(private orderRepo: OrderRepository) {}

  async calculateForUser(userId: string): Promise<OrderStats> {
    // Focused stats calculation
  }
}

// Orchestration in controller or dedicated orchestrator
@Controller('orders')
export class OrdersController {
  constructor(
    private orders: OrdersService,
    private payment: PaymentService,
    private notifications: NotificationService,
  ) {}

  @Post()
  async create(@CurrentUser() user: User, @Body() dto: CreateOrderDto) {
    // Shown inline to make the split of responsibilities visible.
    // In production do not save, charge and email in a row: a crash between the steps loses one of them.
    // The order is saved with an "order placed" message in one transaction, and the payment and
    // notification services react to it after commit (rel-transactional-outbox).
    const order = await this.orders.create(user.id, dto);
    await this.payment.charge(order);
    await this.notifications.sendOrderConfirmation(order);
    return order;
  }
}
```

Reference: [NestJS Providers](https://docs.nestjs.com/providers), [rel-transactional-outbox](rules/rel-transactional-outbox.md)

---

### 1.5 Use Event-Driven Architecture for Decoupling

**Impact: MEDIUM-HIGH** — Enables async processing and modularity

Use `@nestjs/event-emitter` for intra-service events and message brokers for inter-service communication. Events allow modules to react to changes without direct dependencies, improving modularity and enabling async processing.

`EventEmitter2` publishes from memory: a crash between the save and the emit loses the event, and a listener that throws is not retried. So an in-memory event after a save is only for reactions you can afford to lose, such as analytics or a cache refresh. A reaction that must happen (reserve stock, send a confirmation, charge) is recorded in the same transaction as the change, and delivered by a relay: see [rel-transactional-outbox](rules/rel-transactional-outbox.md).

**Incorrect (direct service coupling):**

```typescript
// Direct service coupling
@Injectable()
export class OrdersService {
  constructor(
    private inventoryService: InventoryService,
    private emailService: EmailService,
    private analyticsService: AnalyticsService,
    private notificationService: NotificationService,
    private loyaltyService: LoyaltyService,
  ) {}

  async createOrder(dto: CreateOrderDto): Promise<Order> {
    const order = await this.repo.save(dto);

    // Tight coupling - OrdersService knows about all consumers
    await this.inventoryService.reserve(order.items);
    await this.emailService.sendConfirmation(order);
    await this.analyticsService.track('order_created', order);
    await this.notificationService.push(order.userId, 'Order placed');
    await this.loyaltyService.addPoints(order.userId, order.total);

    // Adding new behavior requires modifying this service
    return order;
  }
}
```

**Correct (event-driven decoupling):**

```typescript
// Use EventEmitter for decoupling
import { EventEmitter2 } from '@nestjs/event-emitter';

// Define event
export class OrderCreatedEvent {
  constructor(
    public readonly orderId: string,
    public readonly userId: string,
    public readonly items: OrderItem[],
    public readonly total: number,
  ) {}
}

// Service emits events
@Injectable()
export class OrdersService {
  constructor(
    private eventEmitter: EventEmitter2,
    private repo: Repository<Order>,
  ) {}

  async createOrder(dto: CreateOrderDto): Promise<Order> {
    const order = await this.db.transaction(async (tx) => {
      const saved = await this.orders.insert(tx, dto);
      // Must not be lost: stock and the confirmation email react to this row, after commit
      await this.outbox.add(tx, { topic: 'order.created', payload: { orderId: saved.id, items: saved.items } });
      return saved;
    });

    // Can be lost: emit from memory - no knowledge of consumers
    this.eventEmitter.emit(
      'order.created',
      new OrderCreatedEvent(order.id, order.userId, order.items, order.total),
    );

    return order;
  }
}

// In-memory listeners in separate modules: only what can be lost
@Injectable()
export class AnalyticsListener {
  @OnEvent('order.created')
  async handleOrderCreated(event: OrderCreatedEvent): Promise<void> {
    await this.analyticsService.track('order_created', {
      orderId: event.orderId,
      total: event.total,
    });
  }
}
```

Reference: [NestJS Events](https://docs.nestjs.com/application/events), [rel-transactional-outbox](rules/rel-transactional-outbox.md), [rel-idempotent-consumers](rules/rel-idempotent-consumers.md)

---

### 1.6 Use Repository Pattern for Data Access

**Impact: HIGH** — Decouples business logic from database

Create custom repositories to encapsulate complex queries and database logic. This keeps services focused on business logic, makes testing easier with mock repositories, and allows changing database implementations without affecting business code.

**Incorrect (complex queries in services):**

```typescript
// Complex queries in services
@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User) private repo: Repository<User>,
  ) {}

  async findActiveWithOrders(minOrders: number): Promise<User[]> {
    // Complex query logic mixed with business logic
    return this.repo
      .createQueryBuilder('user')
      .leftJoinAndSelect('user.orders', 'order')
      .where('user.isActive = :active', { active: true })
      .andWhere('user.deletedAt IS NULL')
      .groupBy('user.id')
      .having('COUNT(order.id) >= :min', { min: minOrders })
      .orderBy('user.createdAt', 'DESC')
      .getMany();
  }

  // Service becomes bloated with query logic
}
```

**Correct (custom repository with encapsulated queries):**

```typescript
// Custom repository with encapsulated queries
@Injectable()
export class UsersRepository {
  constructor(
    @InjectRepository(User) private repo: Repository<User>,
  ) {}

  async findById(id: string): Promise<User | null> {
    return this.repo.findOne({ where: { id } });
  }

  async findByEmail(email: string): Promise<User | null> {
    return this.repo.findOne({ where: { email } });
  }

  async findActiveWithMinOrders(minOrders: number): Promise<User[]> {
    return this.repo
      .createQueryBuilder('user')
      .leftJoinAndSelect('user.orders', 'order')
      .where('user.isActive = :active', { active: true })
      .andWhere('user.deletedAt IS NULL')
      .groupBy('user.id')
      .having('COUNT(order.id) >= :min', { min: minOrders })
      .orderBy('user.createdAt', 'DESC')
      .getMany();
  }

  async save(user: User): Promise<User> {
    return this.repo.save(user);
  }
}

// Clean service with business logic only
@Injectable()
export class UsersService {
  constructor(private usersRepo: UsersRepository) {}

  async getActiveUsersWithOrders(): Promise<User[]> {
    return this.usersRepo.findActiveWithMinOrders(1);
  }

  async create(dto: CreateUserDto): Promise<User> {
    const existing = await this.usersRepo.findByEmail(dto.email);
    if (existing) {
      throw new ConflictException('Email already registered');
    }

    const user = new User();
    user.email = dto.email;
    user.name = dto.name;
    return this.usersRepo.save(user);
  }
}
```

Reference: [Repository Pattern](https://martinfowler.com/eaaCatalog/repository.html)

---

## 2. Reliability & Async Flows

**Section Impact: CRITICAL**

### 2.1 Fail Fast with a Breaker, and Cap Heavy Work

**Impact: HIGH** — Without them one slow dependency or one heavy route takes every request down with it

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
- **Alert on transitions:** a breaker opening, and a bulkhead rejecting requests ([obs-traces-metrics-alerts](rules/obs-traces-metrics-alerts.md)).

One way to do it: [`@nestjs/resilience`](https://docs.nestjs.com/reliability/resilience) has these as decorators on controllers, resolvers, message handlers and gateways, for example `@Timeout('1.5s')`, `@Bulkhead({ maxConcurrent: 2, maxQueue: 3, queueTimeout: '10s' })` and `@Fallback('flatRateQuotes')`, with named presets per dependency. The same settings exist as policy objects for code inside services. A small wrapper of your own works too; either way it is one shared policy, not code per call site.

Reference: [rel-timeouts-everywhere](rules/rel-timeouts-everywhere.md), [rel-retry-one-layer](rules/rel-retry-one-layer.md)

**How to check it:**
- A test fails the fake dependency until the breaker opens, then asserts the dependency is no longer called and the route answers at once.
- A test holds the heavy operation open and asserts the request over the limit gets a 503.
- A test asserts the fallback runs without touching the dependency.

---

### 2.2 No In-Memory Background Work, Timers or Dedupe

**Impact: CRITICAL** — In-process work vanishes on deploy and doubles with a second replica

Work that outlives the request must survive a restart, and must run once when there are two replicas. In-process promises, `setTimeout` or `setInterval` schedulers, in-memory retry loops and in-memory "already running" sets fail both tests.
- A deploy drops the work.
- A second replica runs it again, and pays for it twice.

**Incorrect:**

```typescript
void this.buildReport(reportId);                  // fire-and-forget: lost on restart
const running = new Set<string>();                // dedupe per process only
setTimeout(() => this.purgeCache(paths), 30_000); // retry held in memory
setInterval(() => this.sendWeeklyStats(), WEEK);  // runs once per replica
```

**Correct (a durable queue; the calls below are pg-boss on Postgres, one option among several):**

```typescript
await this.queue.send('report.build', { reportId }, { singletonKey: `report:${reportId}` });
await this.queue.send('cache.purge', { paths }, { retryLimit: 10, retryBackoff: true });
await this.queue.schedule('stats.weekly', '0 7 * * MON', {}, { tz: 'UTC' });   // one run cluster-wide
```

Rules:
- **No in-process background work:** no `void promise`, no un-awaited background calls, no in-memory retry loops in request or application code. Background work is a durable job.
- **Schedules:** use the queue's cron, or a lease, so they run once across replicas ([rel-one-instance-jobs](rules/rel-one-instance-jobs.md)). Never `setInterval` or chained `setTimeout`. A plain `@Cron()` runs on every instance.
- **Dedupe:** use the queue's singleton keys, a unique constraint, or a lease row. Never an in-memory Set or Map ([rel-shared-store-not-memory](rules/rel-shared-store-not-memory.md)).
- **Processes with several steps** are durable state too ([rel-durable-process](rules/rel-durable-process.md)).
- **Shutdown:** graceful shutdown stops taking new jobs and finishes or releases the current ones ([devops-graceful-shutdown](rules/devops-graceful-shutdown.md)).

One way to do it: a queue that keeps its jobs in a shared store, for example pg-boss on Postgres (shown above) or BullMQ on Redis through [`@nestjs/bullmq`](https://docs.nestjs.com/application/queues). For schedules, the queue's own scheduler or a lease ([`@nestjs/locks`](https://docs.nestjs.com/reliability/locks) is the official package for it).

**How to check it:**
- A test restarts the worker in the middle of a job, and asserts the job is picked up again.
- A test runs two workers on the same key, and asserts one run.
- Lint: no `void` promise, `setInterval` or chained `setTimeout` in request or application code.

---

### 2.3 A Multi-Step Process Is Durable State, Not Memory

**Impact: HIGH** — A process held in memory loses its place on every deploy, and repeats or skips its steps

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

Reference: [rel-transactional-outbox](rules/rel-transactional-outbox.md), [rel-idempotency-keys](rules/rel-idempotency-keys.md), [rel-durable-background-work](rules/rel-durable-background-work.md)

**How to check it:**
- A test stops the worker in the middle of a step, starts a new one, and asserts the process finishes with each side effect done once (the fake provider sees one key per step).
- A test fails a late step and asserts the earlier steps were undone.
- A test rolls back the business transaction and asserts no process was started.
- Review: a change to a step name or to the order of steps ships as a new version.

---

### 2.4 Unsafe Endpoints Take an Idempotency Key

**Impact: CRITICAL** — A client that retries after a lost response charges, creates or sends twice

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
- **Shared store:** the records live in the database or in Redis, even for one instance. In memory they are lost on every deploy ([rel-shared-store-not-memory](rules/rel-shared-store-not-memory.md)).
- **What is stored:** results below 500 are stored and replayed: the same request gets the same answer. A 5xx releases the key, so the client can try again with it.
- **Lifetimes:** the record lives longer than the client keeps retrying. The in-flight lock only needs to cover a crash, and is renewed while the handler runs.
- **Downstream:** pass the provider a key derived from the caller and the idempotency key. That covers a failure after the charge and before the record is written.
- **Keep the state check:** a key deduplicates the retries of one attempt. Two taps make two keys. Keep the check in the service, ideally as a conditional update (`UPDATE ... WHERE status = 'pending'`).
- **Sensitive responses:** encrypt stored responses that hold personal or payment data. Keep them small.
- **Browsers:** for cross-origin clients, add `Idempotency-Key` to the CORS allowed headers, and expose `Retry-After` (from the docs page's production checklist: "Let browsers send the header").

One way to do it: [`@nestjs/idempotency`](https://docs.nestjs.com/reliability/idempotency) does this with `@Idempotent({ required: true })` on the handler and a `scope` function on the module, for HTTP routes, GraphQL mutations and message handlers.

Reference: [rel-idempotent-consumers](rules/rel-idempotent-consumers.md), [rel-retry-one-layer](rules/rel-retry-one-layer.md)

**How to check it:**
- An e2e test sends the same request twice with one key. It asserts one side effect and the same response.
- A test sends it twice at the same time. One runs; the other gets a conflict or the replay.
- A test without a key gets a 400. A test with another user's key runs the handler again.
- Review: list the `POST`, `PUT`, `PATCH` and `DELETE` routes that move money or create records, and check each one.

---

### 2.5 Every Consumer Expects the Same Message Twice

**Impact: CRITICAL** — Delivery is at least once; a consumer without a record of what it handled repeats the effect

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

Reference: [rel-transactional-outbox](rules/rel-transactional-outbox.md), [rel-idempotency-keys](rules/rel-idempotency-keys.md), [micro-use-patterns](rules/micro-use-patterns.md)

**How to check it:**
- A test delivers the same message twice, and asserts one effect.
- A test delivers it twice at the same time, against the real database, and asserts one effect.
- Review: every `@EventPattern`, `@MessagePattern`, queue processor and outbox handler either writes an inbox record or names why a repeat is harmless.

---

### 2.6 Never Do Slow or Unbounded Work Inside an HTTP Request

**Impact: CRITICAL** — Long requests time out at the proxy, keep running after the user leaves, and do not scale

A request handler validates, records intent, enqueues a durable job and answers. It never waits for slow or unbounded work. That means:
- a call to a slow external service, such as a report provider or a language model;
- file processing: imports, exports, conversions;
- fan-out to third parties;
- anything that can take more than about a second, or whose duration you don't control.

Proxies and load balancers cut requests at 30–60 s. The work keeps running, and may keep costing money. The user sees an error. One slow dependency then holds a connection per user.

**The test:** if the handler awaits something whose duration depends on another system's speed or on input size, it belongs in a worker.

**Incorrect (a large import runs while the request waits):**

```typescript
@Post(':id/imports')
async import(@Param('id') id: string, @Body() dto: ImportDto) {
  // Can run for minutes; the proxy returns 504 at 30 s while the import keeps going.
  const result = await this.importer.run(id, dto.fileKey);
  return result;
}
```

**Correct (accept, enqueue in the same transaction, answer 202, report progress):**

```typescript
@Post(':id/imports')
@HttpCode(202)
async import(@Param('id') id: string, @Body() dto: ImportDto) {
  const runId = await this.commandBus.execute(new StartImportCommand(id, dto.fileKey));
  return { runId, status: 'queued' }; // the client polls GET /runs/:runId or listens on SSE
}

// Handler: one transaction writes the run row and enqueues the job (outbox or the queue's own table).
// Worker: runs the import with a hard deadline, retries with backoff, writes the result, idempotent on runId.
```

Rules:
- **Accept and answer:** the request answers within its budget (aim for under 1 s), with `202` and an id when work is queued.
- **Progress:** the client gets progress through polling or SSE, never a held-open request.
- **Workers:** slow calls and batch jobs run only in workers, with a deadline (`AbortSignal.timeout`), capped retries, validation of what comes back, and a log of what each run cost when the call is paid for.
- **Failure:** a failed or timed-out job leaves a visible state ("failed, retry") and never hangs silently.

One way to do it: a queue with workers ([micro-use-queues](rules/micro-use-queues.md)): for example BullMQ on Redis through `@nestjs/bullmq`, or pg-boss on Postgres. The job is enqueued through the outbox, or in the same transaction when the queue's table lives in the same database ([rel-transactional-outbox](rules/rel-transactional-outbox.md)).

Reference: [rel-timeouts-everywhere](rules/rel-timeouts-everywhere.md), [rel-transactional-outbox](rules/rel-transactional-outbox.md), [NestJS Queues](https://docs.nestjs.com/application/queues)

**How to check it:**
- An e2e test with a fake dependency that never answers asserts the endpoint still answers `202` within its budget.
- A test follows the returned id to a final state, and to a visible failed state when the job fails.
- Review: no handler awaits a port whose duration another system controls.

---

### 2.7 Never Call the Network Inside a Database Transaction

**Impact: CRITICAL** — External effects can't roll back; the system ends up pointing at data that doesn't exist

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
- **After commit:** effects go through the outbox ([rel-transactional-outbox](rules/rel-transactional-outbox.md)). Order the steps so a partial failure leaves a state that still works: prepare first, and make the change visible last.
- **Keep it short:** a transaction lasts milliseconds. Move CPU-heavy work (builds, image processing) out of it, and usually into a worker.
- **Visible states:** the user sees the intermediate state ("awaiting payment") until the effect is done.

One way to do it: an outbox table and a relay ([rel-transactional-outbox](rules/rel-transactional-outbox.md)), or the official [`@nestjs/outbox`](https://docs.nestjs.com/reliability/outbox) package, whose `add()` takes your transaction. A queue whose table lives in the same database and joins your transaction (for example pg-boss on Postgres) works too.

Reference: [rel-transactional-outbox](rules/rel-transactional-outbox.md), [db-use-transactions](rules/db-use-transactions.md)

**How to check it:**
- A test makes the commit fail, and asserts no external fake was called.
- A test makes the external fake fail, and asserts the old state still works and the job is retried.
- Lint: inside a transaction callback, no call on an injected client other than the database (HTTP, SDK, storage, mail, queue on another connection).

---

### 2.8 A Scheduled Job Runs on One Instance, and Does Not Overlap Itself

**Impact: CRITICAL** — Every instance fires every cron job; three instances export, bill or email three times

`@nestjs/schedule` runs every `@Cron()`, `@Interval()` and `@Timeout()` job in every process. With three instances a nightly job runs three times. And a job that takes longer than its interval starts again beside itself.

The usual fixes have holes:
- A `RUN_JOBS=true` instance works until a rolling deploy has two of them, or that instance is the one that dies.
- A key set in Redis with a TTL works until its holder pauses for longer than the TTL. Another instance takes the key, and the first one wakes up and finishes its run.

A job needs a **lease** that its holder keeps renewing in a store every instance shares, and a **fencing token** on the writes that cannot be undone.

**Incorrect (runs once per instance, and overlaps itself):**

```typescript
@Cron('0 2 * * *')
async exportInvoices() {
  await this.accounting.send(await this.invoices.forYesterday()); // three instances, three exports
}
```

**Correct (a lease row in the shared database; no package needed):**

```typescript
// job_leases: primary key (key); columns holder, token bigint, expires_at
@Cron('0 2 * * *')
async exportInvoices() {
  const lease = await this.db.query(
    `INSERT INTO job_leases (key, holder, token, expires_at)
     VALUES ($1, $2, 1, now() + interval '30 seconds')
     ON CONFLICT (key) DO UPDATE
       SET holder = $2, token = job_leases.token + 1, expires_at = now() + interval '30 seconds'
       WHERE job_leases.expires_at < now()
     RETURNING token`,
    ['invoices:nightly-export', this.instanceId],
  );
  if (lease.rowCount === 0) return;          // another instance holds it: skip this tick
  const token = lease.rows[0].token;         // grows with every acquisition

  // Renew every ttl / 3 while running. Abort the run when a renewal is refused.
  await this.leases.whileHeld('invoices:nightly-export', this.instanceId, async (signal) => {
    const invoices = await this.invoices.dueForExport(signal);   // what is due, not "yesterday"
    await this.exports.write(invoices, token);                   // fenced: see below
  });
}
```

```sql
-- A fenced write: a holder that paused past its lease cannot overwrite a newer run.
UPDATE stock SET in_stock = $1, fencing_token = $2
 WHERE product_id = $3 AND fencing_token <= $2;
```

Rules:
- **One instance per tick:** the first instance to fire takes the lease. The others skip the tick. Nothing is queued.
- **No overlap:** a tick that finds the previous run still going is skipped.
- **A stable key:** name the lease yourself. A key derived from the class or method name changes on a rename, and during a rolling deploy the old and new instances each run the job.
- **Renew, and listen:** the holder renews at a third of the TTL, and aborts the run when a renewal fails. Pass the abort signal to what the job calls.
- **Fence what cannot be undone:** a lease cannot stop a holder that is paused. Write the token in the same statement as the data, and refuse a lower one.
- **Do what is due:** missed ticks are not caught up. A crashed owner costs up to one TTL of ticks. Write the job so the next run picks up everything outstanding.
- **Shutdown:** hand the lease back on shutdown, so the next tick anywhere takes it at once ([devops-graceful-shutdown](rules/devops-graceful-shutdown.md)).
- **Know it ran:** a job that silently stops being scheduled raises no error. Alert when a named job has not reported within its expected window ([obs-traces-metrics-alerts](rules/obs-traces-metrics-alerts.md)).

One way to do it: [`@nestjs/locks`](https://docs.nestjs.com/reliability/locks) adds `@OnOneInstance({ key })` and `@WithoutOverlapping()` next to `@Cron()`, and gives the job its `fencingToken` and `signal` through `LocksContext`. A queue's own scheduler (BullMQ's `Queue#upsertJobScheduler()`, a Postgres queue's cron) is another way to get one run across instances.

Reference: [Task scheduling: running on several instances](https://docs.nestjs.com/application/task-scheduling#running-on-several-instances), [rel-durable-background-work](rules/rel-durable-background-work.md)

**How to check it:**
- A test starts two application instances on one database, fires the same tick on both, and asserts one run.
- A test holds a run open through the next tick, and asserts the tick is skipped.
- A test pauses a holder past its lease, lets a second instance write, resumes the first, and asserts the stale write is refused.
- Lint: no `@Cron`, `@Interval` or `@Timeout` method without a lease, in a service that can run more than one instance.

---

### 2.9 Retry at One Layer, and Only What Is Safe to Repeat

**Impact: HIGH** — Retries at every layer multiply load on a dependency that is already failing, and repeat side effects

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
- **Messages too:** a message or event handler has no `GET` or `POST` to tell you. Treat it as unsafe until it is idempotent ([rel-idempotent-consumers](rules/rel-idempotent-consumers.md)).
- **Backoff:** exponential, with jitter and a cap. Retries in lockstep arrive as a new spike.
- **Do not retry what cannot succeed:** a validation error, a refused address or a missing record goes straight to a dead letter or back to the caller. Client errors are not outages.
- **Fit the budget:** attempts × timeout, plus backoff, fits inside the caller's timeout ([rel-timeouts-everywhere](rules/rel-timeouts-everywhere.md)).
- **Honour `Retry-After`** when a server sends it.

One way to do it: [`@nestjs/resilience`](https://docs.nestjs.com/reliability/resilience) retries only safe methods (`GET`, `HEAD`, `OPTIONS`, GraphQL queries) unless the handler says `@Retry({ idempotent: true })`. On message handlers only a `@Retry()` on the handler itself turns retries on.

Reference: [rel-circuit-breaker-bulkhead](rules/rel-circuit-breaker-bulkhead.md), [rel-idempotency-keys](rules/rel-idempotency-keys.md)

**How to check it:**
- A test with a fake dependency that fails twice counts the calls: exactly the attempts of one layer.
- A test with a fake that answers after the timeout asserts the write happened once downstream.
- Lint or review: an SDK client is built with its retries off wherever a queue or a policy retries above it.

---

### 2.10 Reliability State Lives in a Shared Store, Never in the Instance

**Impact: CRITICAL** — State kept in memory or on the container's disk disappears with the instance, and is invisible to the others

Outbox messages, idempotency records, locks, process state and inbox records exist to survive a crash and to be seen by every instance. In memory they do neither. On the container's disk (a file, SQLite) they go away when the task is replaced.

**Incorrect:**

```typescript
const seen = new Map<string, Receipt>();   // idempotency records: lost on deploy, one per instance
const pending: OutboxMessage[] = [];       // unpublished messages: lost on a crash
const locks = new Set<string>();           // every instance thinks it holds the lock
```

**Correct:**

```typescript
// Tables in the application's own database, created by its migrations:
//   outbox, outbox_dead_letters, inbox, idempotency_keys, job_leases, process instances
// The outbox and process tables must be in the same database as the business rows: they commit together.
// Idempotency records and locks may live in Redis instead, when it is configured to keep them.
```

Rules:
- **A database server, shared by all instances.** Even with one instance: a restart is enough to lose in-memory records.
- **Same database for what commits together:** the outbox and the process state are written in the business transaction, so they live where the business rows live.
- **Refuse to start without it:** in production, fail startup when the store is missing or in memory. An in-memory default is for tests and local runs.
- **Migrate before the new version starts:** create these tables through the project's migrations ([db-use-migrations](rules/db-use-migrations.md)). In production the application does not migrate at startup: a schema that is behind fails it. CI checks the migration status.
- **Redis, if used:** persistence on, and no eviction (`maxmemory-policy noeviction`). An evicted idempotency record is a double charge; an evicted lock is two holders. Give each service its own key prefix.
- **Size the pool:** relays, renewals and claims each take a connection for a short statement. Count them next to the request load.
- **Clocks:** leases compare times written by different hosts. Keep the hosts on NTP, and the lease well above any skew.
- **Prune:** inbox and idempotency records are deleted on a schedule, after their window.
- **Test the store itself:** run its tests concurrently, against the database engine and major version used in production.

One way to do it: the NestJS packages for the [outbox](https://docs.nestjs.com/reliability/outbox), [idempotency](https://docs.nestjs.com/reliability/idempotency), [locks](https://docs.nestjs.com/reliability/locks) and [workflows](https://docs.nestjs.com/reliability/workflows) each take a store on your database, refuse an in-memory store in production unless told otherwise, and ship a contract test suite for a store of your own.

Reference: [rel-durable-background-work](rules/rel-durable-background-work.md), [db-use-migrations](rules/db-use-migrations.md)

**How to check it:**
- A startup test with production settings and no store asserts the application refuses to start.
- A CI step fails when a migration is pending.
- A test writes a record through one application instance and reads it through a second.
- Lint: no module-level `Map`, `Set` or array used as a queue, lock or dedupe record in application code.

---

### 2.11 Every Outbound Call, Query and Server Socket Has a Timeout

**Impact: CRITICAL** — A missing timeout turns one slow dependency into an outage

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
  - Retries are only for safe or idempotent calls, at one layer ([rel-retry-one-layer](rules/rel-retry-one-layer.md)).
  - Calls a user waits on get a circuit breaker, so a down dependency fails in milliseconds, not seconds ([rel-circuit-breaker-bulkhead](rules/rel-circuit-breaker-bulkhead.md)).
- **Errors:** a timeout produces a typed error the caller can act on, and a plain error the client can act on, and a log line with the dependency's name and the time it took.

One way to do it: [`@nestjs/resilience`](https://docs.nestjs.com/reliability/resilience) puts a timeout on a handler with `@Timeout('1.5s')` and hands the handler the attempt's `AbortSignal`. `AbortSignal.timeout()` and the client's own timeout options, as above, need no package.

Reference: [rel-no-long-work-in-requests](rules/rel-no-long-work-in-requests.md), [obs-traces-metrics-alerts](rules/obs-traces-metrics-alerts.md), [Microservices: handling timeouts](https://docs.nestjs.com/microservices/basics#handling-timeouts)

**How to check it:**
- Each adapter's contract test proves the timeout against a fake that never answers, and asserts the fake saw the abort.
- A test adds up the route's budget (attempts × timeout + backoff) and compares it with the configured caller timeout.
- Lint: no `fetch(` without a `signal`, no `client.send(` without `timeout(`, no client constructed without a timeout option.

---

### 2.12 Side Effects Go Through a Transactional Outbox and a Durable Queue

**Impact: CRITICAL** — Without it, effects are lost on crash, sent twice, or sent for data that rolled back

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
- **Nothing is published inside the transaction.** The relay publishes after commit ([rel-no-network-in-transactions](rules/rel-no-network-in-transactions.md)).
- **Payloads:** a payload is a snapshot taken when the row is written. Give it a version: a message written by the previous release can be delivered after a deploy.
- **One message per destination.** The same event for two destinations is two rows in the same transaction.
- **Order:** messages that share a key are published in the order they were added. Give each ordered stream its own key. A retrying message holds back the rest of its key.
- **At least once:** the guarantee is at-least-once delivery. Every consumer is idempotent ([rel-idempotent-consumers](rules/rel-idempotent-consumers.md)). A handler reads the current state when it can, rather than trusting an old payload.
- **Retries and dead letters:**
  - Retries back off exponentially, with jitter and a cap. Size them to how long the downstream can be down.
  - An error that cannot succeed later goes to the dead-letter table at once.
  - Dead letters keep the error of each attempt, raise an alert ([obs-traces-metrics-alerts](rules/obs-traces-metrics-alerts.md)), and can be requeued by a person, with the same id. Protect those routes: dead letters hold full payloads.
- **Several instances:** relays claim with a lease and a token. A later write for a message must present the token, so a relay that stalled past its lease cannot overwrite the one that took over. Keep the publish timeout well below the lease.
- **Watch the lag:** alert on the age of the oldest unpublished message, and on the count of dead letters.
- **Shutdown:** the relay stops claiming, finishes its publishes and releases its leases ([devops-graceful-shutdown](rules/devops-graceful-shutdown.md)).
- **Events between modules:** modules react to each other through these events, not by importing each other's internals.

One way to do it: [`@nestjs/outbox`](https://docs.nestjs.com/reliability/outbox) implements this: `outbox.add(tx, { topic, payload })` inside your transaction, `@OnOutboxMessage(topic, { consumer })` handlers with an inbox, a relay with leases, and a dead-letter service. Postgres queues such as pg-boss or Graphile Worker are another way, when the enqueue runs on your transaction.

Reference: [rel-durable-background-work](rules/rel-durable-background-work.md), [rel-shared-store-not-memory](rules/rel-shared-store-not-memory.md), [arch-use-events](rules/arch-use-events.md), [micro-use-queues](rules/micro-use-queues.md)

**How to check it:**
- A test fails the transaction after the message was added, and asserts nothing is published.
- A test stops the relay after it published and before it recorded that, restarts it, and asserts the consumer's effect happened once.
- A test with a handler that always fails asserts the message reaches the dead-letter table, with an alert.
- Lint: no `emit(`, `publish(` or queue `add(` on an in-memory or separate connection in a command handler, for an effect that must not be lost.

---

## 3. Dependency Injection

**Section Impact: CRITICAL**

### 3.1 Avoid Service Locator Anti-Pattern

**Impact: HIGH** — Hides dependencies and breaks testability

Avoid using `ModuleRef.get()` or global containers to resolve dependencies at runtime. This hides dependencies, makes code harder to test, and breaks the benefits of dependency injection. Use constructor injection instead.

**Incorrect (service locator anti-pattern):**

```typescript
// Use ModuleRef to get dependencies dynamically
@Injectable()
export class OrdersService {
  constructor(private moduleRef: ModuleRef) {}

  async createOrder(dto: CreateOrderDto): Promise<Order> {
    // Dependencies are hidden - not visible in constructor
    const usersService = this.moduleRef.get(UsersService);
    const inventoryService = this.moduleRef.get(InventoryService);
    const paymentService = this.moduleRef.get(PaymentService);

    const user = await usersService.findOne(dto.userId);
    // ... rest of logic
  }
}

// Global singleton container
class ServiceContainer {
  private static instance: ServiceContainer;
  private services = new Map<string, any>();

  static getInstance(): ServiceContainer {
    if (!this.instance) {
      this.instance = new ServiceContainer();
    }
    return this.instance;
  }

  get<T>(key: string): T {
    return this.services.get(key);
  }
}
```

**Correct (constructor injection with explicit dependencies):**

```typescript
// Use constructor injection - dependencies are explicit
@Injectable()
export class OrdersService {
  constructor(
    private usersService: UsersService,
    private inventoryService: InventoryService,
    private paymentService: PaymentService,
  ) {}

  async createOrder(dto: CreateOrderDto): Promise<Order> {
    const user = await this.usersService.findOne(dto.userId);
    const inventory = await this.inventoryService.check(dto.items);
    // Dependencies are clear and testable
  }
}

// Easy to test with mocks
describe('OrdersService', () => {
  let service: OrdersService;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        OrdersService,
        { provide: UsersService, useValue: mockUsersService },
        { provide: InventoryService, useValue: mockInventoryService },
        { provide: PaymentService, useValue: mockPaymentService },
      ],
    }).compile();

    service = module.get(OrdersService);
  });
});

// VALID: Factory pattern for dynamic instantiation
@Injectable()
export class HandlerFactory {
  constructor(private moduleRef: ModuleRef) {}

  getHandler(type: string): Handler {
    switch (type) {
      case 'email':
        return this.moduleRef.get(EmailHandler);
      case 'sms':
        return this.moduleRef.get(SmsHandler);
      default:
        return this.moduleRef.get(DefaultHandler);
    }
  }
}
```

Reference: [NestJS Module Reference](https://docs.nestjs.com/fundamentals/module-ref)

---

### 3.2 Apply Interface Segregation Principle

**Impact: HIGH** — Reduces coupling and improves testability by 30-50%

Clients should not be forced to depend on interfaces they don't use. In NestJS, this means keeping interfaces small and focused on specific capabilities rather than creating "fat" interfaces that bundle unrelated methods. When a service only needs to send emails, it shouldn't depend on an interface that also includes SMS, push notifications, and logging. Split large interfaces into role-based ones.

**Incorrect (fat interface forcing unused dependencies):**

```typescript
// Fat interface - forces all consumers to depend on everything
interface NotificationService {
  sendEmail(to: string, subject: string, body: string): Promise<void>;
  sendSms(phone: string, message: string): Promise<void>;
  sendPush(userId: string, notification: PushPayload): Promise<void>;
  sendSlack(channel: string, message: string): Promise<void>;
  logNotification(type: string, payload: any): Promise<void>;
  getDeliveryStatus(id: string): Promise<DeliveryStatus>;
  retryFailed(id: string): Promise<void>;
  scheduleNotification(dto: ScheduleDto): Promise<string>;
}

// Consumer only needs email, but must mock everything for tests
@Injectable()
export class OrdersService {
  constructor(
    private notifications: NotificationService, // Depends on 8 methods, uses 1
  ) {}

  async confirmOrder(order: Order): Promise<void> {
    await this.notifications.sendEmail(
      order.customer.email,
      'Order Confirmed',
      `Your order ${order.id} has been confirmed.`,
    );
  }
}

// Testing is painful - must mock unused methods
const mockNotificationService = {
  sendEmail: jest.fn(),
  sendSms: jest.fn(),           // Never used, but required
  sendPush: jest.fn(),          // Never used, but required
  sendSlack: jest.fn(),         // Never used, but required
  logNotification: jest.fn(),   // Never used, but required
  getDeliveryStatus: jest.fn(), // Never used, but required
  retryFailed: jest.fn(),       // Never used, but required
  scheduleNotification: jest.fn(), // Never used, but required
};
```

**Correct (segregated interfaces by capability):**

```typescript
// Segregated interfaces - each focused on one capability
interface EmailSender {
  sendEmail(to: string, subject: string, body: string): Promise<void>;
}

interface SmsSender {
  sendSms(phone: string, message: string): Promise<void>;
}

interface PushSender {
  sendPush(userId: string, notification: PushPayload): Promise<void>;
}

interface NotificationLogger {
  logNotification(type: string, payload: any): Promise<void>;
}

interface NotificationScheduler {
  scheduleNotification(dto: ScheduleDto): Promise<string>;
}

// Implementation can implement multiple interfaces
@Injectable()
export class NotificationService implements EmailSender, SmsSender, PushSender {
  async sendEmail(to: string, subject: string, body: string): Promise<void> {
    // Email implementation
  }

  async sendSms(phone: string, message: string): Promise<void> {
    // SMS implementation
  }

  async sendPush(userId: string, notification: PushPayload): Promise<void> {
    // Push implementation
  }
}

// Or separate implementations
@Injectable()
export class SendGridEmailService implements EmailSender {
  async sendEmail(to: string, subject: string, body: string): Promise<void> {
    // SendGrid-specific implementation
  }
}

// Consumer depends only on what it needs
@Injectable()
export class OrdersService {
  constructor(
    @Inject(EMAIL_SENDER) private emailSender: EmailSender, // Minimal dependency
  ) {}

  async confirmOrder(order: Order): Promise<void> {
    await this.emailSender.sendEmail(
      order.customer.email,
      'Order Confirmed',
      `Your order ${order.id} has been confirmed.`,
    );
  }
}

// Testing is simple - only mock what's used
const mockEmailSender: EmailSender = {
  sendEmail: jest.fn(),
};

// Module registration with tokens
export const EMAIL_SENDER = Symbol('EMAIL_SENDER');
export const SMS_SENDER = Symbol('SMS_SENDER');

@Module({
  providers: [
    { provide: EMAIL_SENDER, useClass: SendGridEmailService },
    { provide: SMS_SENDER, useClass: TwilioSmsService },
  ],
  exports: [EMAIL_SENDER, SMS_SENDER],
})
export class NotificationModule {}
```

**Combining interfaces when needed:**

```typescript
// Sometimes a consumer legitimately needs multiple capabilities
interface EmailAndSmsSender extends EmailSender, SmsSender {}

// Or use intersection types
type MultiChannelSender = EmailSender & SmsSender & PushSender;

// Consumer that genuinely needs multiple channels
@Injectable()
export class AlertService {
  constructor(
    @Inject(MULTI_CHANNEL_SENDER)
    private sender: EmailSender & SmsSender,
  ) {}

  async sendCriticalAlert(user: User, message: string): Promise<void> {
    await Promise.all([
      this.sender.sendEmail(user.email, 'Critical Alert', message),
      this.sender.sendSms(user.phone, message),
    ]);
  }
}
```

Reference: [Interface Segregation Principle](https://en.wikipedia.org/wiki/Interface_segregation_principle)

---

### 3.3 Honor Liskov Substitution Principle

**Impact: HIGH** — Ensures implementations are truly interchangeable without breaking callers

Subtypes must be substitutable for their base types without altering program correctness. In NestJS with dependency injection, this means any implementation of an interface or abstract class must honor the contract completely. A mock payment service used in tests must behave like a real payment service (return similar shapes, handle errors the same way). Violating LSP causes subtle bugs when swapping implementations.

**Incorrect (implementation violates the contract):**

```typescript
// Base interface with clear contract
interface PaymentGateway {
  /**
   * Charges the specified amount.
   * @returns PaymentResult on success
   * @throws PaymentFailedException on payment failure
   */
  charge(amount: number, currency: string): Promise<PaymentResult>;
}

// Production implementation - follows the contract
@Injectable()
export class StripeService implements PaymentGateway {
  async charge(amount: number, currency: string): Promise<PaymentResult> {
    const response = await this.stripe.charges.create({ amount, currency });
    return { success: true, transactionId: response.id, amount };
  }
}

// Mock that violates LSP - different behavior!
@Injectable()
export class MockPaymentService implements PaymentGateway {
  async charge(amount: number, currency: string): Promise<PaymentResult> {
    // VIOLATION 1: Throws for valid input (contract says return PaymentResult)
    if (amount > 1000) {
      throw new Error('Mock does not support large amounts');
    }

    // VIOLATION 2: Returns null instead of PaymentResult
    if (currency !== 'USD') {
      return null as any; // Real service would convert or reject properly
    }

    // VIOLATION 3: Missing required field
    return { success: true } as PaymentResult; // Missing transactionId!
  }
}

// Consumer trusts the contract
@Injectable()
export class OrdersService {
  constructor(@Inject(PAYMENT_GATEWAY) private payment: PaymentGateway) {}

  async checkout(order: Order): Promise<void> {
    const result = await this.payment.charge(order.total, order.currency);
    // These fail with MockPaymentService:
    await this.saveTransaction(result.transactionId); // undefined!
    await this.sendReceipt(result); // might be null!
  }
}
```

**Correct (implementations honor the contract):**

```typescript
// Well-defined interface with documented behavior
interface PaymentGateway {
  /**
   * Charges the specified amount.
   * @param amount - Amount in smallest currency unit (cents)
   * @param currency - ISO 4217 currency code
   * @returns PaymentResult with transactionId, success status, and amount
   * @throws PaymentFailedException if charge is declined
   * @throws InvalidCurrencyException if currency is not supported
   */
  charge(amount: number, currency: string): Promise<PaymentResult>;

  /**
   * Refunds a previous charge.
   * @throws TransactionNotFoundException if transactionId is invalid
   */
  refund(transactionId: string, amount?: number): Promise<RefundResult>;
}

// Production implementation
@Injectable()
export class StripeService implements PaymentGateway {
  async charge(amount: number, currency: string): Promise<PaymentResult> {
    try {
      const response = await this.stripe.charges.create({ amount, currency });
      return {
        success: true,
        transactionId: response.id,
        amount: response.amount,
      };
    } catch (error) {
      if (error.type === 'card_error') {
        throw new PaymentFailedException(error.message);
      }
      throw error;
    }
  }

  async refund(transactionId: string, amount?: number): Promise<RefundResult> {
    // Implementation...
  }
}

// Mock that honors LSP - same contract, same behavior shape
@Injectable()
export class MockPaymentService implements PaymentGateway {
  private transactions = new Map<string, PaymentResult>();

  async charge(amount: number, currency: string): Promise<PaymentResult> {
    // Honor the contract: validate currency like real service would
    if (!['USD', 'EUR', 'GBP'].includes(currency)) {
      throw new InvalidCurrencyException(`Unsupported currency: ${currency}`);
    }

    // Simulate decline for specific test scenarios
    if (amount === 99999) {
      throw new PaymentFailedException('Card declined (test scenario)');
    }

    // Return same shape as production
    const result: PaymentResult = {
      success: true,
      transactionId: `mock_${Date.now()}_${Math.random().toString(36)}`,
      amount,
    };

    this.transactions.set(result.transactionId, result);
    return result;
  }

  async refund(transactionId: string, amount?: number): Promise<RefundResult> {
    // Honor the contract: throw if transaction not found
    if (!this.transactions.has(transactionId)) {
      throw new TransactionNotFoundException(transactionId);
    }

    return {
      success: true,
      refundId: `refund_${transactionId}`,
      amount: amount ?? this.transactions.get(transactionId)!.amount,
    };
  }
}

// Consumer can swap implementations safely
@Injectable()
export class OrdersService {
  constructor(@Inject(PAYMENT_GATEWAY) private payment: PaymentGateway) {}

  async checkout(order: Order): Promise<Order> {
    try {
      const result = await this.payment.charge(order.total, order.currency);
      // Works with both StripeService and MockPaymentService
      order.transactionId = result.transactionId;
      order.status = 'paid';
      return order;
    } catch (error) {
      if (error instanceof PaymentFailedException) {
        order.status = 'payment_failed';
        return order;
      }
      throw error;
    }
  }
}
```

**Testing LSP compliance:**

```typescript
// Shared test suite that any implementation must pass
function testPaymentGatewayContract(
  createGateway: () => PaymentGateway,
) {
  describe('PaymentGateway contract', () => {
    let gateway: PaymentGateway;

    beforeEach(() => {
      gateway = createGateway();
    });

    it('returns PaymentResult with all required fields', async () => {
      const result = await gateway.charge(1000, 'USD');
      expect(result).toHaveProperty('success');
      expect(result).toHaveProperty('transactionId');
      expect(result).toHaveProperty('amount');
      expect(typeof result.transactionId).toBe('string');
    });

    it('throws InvalidCurrencyException for unsupported currency', async () => {
      await expect(gateway.charge(1000, 'INVALID'))
        .rejects.toThrow(InvalidCurrencyException);
    });

    it('throws TransactionNotFoundException for invalid refund', async () => {
      await expect(gateway.refund('nonexistent'))
        .rejects.toThrow(TransactionNotFoundException);
    });
  });
}

// Run against all implementations
describe('StripeService', () => {
  testPaymentGatewayContract(() => new StripeService(mockStripeClient));
});

describe('MockPaymentService', () => {
  testPaymentGatewayContract(() => new MockPaymentService());
});
```

Reference: [Liskov Substitution Principle](https://en.wikipedia.org/wiki/Liskov_substitution_principle)

---

### 3.4 Prefer Constructor Injection

**Impact: CRITICAL** — Required for proper DI and testing

Always use constructor injection over property injection. Constructor injection makes dependencies explicit, enables TypeScript type checking, ensures dependencies are available when the class is instantiated, and improves testability. This is required for proper DI, testing, and TypeScript support.

**Incorrect (property injection with hidden dependencies):**

```typescript
// Property injection - avoid unless necessary
@Injectable()
export class UsersService {
  @Inject()
  private userRepo: UserRepository; // Hidden dependency

  @Inject('CONFIG')
  private config: ConfigType; // Also hidden

  async findAll() {
    return this.userRepo.find();
  }
}

// Problems:
// 1. Dependencies not visible in constructor
// 2. Service can be instantiated without dependencies in tests
// 3. TypeScript can't enforce dependency types at instantiation
```

**Correct (constructor injection with explicit dependencies):**

```typescript
// Constructor injection - explicit and testable
@Injectable()
export class UsersService {
  constructor(
    private readonly userRepo: UserRepository,
    @Inject('CONFIG') private readonly config: ConfigType,
  ) {}

  async findAll(): Promise<User[]> {
    return this.userRepo.find();
  }
}

// Testing is straightforward
describe('UsersService', () => {
  let service: UsersService;
  let mockRepo: jest.Mocked<UserRepository>;

  beforeEach(() => {
    mockRepo = {
      find: jest.fn(),
      save: jest.fn(),
    } as any;

    service = new UsersService(mockRepo, { dbUrl: 'test' });
  });

  it('should find all users', async () => {
    mockRepo.find.mockResolvedValue([{ id: '1', name: 'Test' }]);
    const result = await service.findAll();
    expect(result).toHaveLength(1);
  });
});

// Only use property injection for optional dependencies
@Injectable()
export class LoggingService {
  @Optional()
  @Inject('ANALYTICS')
  private analytics?: AnalyticsService;

  log(message: string) {
    console.log(message);
    this.analytics?.track('log', message); // Optional enhancement
  }
}
```

Reference: [NestJS Providers](https://docs.nestjs.com/providers)

---

### 3.5 Understand Provider Scopes

**Impact: CRITICAL** — Prevents data leaks and performance issues

NestJS has three provider scopes: DEFAULT (singleton), REQUEST (per-request instance), and TRANSIENT (new instance for each injection). Most providers should be singletons. Request-scoped providers have performance implications as they bubble up through the dependency tree. Understanding scopes prevents memory leaks and incorrect data sharing.

**Incorrect (wrong scope usage):**

```typescript
// Request-scoped when not needed (performance hit)
@Injectable({ scope: Scope.REQUEST })
export class UsersService {
  // This creates a new instance for EVERY request
  // All dependencies also become request-scoped
  async findAll() {
    return this.userRepo.find();
  }
}

// Singleton with mutable request state
@Injectable() // Default: singleton
export class RequestContextService {
  private userId: string; // DANGER: Shared across all requests!

  setUser(userId: string) {
    this.userId = userId; // Overwrites for all concurrent requests
  }

  getUser() {
    return this.userId; // Returns wrong user!
  }
}
```

**Correct (appropriate scope for each use case):**

```typescript
// Singleton for stateless services (default, most common)
@Injectable()
export class UsersService {
  constructor(private readonly userRepo: UserRepository) {}

  async findById(id: string): Promise<User> {
    return this.userRepo.findOne({ where: { id } });
  }
}

// Request-scoped ONLY when you need request context
@Injectable({ scope: Scope.REQUEST })
export class RequestContextService {
  private userId: string;

  setUser(userId: string) {
    this.userId = userId;
  }

  getUser(): string {
    return this.userId;
  }
}

// Better: Use NestJS built-in request context
import { REQUEST } from '@nestjs/core';
import { Request } from 'express';

@Injectable({ scope: Scope.REQUEST })
export class AuditService {
  constructor(@Inject(REQUEST) private request: Request) {}

  log(action: string) {
    console.log(`User ${this.request.user?.id} performed ${action}`);
  }
}

// Best: Use ClsModule for async context (no scope bubble-up)
import { ClsService } from 'nestjs-cls';

@Injectable() // Stays singleton!
export class AuditService {
  constructor(private cls: ClsService) {}

  log(action: string) {
    const userId = this.cls.get('userId');
    console.log(`User ${userId} performed ${action}`);
  }
}
```

Reference: [NestJS Injection Scopes](https://docs.nestjs.com/fundamentals/injection-scopes)

---

### 3.6 Use Injection Tokens for Interfaces

**Impact: HIGH** — Enables interface-based DI at runtime

TypeScript interfaces are erased at compile time and can't be used as injection tokens. Use string tokens, symbols, or abstract classes when you want to inject implementations of interfaces. This enables swapping implementations for testing or different environments.

**Incorrect (interface can't be used as token):**

```typescript
// Interface can't be used as injection token
interface PaymentGateway {
  charge(amount: number): Promise<PaymentResult>;
}

@Injectable()
export class StripeService implements PaymentGateway {
  charge(amount: number) { /* ... */ }
}

@Injectable()
export class OrdersService {
  // This WON'T work - PaymentGateway doesn't exist at runtime
  constructor(private payment: PaymentGateway) {}
}
```

**Correct (symbol tokens or abstract classes):**

```typescript
// Option 1: String/Symbol tokens (most flexible)
export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');

export interface PaymentGateway {
  charge(amount: number): Promise<PaymentResult>;
}

@Injectable()
export class StripeService implements PaymentGateway {
  async charge(amount: number): Promise<PaymentResult> {
    // Stripe implementation
  }
}

@Injectable()
export class MockPaymentService implements PaymentGateway {
  async charge(amount: number): Promise<PaymentResult> {
    return { success: true, id: 'mock-id' };
  }
}

// Module registration
@Module({
  providers: [
    {
      provide: PAYMENT_GATEWAY,
      useClass: process.env.NODE_ENV === 'test'
        ? MockPaymentService
        : StripeService,
    },
  ],
  exports: [PAYMENT_GATEWAY],
})
export class PaymentModule {}

// Injection
@Injectable()
export class OrdersService {
  constructor(
    @Inject(PAYMENT_GATEWAY) private payment: PaymentGateway,
  ) {}

  async createOrder(dto: CreateOrderDto) {
    await this.payment.charge(dto.amount);
  }
}

// Option 2: Abstract class (carries runtime type info)
export abstract class PaymentGateway {
  abstract charge(amount: number): Promise<PaymentResult>;
}

@Injectable()
export class StripeService extends PaymentGateway {
  async charge(amount: number): Promise<PaymentResult> {
    // Implementation
  }
}

// No @Inject needed with abstract class
@Injectable()
export class OrdersService {
  constructor(private payment: PaymentGateway) {}
}
```

Reference: [NestJS Custom Providers](https://docs.nestjs.com/fundamentals/custom-providers)

---

## 4. Error Handling

**Section Impact: HIGH**

### 4.1 Handle Async Errors Properly

**Impact: HIGH** — Prevents process crashes from unhandled rejections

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
- **It must happen:** record it in the transaction and let a relay deliver it with retries ([rel-transactional-outbox](rules/rel-transactional-outbox.md)), to an idempotent handler ([rel-idempotent-consumers](rules/rel-idempotent-consumers.md)). No un-awaited promise for this work ([rel-durable-background-work](rules/rel-durable-background-work.md)).
- **It runs on a schedule:** one instance per tick ([rel-one-instance-jobs](rules/rel-one-instance-jobs.md)).

Reference: [Node.js Unhandled Rejections](https://nodejs.org/api/process.html#event-unhandledrejection)

---

### 4.2 Throw HTTP Exceptions from Services

**Impact: HIGH** — Keeps controllers thin and simplifies error handling

It's acceptable (and often preferable) to throw `HttpException` subclasses from services in HTTP applications. This keeps controllers thin and allows services to communicate appropriate error states. For truly layer-agnostic services, use domain exceptions that map to HTTP status codes.

**Incorrect (return error objects instead of throwing):**

```typescript
// Return error objects instead of throwing
@Injectable()
export class UsersService {
  async findById(id: string): Promise<{ user?: User; error?: string }> {
    const user = await this.repo.findOne({ where: { id } });
    if (!user) {
      return { error: 'User not found' }; // Controller must check this
    }
    return { user };
  }
}

@Controller('users')
export class UsersController {
  @Get(':id')
  async findOne(@Param('id') id: string) {
    const result = await this.usersService.findById(id);
    if (result.error) {
      throw new NotFoundException(result.error);
    }
    return result.user;
  }
}
```

**Correct (throw exceptions directly from service):**

```typescript
// Throw exceptions directly from service
@Injectable()
export class UsersService {
  constructor(private readonly repo: UserRepository) {}

  async findById(id: string): Promise<User> {
    const user = await this.repo.findOne({ where: { id } });
    if (!user) {
      throw new NotFoundException(`User #${id} not found`);
    }
    return user;
  }

  async create(dto: CreateUserDto): Promise<User> {
    const existing = await this.repo.findOne({
      where: { email: dto.email },
    });
    if (existing) {
      throw new ConflictException('Email already registered');
    }
    return this.repo.save(dto);
  }

  async update(id: string, dto: UpdateUserDto): Promise<User> {
    const user = await this.findById(id); // Throws if not found
    Object.assign(user, dto);
    return this.repo.save(user);
  }
}

// Controller stays thin
@Controller('users')
export class UsersController {
  @Get(':id')
  findOne(@Param('id') id: string): Promise<User> {
    return this.usersService.findById(id);
  }

  @Post()
  create(@Body() dto: CreateUserDto): Promise<User> {
    return this.usersService.create(dto);
  }
}

// For layer-agnostic services, use domain exceptions
export class EntityNotFoundException extends Error {
  constructor(
    public readonly entity: string,
    public readonly id: string,
  ) {
    super(`${entity} with ID "${id}" not found`);
  }
}

// Map to HTTP in exception filter
@Catch(EntityNotFoundException)
export class EntityNotFoundFilter implements ExceptionFilter {
  catch(exception: EntityNotFoundException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    response.status(404).json({
      statusCode: 404,
      message: exception.message,
      entity: exception.entity,
      id: exception.id,
    });
  }
}
```

Reference: [NestJS Exception Filters](https://docs.nestjs.com/exception-filters)

---

### 4.3 Use Exception Filters for Error Handling

**Impact: HIGH** — Consistent, centralized error handling

Never catch exceptions and manually format error responses in controllers. Use NestJS exception filters to handle errors consistently across your application. Create custom exception filters for specific error types and a global filter for unhandled exceptions.

**Incorrect (manual error handling in controllers):**

```typescript
// Manual error handling in controllers
@Controller('users')
export class UsersController {
  @Get(':id')
  async findOne(@Param('id') id: string, @Res() res: Response) {
    try {
      const user = await this.usersService.findById(id);
      if (!user) {
        return res.status(404).json({
          statusCode: 404,
          message: 'User not found',
        });
      }
      return res.json(user);
    } catch (error) {
      console.error(error);
      return res.status(500).json({
        statusCode: 500,
        message: 'Internal server error',
      });
    }
  }
}
```

**Correct (exception filters with consistent handling):**

```typescript
// Use built-in and custom exceptions
@Controller('users')
export class UsersController {
  @Get(':id')
  async findOne(@Param('id') id: string): Promise<User> {
    const user = await this.usersService.findById(id);
    if (!user) {
      throw new NotFoundException(`User #${id} not found`);
    }
    return user;
  }
}

// Custom domain exception
export class UserNotFoundException extends NotFoundException {
  constructor(userId: string) {
    super({
      statusCode: 404,
      error: 'Not Found',
      message: `User with ID "${userId}" not found`,
      code: 'USER_NOT_FOUND',
    });
  }
}

// Custom exception filter for domain errors
@Catch(DomainException)
export class DomainExceptionFilter implements ExceptionFilter {
  catch(exception: DomainException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const status = exception.getStatus?.() || 400;

    response.status(status).json({
      statusCode: status,
      code: exception.code,
      message: exception.message,
      timestamp: new Date().toISOString(),
      path: request.url,
    });
  }
}

// Global exception filter for unhandled errors
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(private readonly logger: Logger) {}

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const message =
      exception instanceof HttpException
        ? exception.message
        : 'Internal server error';

    this.logger.error(
      `${request.method} ${request.url}`,
      exception instanceof Error ? exception.stack : exception,
    );

    response.status(status).json({
      statusCode: status,
      message,
      timestamp: new Date().toISOString(),
      path: request.url,
    });
  }
}

// Register globally in main.ts
app.useGlobalFilters(
  new AllExceptionsFilter(app.get(Logger)),
  new DomainExceptionFilter(),
);

// Or via module
@Module({
  providers: [
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
  ],
})
export class AppModule {}
```

Reference: [NestJS Exception Filters](https://docs.nestjs.com/exception-filters)

---

## 5. Security

**Section Impact: HIGH**

### 5.1 Implement Secure JWT Authentication

**Impact: CRITICAL** — Essential for secure APIs

Use `@nestjs/jwt` with `@nestjs/passport` for authentication. Store secrets securely, use appropriate token lifetimes, implement refresh tokens, and validate tokens properly. Never expose sensitive data in JWT payloads.

**Incorrect (insecure JWT implementation):**

```typescript
// Hardcode secrets
@Module({
  imports: [
    JwtModule.register({
      secret: 'my-secret-key', // Exposed in code
      signOptions: { expiresIn: '7d' }, // Too long
    }),
  ],
})
export class AuthModule {}

// Store sensitive data in JWT
async login(user: User): Promise<{ accessToken: string }> {
  const payload = {
    sub: user.id,
    email: user.email,
    password: user.password, // NEVER include password!
    ssn: user.ssn, // NEVER include sensitive data!
    isAdmin: user.isAdmin, // Can be tampered if not verified
  };
  return { accessToken: this.jwtService.sign(payload) };
}

// Skip token validation
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor() {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: 'my-secret',
    });
  }

  async validate(payload: any): Promise<any> {
    return payload; // No validation of user existence
  }
}
```

**Correct (secure JWT with refresh tokens):**

```typescript
// Secure JWT configuration
@Module({
  imports: [
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.get<string>('JWT_SECRET'),
        signOptions: {
          expiresIn: '15m', // Short-lived access tokens
          issuer: config.get<string>('JWT_ISSUER'),
          audience: config.get<string>('JWT_AUDIENCE'),
        },
      }),
    }),
    PassportModule.register({ defaultStrategy: 'jwt' }),
  ],
})
export class AuthModule {}

// Minimal JWT payload
@Injectable()
export class AuthService {
  async login(user: User): Promise<TokenResponse> {
    // Only include necessary, non-sensitive data
    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      roles: user.roles,
      iat: Math.floor(Date.now() / 1000),
    };

    const accessToken = this.jwtService.sign(payload);
    const refreshToken = await this.createRefreshToken(user.id);

    return { accessToken, refreshToken, expiresIn: 900 };
  }

  private async createRefreshToken(userId: string): Promise<string> {
    const token = randomBytes(32).toString('hex');
    const hashedToken = await bcrypt.hash(token, 10);

    await this.refreshTokenRepo.save({
      userId,
      token: hashedToken,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), // 7 days
    });

    return token;
  }
}

// Proper JWT strategy with validation
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private config: ConfigService,
    private usersService: UsersService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: config.get<string>('JWT_SECRET'),
      ignoreExpiration: false,
      issuer: config.get<string>('JWT_ISSUER'),
      audience: config.get<string>('JWT_AUDIENCE'),
    });
  }

  async validate(payload: JwtPayload): Promise<User> {
    // Verify user still exists and is active
    const user = await this.usersService.findById(payload.sub);

    if (!user || !user.isActive) {
      throw new UnauthorizedException('User not found or inactive');
    }

    // Verify token wasn't issued before password change
    if (user.passwordChangedAt) {
      const tokenIssuedAt = new Date(payload.iat * 1000);
      if (tokenIssuedAt < user.passwordChangedAt) {
        throw new UnauthorizedException('Token invalidated by password change');
      }
    }

    return user;
  }
}
```

Reference: [NestJS Authentication](https://docs.nestjs.com/security/authentication)

---

### 5.2 Implement Rate Limiting

**Impact: HIGH** — Protects against abuse and ensures fair resource usage

Use `@nestjs/throttler` to limit request rates per client. Apply different limits for different endpoints - stricter for auth endpoints, more relaxed for read operations. Consider using Redis for distributed rate limiting in clustered deployments.

**Incorrect (no rate limiting on sensitive endpoints):**

```typescript
// No rate limiting on sensitive endpoints
@Controller('auth')
export class AuthController {
  @Post('login')
  async login(@Body() dto: LoginDto): Promise<TokenResponse> {
    // Attackers can brute-force credentials
    return this.authService.login(dto);
  }

  @Post('forgot-password')
  async forgotPassword(@Body() dto: ForgotPasswordDto): Promise<void> {
    // Can be abused to spam users with emails
    return this.authService.sendResetEmail(dto.email);
  }
}

// Same limits for all endpoints
@UseGuards(ThrottlerGuard)
@Controller('api')
export class ApiController {
  @Get('public-data')
  async getPublic() {} // Should allow more requests

  @Post('process-payment')
  async payment() {} // Should be more restrictive
}
```

**Correct (configured throttler with endpoint-specific limits):**

```typescript
// Configure throttler globally with multiple limits
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';

@Module({
  imports: [
    ThrottlerModule.forRoot([
      {
        name: 'short',
        ttl: 1000, // 1 second
        limit: 3, // 3 requests per second
      },
      {
        name: 'medium',
        ttl: 10000, // 10 seconds
        limit: 20, // 20 requests per 10 seconds
      },
      {
        name: 'long',
        ttl: 60000, // 1 minute
        limit: 100, // 100 requests per minute
      },
    ]),
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}

// Override limits per endpoint
@Controller('auth')
export class AuthController {
  @Post('login')
  @Throttle({ short: { limit: 5, ttl: 60000 } }) // 5 attempts per minute
  async login(@Body() dto: LoginDto): Promise<TokenResponse> {
    return this.authService.login(dto);
  }

  @Post('forgot-password')
  @Throttle({ short: { limit: 3, ttl: 3600000 } }) // 3 per hour
  async forgotPassword(@Body() dto: ForgotPasswordDto): Promise<void> {
    return this.authService.sendResetEmail(dto.email);
  }
}

// Skip throttling for certain routes
@Controller('health')
export class HealthController {
  @Get()
  @SkipThrottle()
  check(): string {
    return 'OK';
  }
}

// Custom throttle per user type
@Injectable()
export class CustomThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Request): Promise<string> {
    // Use user ID if authenticated, IP otherwise
    return req.user?.id || req.ip;
  }

  protected async getLimit(context: ExecutionContext): Promise<number> {
    const request = context.switchToHttp().getRequest();

    // Higher limits for authenticated users
    if (request.user) {
      return request.user.isPremium ? 1000 : 200;
    }

    return 50; // Anonymous users
  }
}
```

Reference: [NestJS Throttler](https://docs.nestjs.com/security/rate-limiting)

---

### 5.3 Sanitize Output to Prevent XSS

**Impact: HIGH** — XSS vulnerabilities can compromise user sessions and data

While NestJS APIs typically return JSON (which browsers don't execute), XSS risks exist when rendering HTML, storing user content, or when frontend frameworks improperly handle API responses. Sanitize user-generated content before storage and use proper Content-Type headers.

**Incorrect (storing raw HTML without sanitization):**

```typescript
// Store raw HTML from users
@Injectable()
export class CommentsService {
  async create(dto: CreateCommentDto): Promise<Comment> {
    // User can inject: <script>steal(document.cookie)</script>
    return this.repo.save({
      content: dto.content, // Raw, unsanitized
      authorId: dto.authorId,
    });
  }
}

// Return HTML without sanitization
@Controller('pages')
export class PagesController {
  @Get(':slug')
  @Header('Content-Type', 'text/html')
  async getPage(@Param('slug') slug: string): Promise<string> {
    const page = await this.pagesService.findBySlug(slug);
    // If page.content contains user input, XSS is possible
    return `<html><body>${page.content}</body></html>`;
  }
}

// Reflect user input in errors
@Get(':id')
async findOne(@Param('id') id: string): Promise<User> {
  const user = await this.repo.findOne({ where: { id } });
  if (!user) {
    // XSS if id contains malicious content and error is rendered
    throw new NotFoundException(`User ${id} not found`);
  }
  return user;
}
```

**Correct (sanitize content and use proper headers):**

```typescript
// Sanitize HTML content before storage
import * as sanitizeHtml from 'sanitize-html';

@Injectable()
export class CommentsService {
  private readonly sanitizeOptions: sanitizeHtml.IOptions = {
    allowedTags: ['b', 'i', 'em', 'strong', 'a', 'p', 'br'],
    allowedAttributes: {
      a: ['href', 'title'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
  };

  async create(dto: CreateCommentDto): Promise<Comment> {
    return this.repo.save({
      content: sanitizeHtml(dto.content, this.sanitizeOptions),
      authorId: dto.authorId,
    });
  }
}

// Use validation pipe to strip HTML
import { Transform } from 'class-transformer';

export class CreatePostDto {
  @IsString()
  @MaxLength(1000)
  @Transform(({ value }) => sanitizeHtml(value, { allowedTags: [] }))
  title: string;

  @IsString()
  @Transform(({ value }) =>
    sanitizeHtml(value, {
      allowedTags: ['p', 'br', 'b', 'i', 'a'],
      allowedAttributes: { a: ['href'] },
    }),
  )
  content: string;
}

// Set proper Content-Type headers
@Controller('api')
export class ApiController {
  @Get('data')
  @Header('Content-Type', 'application/json')
  async getData(): Promise<DataResponse> {
    // JSON response - browser won't execute scripts
    return this.service.getData();
  }
}

// Sanitize error messages
@Get(':id')
async findOne(@Param('id', ParseUUIDPipe) id: string): Promise<User> {
  const user = await this.repo.findOne({ where: { id } });
  if (!user) {
    // UUID validation ensures safe format
    throw new NotFoundException('User not found');
  }
  return user;
}

// Use Helmet for CSP headers
import helmet from 'helmet';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'https:'],
        },
      },
    }),
  );

  await app.listen(3000);
}
```

Reference: [OWASP XSS Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html)

---

### 5.4 Use Guards for Authentication and Authorization

**Impact: HIGH** — Enforces access control before handlers execute

Guards determine whether a request should be handled based on authentication state, roles, permissions, or other conditions. They run after middleware but before pipes and interceptors, making them ideal for access control. Use guards instead of manual checks in controllers.

**Incorrect (manual auth checks in every handler):**

```typescript
// Manual auth checks in every handler
@Controller('admin')
export class AdminController {
  @Get('users')
  async getUsers(@Request() req) {
    if (!req.user) {
      throw new UnauthorizedException();
    }
    if (!req.user.roles.includes('admin')) {
      throw new ForbiddenException();
    }
    return this.adminService.getUsers();
  }

  @Delete('users/:id')
  async deleteUser(@Request() req, @Param('id') id: string) {
    if (!req.user) {
      throw new UnauthorizedException();
    }
    if (!req.user.roles.includes('admin')) {
      throw new ForbiddenException();
    }
    return this.adminService.deleteUser(id);
  }
}
```

**Correct (guards with declarative decorators):**

```typescript
// JWT Auth Guard
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private jwtService: JwtService,
    private reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Check for @Public() decorator
    const isPublic = this.reflector.getAllAndOverride<boolean>('isPublic', [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest();
    const token = this.extractToken(request);

    if (!token) {
      throw new UnauthorizedException('No token provided');
    }

    try {
      request.user = await this.jwtService.verifyAsync(token);
      return true;
    } catch {
      throw new UnauthorizedException('Invalid token');
    }
  }

  private extractToken(request: Request): string | undefined {
    const [type, token] = request.headers.authorization?.split(' ') ?? [];
    return type === 'Bearer' ? token : undefined;
  }
}

// Roles Guard
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<Role[]>('roles', [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!requiredRoles) return true;

    const { user } = context.switchToHttp().getRequest();
    return requiredRoles.some((role) => user.roles?.includes(role));
  }
}

// Decorators
export const Public = () => SetMetadata('isPublic', true);
export const Roles = (...roles: Role[]) => SetMetadata('roles', roles);

// Register guards globally
@Module({
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}

// Clean controller
@Controller('admin')
@Roles(Role.Admin) // Applied to all routes
export class AdminController {
  @Get('users')
  getUsers(): Promise<User[]> {
    return this.adminService.getUsers();
  }

  @Delete('users/:id')
  deleteUser(@Param('id') id: string): Promise<void> {
    return this.adminService.deleteUser(id);
  }

  @Public() // Override: no auth required
  @Get('health')
  health() {
    return { status: 'ok' };
  }
}
```

Reference: [NestJS Guards](https://docs.nestjs.com/guards)

---

### 5.5 Validate All Input with DTOs and Pipes

**Impact: HIGH** — First line of defense against attacks

Always validate incoming data using class-validator decorators on DTOs and the global ValidationPipe. Never trust user input. Validate all request bodies, query parameters, and route parameters before processing.

**Incorrect (trust raw input without validation):**

```typescript
// Trust raw input without validation
@Controller('users')
export class UsersController {
  @Post()
  create(@Body() body: any) {
    // body could contain anything - SQL injection, XSS, etc.
    return this.usersService.create(body);
  }

  @Get()
  findAll(@Query() query: any) {
    // query.limit could be "'; DROP TABLE users; --"
    return this.usersService.findAll(query.limit);
  }
}

// DTOs without validation decorators
export class CreateUserDto {
  name: string;    // No validation
  email: string;   // Could be "not-an-email"
  age: number;     // Could be "abc" or -999
}
```

**Correct (validated DTOs with global ValidationPipe):**

```typescript
// Enable ValidationPipe globally in main.ts
async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,              // Strip unknown properties
      forbidNonWhitelisted: true,   // Throw on unknown properties
      transform: true,              // Auto-transform to DTO types
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );

  await app.listen(3000);
}

// Create well-validated DTOs
import {
  IsString,
  IsEmail,
  IsInt,
  Min,
  Max,
  IsOptional,
  MinLength,
  MaxLength,
  Matches,
  IsNotEmpty,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

export class CreateUserDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(100)
  @Transform(({ value }) => value?.trim())
  name: string;

  @IsEmail()
  @Transform(({ value }) => value?.toLowerCase().trim())
  email: string;

  @IsInt()
  @Min(0)
  @Max(150)
  age: number;

  @IsString()
  @MinLength(8)
  @MaxLength(100)
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/, {
    message: 'Password must contain uppercase, lowercase, and number',
  })
  password: string;
}

// Query DTO with defaults and transformation
export class FindUsersQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset: number = 0;
}

// Param validation
export class UserIdParamDto {
  @IsUUID('4')
  id: string;
}

@Controller('users')
export class UsersController {
  @Post()
  create(@Body() dto: CreateUserDto): Promise<User> {
    // dto is guaranteed to be valid
    return this.usersService.create(dto);
  }

  @Get()
  findAll(@Query() query: FindUsersQueryDto): Promise<User[]> {
    // query.limit is a number, query.search is sanitized
    return this.usersService.findAll(query);
  }

  @Get(':id')
  findOne(@Param() params: UserIdParamDto): Promise<User> {
    // params.id is a valid UUID
    return this.usersService.findById(params.id);
  }
}
```

Reference: [NestJS Validation](https://docs.nestjs.com/application/validation)

---

## 6. Observability

**Section Impact: HIGH**

### 6.1 Traces, Metrics, Request IDs and Alerts from Day One

**Impact: HIGH** — Failures nobody sees are failures nobody fixes

Logs alone are not monitoring. Every service ships with:
- structured logs that carry a request id;
- distributed traces across HTTP, jobs and outbound calls;
- metrics for rates, errors, durations and queue depth;
- alerts on the events that mean money or data is at risk.

Use OpenTelemetry (OTLP) so the backend can be swapped freely. Locally: a collector with Grafana, Tempo, Loki and Prometheus. In production: a hosted or self-run backend.

**Incorrect:**

```typescript
this.logger.warn('job dead-lettered', jobId);   // a log line nobody watches
// no request id, no trace, no metric, no alert; spend on paid calls unknown
```

**Correct:**

```typescript
// main.ts: OTel SDK started before Nest (auto-instrument http, pg, queue, fetch); off unless OTEL_EXPORTER_OTLP_ENDPOINT is set.
// A global interceptor sets the request id (incoming header, else a new one), puts it on the response and in the log context,
// and adds it to every job enqueued, so a job's logs and spans link back to the request.
this.logger.error({ event: 'job_dead_lettered', queue, jobId, requestId, attempts });
this.metrics.counter('jobs_dead_lettered_total').add(1, { queue });
this.metrics.histogram('paid_call_cost').record(cost, { dependency, purpose });
```

Rules:
- **Logs:** structured JSON (the built-in JSON logger in NestJS 11+, or pino) with `requestId`, `traceId`, a stable `event` name and the entity ids. Never secrets or personal data.
- **Traces:** traces cover incoming requests, jobs, database queries and every outbound call. A trace continues from a request into the jobs it enqueued.
- **Metrics:**
  - request rate, errors and latency per route;
  - job counts per queue and state, with the age of the oldest waiting job;
  - outbound call latency and errors per dependency;
  - the cost of each paid external call, with its duration, per dependency and purpose.
- **Alerts** (as code, in the repo) fire on:
  - dead-lettered jobs;
  - a 5xx rate above its threshold;
  - a queue backing up;
  - a dependency's breaker opening;
  - drift between two systems that should agree;
  - spend above budget.
  Every alert names the runbook step that resolves it.
- **Health:** health endpoints check the database and the queue ([micro-use-health-checks](rules/micro-use-health-checks.md)).
- **The local stack runs:** a failed job is visible on the dashboard, and opens its trace from its id.

Reference: [devops-use-logging](rules/devops-use-logging.md), [rel-timeouts-everywhere](rules/rel-timeouts-everywhere.md)

**How to check it:**
- A test runs a request that enqueues a job, and asserts the job's log lines and spans carry the request's id.
- A test dead-letters a job, and asserts the counter moved and the error log has the stable event name.
- A CI step validates the alert rules in the repo, and fails when an alert names no runbook step.
- Review: every new dependency, queue and paid call adds its metric and, where money or data is at risk, its alert.

---

## 7. Performance

**Section Impact: HIGH**

### 7.1 Use Async Lifecycle Hooks Correctly

**Impact: HIGH** — Improper async handling blocks application startup

NestJS lifecycle hooks (`onModuleInit`, `onApplicationBootstrap`, etc.) support async operations. However, misusing them can block application startup or cause race conditions. Understand the lifecycle order and use hooks appropriately.

**Incorrect (fire-and-forget async without await):**

```typescript
// Fire-and-forget async without await
@Injectable()
export class DatabaseService implements OnModuleInit {
  onModuleInit() {
    // This runs but doesn't block - app starts before DB is ready!
    this.connect();
  }

  private async connect() {
    await this.pool.connect();
    console.log('Database connected');
  }
}

// Heavy blocking operations in constructor
@Injectable()
export class ConfigService {
  private config: Config;

  constructor() {
    // BLOCKS entire module instantiation synchronously
    this.config = fs.readFileSync('config.json');
  }
}
```

**Correct (return promises from async hooks):**

```typescript
// Return promise from async hooks
@Injectable()
export class DatabaseService implements OnModuleInit {
  private pool: Pool;

  async onModuleInit(): Promise<void> {
    // NestJS waits for this to complete before continuing
    await this.pool.connect();
    console.log('Database connected');
  }

  async onModuleDestroy(): Promise<void> {
    // Clean up resources on shutdown
    await this.pool.end();
    console.log('Database disconnected');
  }
}

// Use onApplicationBootstrap for cross-module dependencies
@Injectable()
export class CacheWarmerService implements OnApplicationBootstrap {
  constructor(
    private cache: CacheService,
    private products: ProductsService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    // All modules are initialized, safe to warm cache
    const products = await this.products.findPopular();
    await this.cache.warmup(products);
  }
}

// Heavy init in async hooks, not constructor
@Injectable()
export class ConfigService implements OnModuleInit {
  private config: Config;

  constructor() {
    // Keep constructor synchronous and fast
  }

  async onModuleInit(): Promise<void> {
    // Async loading in lifecycle hook
    this.config = await this.loadConfig();
  }

  private async loadConfig(): Promise<Config> {
    const file = await fs.promises.readFile('config.json');
    return JSON.parse(file.toString());
  }

  get<T>(key: string): T {
    return this.config[key];
  }
}

// Enable shutdown hooks in main.ts
async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks(); // Enable SIGTERM/SIGINT handling
  await app.listen(3000);
}
```

Reference: [NestJS Lifecycle Events](https://docs.nestjs.com/fundamentals/lifecycle-events)

---

### 7.2 Use Lazy Loading for Large Modules

**Impact: MEDIUM** — Improves startup time for large applications

NestJS supports lazy-loading modules, which defers initialization until first use. This is valuable for large applications where some features are rarely used, serverless deployments where cold start time matters, or when certain modules have heavy initialization costs.

**Incorrect (loading everything eagerly):**

```typescript
// Load everything eagerly in a large app
@Module({
  imports: [
    UsersModule,
    OrdersModule,
    PaymentsModule,
    ReportsModule, // Heavy, rarely used
    AnalyticsModule, // Heavy, rarely used
    AdminModule, // Only admins use this
    LegacyModule, // Migration module, rarely used
    BulkImportModule, // Used once a month
  ],
})
export class AppModule {}

// All modules initialize at startup, even if never used
// Slow cold starts in serverless
// Memory wasted on unused modules
```

**Correct (lazy load rarely-used modules):**

```typescript
// Use LazyModuleLoader for optional modules
import { LazyModuleLoader } from '@nestjs/core';

@Injectable()
export class ReportsService {
  constructor(private lazyModuleLoader: LazyModuleLoader) {}

  async generateReport(type: string): Promise<Report> {
    // Load module only when needed
    const { ReportsModule } = await import('./reports/reports.module');
    const moduleRef = await this.lazyModuleLoader.load(() => ReportsModule);

    const reportsService = moduleRef.get(ReportsGeneratorService);
    return reportsService.generate(type);
  }
}

// Lazy load admin features with caching
@Injectable()
export class AdminService {
  private adminModule: ModuleRef | null = null;

  constructor(private lazyModuleLoader: LazyModuleLoader) {}

  private async getAdminModule(): Promise<ModuleRef> {
    if (!this.adminModule) {
      const { AdminModule } = await import('./admin/admin.module');
      this.adminModule = await this.lazyModuleLoader.load(() => AdminModule);
    }
    return this.adminModule;
  }

  async runAdminTask(task: string): Promise<void> {
    const moduleRef = await this.getAdminModule();
    const taskRunner = moduleRef.get(AdminTaskRunner);
    await taskRunner.run(task);
  }
}

// Reusable lazy loader service
@Injectable()
export class ModuleLoaderService {
  private loadedModules = new Map<string, ModuleRef>();

  constructor(private lazyModuleLoader: LazyModuleLoader) {}

  async load<T>(
    key: string,
    importFn: () => Promise<{ default: Type<T> } | Type<T>>,
  ): Promise<ModuleRef> {
    if (!this.loadedModules.has(key)) {
      const module = await importFn();
      const moduleType = 'default' in module ? module.default : module;
      const moduleRef = await this.lazyModuleLoader.load(() => moduleType);
      this.loadedModules.set(key, moduleRef);
    }
    return this.loadedModules.get(key)!;
  }
}

// Preload modules in background after startup
@Injectable()
export class ModulePreloader implements OnApplicationBootstrap {
  constructor(private lazyModuleLoader: LazyModuleLoader) {}

  async onApplicationBootstrap(): Promise<void> {
    setTimeout(async () => {
      await this.preloadModule(() => import('./reports/reports.module'));
    }, 5000); // 5 seconds after startup
  }

  private async preloadModule(importFn: () => Promise<any>): Promise<void> {
    try {
      const module = await importFn();
      const moduleType = module.default || Object.values(module)[0];
      await this.lazyModuleLoader.load(() => moduleType);
    } catch (error) {
      console.warn('Failed to preload module', error);
    }
  }
}
```

Reference: [NestJS Lazy Loading Modules](https://docs.nestjs.com/fundamentals/lazy-loading-modules)

---

### 7.3 Optimize Database Queries

**Impact: HIGH** — Database queries are typically the largest source of latency

Select only needed columns, use proper indexes, avoid over-fetching relations, and consider query performance when designing your data access. Most API slowness traces back to inefficient database queries.

**Incorrect (over-fetching data and missing indexes):**

```typescript
// Select everything when you need few fields
@Injectable()
export class UsersService {
  async findAllEmails(): Promise<string[]> {
    const users = await this.repo.find();
    // Fetches ALL columns for ALL users
    return users.map((u) => u.email);
  }

  async getUserSummary(id: string): Promise<UserSummary> {
    const user = await this.repo.findOne({
      where: { id },
      relations: ['posts', 'posts.comments', 'posts.comments.author', 'followers'],
    });
    // Over-fetches massive relation tree
    return { name: user.name, postCount: user.posts.length };
  }
}

// No indexes on frequently queried columns
@Entity()
export class Order {
  @Column()
  userId: string; // No index - full table scan on every lookup

  @Column()
  status: string; // No index - slow status filtering
}
```

**Correct (select only needed data with proper indexes):**

```typescript
// Select only needed columns
@Injectable()
export class UsersService {
  async findAllEmails(): Promise<string[]> {
    const users = await this.repo.find({
      select: ['email'], // Only fetch email column
    });
    return users.map((u) => u.email);
  }

  // Use QueryBuilder for complex selections
  async getUserSummary(id: string): Promise<UserSummary> {
    return this.repo
      .createQueryBuilder('user')
      .select('user.name', 'name')
      .addSelect('COUNT(post.id)', 'postCount')
      .leftJoin('user.posts', 'post')
      .where('user.id = :id', { id })
      .groupBy('user.id')
      .getRawOne();
  }

  // Fetch relations only when needed
  async getFullProfile(id: string): Promise<User> {
    return this.repo.findOne({
      where: { id },
      relations: ['posts'], // Only immediate relation
      select: {
        id: true,
        name: true,
        email: true,
        posts: {
          id: true,
          title: true,
        },
      },
    });
  }
}

// Add indexes on frequently queried columns
@Entity()
@Index(['userId'])
@Index(['status'])
@Index(['createdAt'])
@Index(['userId', 'status']) // Composite index for common query pattern
export class Order {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  userId: string;

  @Column()
  status: string;

  @CreateDateColumn()
  createdAt: Date;
}

// Always paginate large datasets
@Injectable()
export class OrdersService {
  async findAll(page = 1, limit = 20): Promise<PaginatedResult<Order>> {
    const [items, total] = await this.repo.findAndCount({
      skip: (page - 1) * limit,
      take: limit,
      order: { createdAt: 'DESC' },
    });

    return {
      items,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }
}
```

Reference: [TypeORM Query Builder](https://typeorm.io/select-query-builder)

---

### 7.4 Use Caching Strategically

**Impact: HIGH** — Dramatically reduces database load and response times

Implement caching for expensive operations, frequently accessed data, and external API calls. Use NestJS CacheModule with appropriate TTLs and cache invalidation strategies. Don't cache everything - focus on high-impact areas.

**Incorrect (no caching or caching everything):**

```typescript
// No caching for expensive, repeated queries
@Injectable()
export class ProductsService {
  async getPopular(): Promise<Product[]> {
    // Runs complex aggregation query EVERY request
    return this.productsRepo
      .createQueryBuilder('p')
      .leftJoin('p.orders', 'o')
      .select('p.*, COUNT(o.id) as orderCount')
      .groupBy('p.id')
      .orderBy('orderCount', 'DESC')
      .limit(20)
      .getMany();
  }
}

// Cache everything without thought
@Injectable()
export class UsersService {
  @CacheKey('users')
  @CacheTTL(3600)
  @UseInterceptors(CacheInterceptor)
  async findAll(): Promise<User[]> {
    // Caching user list for 1 hour is wrong if data changes frequently
    return this.usersRepo.find();
  }
}
```

**Correct (strategic caching with proper invalidation):**

```typescript
// Setup caching module
@Module({
  imports: [
    CacheModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        stores: [
          new KeyvRedis(config.get('REDIS_URL')),
        ],
        ttl: 60 * 1000, // Default 60s
      }),
    }),
  ],
})
export class AppModule {}

// Manual caching for granular control
@Injectable()
export class ProductsService {
  constructor(
    @Inject(CACHE_MANAGER) private cache: Cache,
    private productsRepo: ProductRepository,
  ) {}

  async getPopular(): Promise<Product[]> {
    const cacheKey = 'products:popular';

    // Try cache first
    const cached = await this.cache.get<Product[]>(cacheKey);
    if (cached) return cached;

    // Cache miss - fetch and cache
    const products = await this.fetchPopularProducts();
    await this.cache.set(cacheKey, products, 5 * 60 * 1000); // 5 min TTL
    return products;
  }

  // Invalidate cache on changes
  async updateProduct(id: string, dto: UpdateProductDto): Promise<Product> {
    const product = await this.productsRepo.save({ id, ...dto });
    await this.cache.del('products:popular'); // Invalidate
    return product;
  }
}

// Decorator-based caching with auto-interceptor
@Controller('categories')
@UseInterceptors(CacheInterceptor)
export class CategoriesController {
  @Get()
  @CacheTTL(30 * 60 * 1000) // 30 minutes - categories rarely change
  findAll(): Promise<Category[]> {
    return this.categoriesService.findAll();
  }

  @Get(':id')
  @CacheTTL(60 * 1000) // 1 minute
  @CacheKey('category')
  findOne(@Param('id') id: string): Promise<Category> {
    return this.categoriesService.findOne(id);
  }
}

// Event-based cache invalidation
@Injectable()
export class CacheInvalidationService {
  constructor(@Inject(CACHE_MANAGER) private cache: Cache) {}

  @OnEvent('product.created')
  @OnEvent('product.updated')
  @OnEvent('product.deleted')
  async invalidateProductCaches(event: ProductEvent) {
    await Promise.all([
      this.cache.del('products:popular'),
      this.cache.del(`product:${event.productId}`),
    ]);
  }
}
```

Reference: [NestJS Caching](https://docs.nestjs.com/data/caching)

---

## 8. Testing

**Section Impact: MEDIUM-HIGH**

### 8.1 Use Supertest for E2E Testing

**Impact: HIGH** — Validates the full request/response cycle

End-to-end tests use Supertest to make real HTTP requests against your NestJS application. They test the full stack including middleware, guards, pipes, and interceptors. E2E tests catch integration issues that unit tests miss.

**Incorrect (no proper E2E setup or teardown):**

```typescript
// Only unit test controllers
describe('UsersController', () => {
  it('should return users', async () => {
    const service = { findAll: jest.fn().mockResolvedValue([]) };
    const controller = new UsersController(service as any);

    const result = await controller.findAll();

    expect(result).toEqual([]);
    // Doesn't test: routes, guards, pipes, serialization
  });
});

// E2E tests without proper setup/teardown
describe('Users API', () => {
  it('should create user', async () => {
    const app = await NestFactory.create(AppModule);
    // No proper initialization
    // No cleanup after test
    // Hits real database
  });
});
```

**Correct (proper E2E setup with Supertest):**

```typescript
// Proper E2E test setup
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';

describe('UsersController (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();

    // Apply same config as production
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );

    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('/users (POST)', () => {
    it('should create a user', () => {
      return request(app.getHttpServer())
        .post('/users')
        .send({ name: 'John', email: 'john@test.com' })
        .expect(201)
        .expect((res) => {
          expect(res.body).toHaveProperty('id');
          expect(res.body.name).toBe('John');
          expect(res.body.email).toBe('john@test.com');
        });
    });

    it('should return 400 for invalid email', () => {
      return request(app.getHttpServer())
        .post('/users')
        .send({ name: 'John', email: 'invalid-email' })
        .expect(400)
        .expect((res) => {
          expect(res.body.message).toContain('email');
        });
    });
  });

  describe('/users/:id (GET)', () => {
    it('should return 404 for non-existent user', () => {
      return request(app.getHttpServer())
        .get('/users/non-existent-id')
        .expect(404);
    });
  });
});

// Testing with authentication
describe('Protected Routes (e2e)', () => {
  let app: INestApplication;
  let authToken: string;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
    await app.init();

    // Get auth token
    const loginResponse = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'test@test.com', password: 'password' });

    authToken = loginResponse.body.accessToken;
  });

  it('should return 401 without token', () => {
    return request(app.getHttpServer())
      .get('/users/me')
      .expect(401);
  });

  it('should return user profile with valid token', () => {
    return request(app.getHttpServer())
      .get('/users/me')
      .set('Authorization', `Bearer ${authToken}`)
      .expect(200)
      .expect((res) => {
        expect(res.body.email).toBe('test@test.com');
      });
  });
});

// Database isolation for E2E tests
describe('Orders API (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          envFilePath: '.env.test', // Test database config
        }),
        AppModule,
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    dataSource = moduleFixture.get(DataSource);
    await app.init();
  });

  beforeEach(async () => {
    // Clean database between tests
    await dataSource.synchronize(true);
  });

  afterAll(async () => {
    await dataSource.destroy();
    await app.close();
  });
});
```

Reference: [NestJS E2E Testing](https://docs.nestjs.com/fundamentals/testing#end-to-end-testing)

---

### 8.2 Mock External Services in Tests

**Impact: HIGH** — Ensures fast, reliable, deterministic tests

Never call real external services (APIs, databases, message queues) in unit tests. Mock them to ensure tests are fast, deterministic, and don't incur costs. Use realistic mock data and test edge cases like timeouts and errors.

**Incorrect (calling real APIs and databases):**

```typescript
// Call real APIs in tests
describe('PaymentService', () => {
  it('should process payment', async () => {
    const service = new PaymentService(new StripeClient(realApiKey));
    // Hits real Stripe API!
    const result = await service.charge('tok_visa', 1000);
    // Slow, costs money, flaky
  });
});

// Use real database
describe('UsersService', () => {
  beforeEach(async () => {
    await connection.query('DELETE FROM users'); // Modifies real DB
  });

  it('should create user', async () => {
    const user = await service.create({ email: 'test@test.com' });
    // Side effects on shared database
  });
});

// Incomplete mocks
const mockHttpService = {
  get: jest.fn().mockResolvedValue({ data: {} }),
  // Missing error scenarios, missing other methods
};
```

**Correct (mock all external dependencies):**

```typescript
// Mock HTTP service properly
describe('WeatherService', () => {
  let service: WeatherService;
  let httpService: jest.Mocked<HttpService>;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        WeatherService,
        {
          provide: HttpService,
          useValue: {
            get: jest.fn(),
            post: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get(WeatherService);
    httpService = module.get(HttpService);
  });

  it('should return weather data', async () => {
    const mockResponse = {
      data: { temperature: 72, humidity: 45 },
      status: 200,
      statusText: 'OK',
      headers: {},
      config: {},
    };

    httpService.get.mockReturnValue(of(mockResponse));

    const result = await service.getWeather('NYC');

    expect(result).toEqual({ temperature: 72, humidity: 45 });
  });

  it('should handle API timeout', async () => {
    httpService.get.mockReturnValue(
      throwError(() => new Error('ETIMEDOUT')),
    );

    await expect(service.getWeather('NYC')).rejects.toThrow('Weather service unavailable');
  });

  it('should handle rate limiting', async () => {
    httpService.get.mockReturnValue(
      throwError(() => ({
        response: { status: 429, data: { message: 'Rate limited' } },
      })),
    );

    await expect(service.getWeather('NYC')).rejects.toThrow(TooManyRequestsException);
  });
});

// Mock repository instead of database
describe('UsersService', () => {
  let service: UsersService;
  let repo: jest.Mocked<Repository<User>>;

  beforeEach(async () => {
    const mockRepo = {
      find: jest.fn(),
      findOne: jest.fn(),
      save: jest.fn(),
      delete: jest.fn(),
      createQueryBuilder: jest.fn(),
    };

    const module = await Test.createTestingModule({
      providers: [
        UsersService,
        { provide: getRepositoryToken(User), useValue: mockRepo },
      ],
    }).compile();

    service = module.get(UsersService);
    repo = module.get(getRepositoryToken(User));
  });

  it('should find user by id', async () => {
    const mockUser = { id: '1', name: 'John', email: 'john@test.com' };
    repo.findOne.mockResolvedValue(mockUser);

    const result = await service.findById('1');

    expect(result).toEqual(mockUser);
    expect(repo.findOne).toHaveBeenCalledWith({ where: { id: '1' } });
  });
});

// Create mock factory for complex SDKs
function createMockStripe(): jest.Mocked<Stripe> {
  return {
    paymentIntents: {
      create: jest.fn(),
      retrieve: jest.fn(),
      confirm: jest.fn(),
      cancel: jest.fn(),
    },
    customers: {
      create: jest.fn(),
      retrieve: jest.fn(),
    },
  } as any;
}

// Mock time for time-dependent tests
describe('TokenService', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2024-01-15'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('should expire token after 1 hour', async () => {
    const token = await service.createToken();

    // Fast-forward time
    jest.advanceTimersByTime(61 * 60 * 1000);

    expect(await service.isValid(token)).toBe(false);
  });
});
```

Reference: [Jest Mocking](https://jestjs.io/docs/mock-functions)

---

### 8.3 Use Testing Module for Unit Tests

**Impact: HIGH** — Enables proper isolated testing with mocked dependencies

Use `@nestjs/testing` module to create isolated test environments with mocked dependencies. This ensures your tests run fast, don't depend on external services, and properly test your business logic in isolation.

**Incorrect (manual instantiation bypassing DI):**

```typescript
// Instantiate services manually without DI
describe('UsersService', () => {
  it('should create user', async () => {
    // Manual instantiation bypasses DI
    const repo = new UserRepository(); // Real repo!
    const service = new UsersService(repo);

    const user = await service.create({ name: 'Test' });
    // This hits the real database!
  });
});

// Test implementation details
describe('UsersController', () => {
  it('should call service', async () => {
    const service = { create: jest.fn() };
    const controller = new UsersController(service as any);

    await controller.create({ name: 'Test' });

    expect(service.create).toHaveBeenCalled(); // Tests implementation, not behavior
  });
});
```

**Correct (use Test.createTestingModule with mocked dependencies):**

```typescript
// Use Test.createTestingModule for proper DI
import { Test, TestingModule } from '@nestjs/testing';

describe('UsersService', () => {
  let service: UsersService;
  let repo: jest.Mocked<UserRepository>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UsersService,
        {
          provide: UserRepository,
          useValue: {
            save: jest.fn(),
            findOne: jest.fn(),
            find: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<UsersService>(UsersService);
    repo = module.get(UserRepository);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('create', () => {
    it('should save and return user', async () => {
      const dto = { name: 'John', email: 'john@test.com' };
      const expectedUser = { id: '1', ...dto };

      repo.save.mockResolvedValue(expectedUser);

      const result = await service.create(dto);

      expect(result).toEqual(expectedUser);
      expect(repo.save).toHaveBeenCalledWith(dto);
    });

    it('should throw on duplicate email', async () => {
      repo.findOne.mockResolvedValue({ id: '1', email: 'test@test.com' });

      await expect(
        service.create({ name: 'Test', email: 'test@test.com' }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('findById', () => {
    it('should return user when found', async () => {
      const user = { id: '1', name: 'John' };
      repo.findOne.mockResolvedValue(user);

      const result = await service.findById('1');

      expect(result).toEqual(user);
    });

    it('should throw NotFoundException when not found', async () => {
      repo.findOne.mockResolvedValue(null);

      await expect(service.findById('999')).rejects.toThrow(NotFoundException);
    });
  });
});

// Testing guards and interceptors
describe('RolesGuard', () => {
  let guard: RolesGuard;
  let reflector: Reflector;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [RolesGuard, Reflector],
    }).compile();

    guard = module.get<RolesGuard>(RolesGuard);
    reflector = module.get<Reflector>(Reflector);
  });

  it('should allow when no roles required', () => {
    const context = createMockExecutionContext({ user: { roles: [] } });
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);

    expect(guard.canActivate(context)).toBe(true);
  });

  it('should allow admin for admin-only route', () => {
    const context = createMockExecutionContext({ user: { roles: ['admin'] } });
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(['admin']);

    expect(guard.canActivate(context)).toBe(true);
  });
});

function createMockExecutionContext(request: Partial<Request>): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
    getHandler: () => jest.fn(),
    getClass: () => jest.fn(),
  } as ExecutionContext;
}
```

Reference: [NestJS Testing](https://docs.nestjs.com/fundamentals/testing)

---

## 9. Database & ORM

**Section Impact: MEDIUM-HIGH**

### 9.1 Avoid N+1 Query Problems

**Impact: HIGH** — N+1 queries are one of the most common performance killers

N+1 queries occur when you fetch a list of entities, then make an additional query for each entity to load related data. Use eager loading with `relations`, query builder joins, or DataLoader to batch queries efficiently.

**Incorrect (lazy loading in loops causes N+1):**

```typescript
// Lazy loading in loops causes N+1
@Injectable()
export class OrdersService {
  async getOrdersWithItems(userId: string): Promise<Order[]> {
    const orders = await this.orderRepo.find({ where: { userId } });
    // 1 query for orders

    for (const order of orders) {
      // N additional queries - one per order!
      order.items = await this.itemRepo.find({ where: { orderId: order.id } });
    }

    return orders;
  }
}

// Accessing lazy relations without loading
@Controller('users')
export class UsersController {
  @Get()
  async findAll(): Promise<User[]> {
    const users = await this.userRepo.find();
    // If User.posts is lazy-loaded, serializing triggers N queries
    return users; // Each user.posts access = 1 query
  }
}
```

**Correct (use relations for eager loading):**

```typescript
// Use relations option for eager loading
@Injectable()
export class OrdersService {
  async getOrdersWithItems(userId: string): Promise<Order[]> {
    // Single query with JOIN
    return this.orderRepo.find({
      where: { userId },
      relations: ['items', 'items.product'],
    });
  }
}

// Use QueryBuilder for complex joins
@Injectable()
export class UsersService {
  async getUsersWithPostCounts(): Promise<UserWithPostCount[]> {
    return this.userRepo
      .createQueryBuilder('user')
      .leftJoin('user.posts', 'post')
      .select('user.id', 'id')
      .addSelect('user.name', 'name')
      .addSelect('COUNT(post.id)', 'postCount')
      .groupBy('user.id')
      .getRawMany();
  }

  async getActiveUsersWithPosts(): Promise<User[]> {
    return this.userRepo
      .createQueryBuilder('user')
      .leftJoinAndSelect('user.posts', 'post')
      .leftJoinAndSelect('post.comments', 'comment')
      .where('user.isActive = :active', { active: true })
      .andWhere('post.status = :status', { status: 'published' })
      .getMany();
  }
}

// Use find options for specific fields
async getOrderSummaries(userId: string): Promise<OrderSummary[]> {
  return this.orderRepo.find({
    where: { userId },
    relations: ['items'],
    select: {
      id: true,
      total: true,
      status: true,
      items: {
        id: true,
        quantity: true,
        price: true,
      },
    },
  });
}

// Use DataLoader for GraphQL to batch and cache queries
import DataLoader from 'dataloader';

@Injectable({ scope: Scope.REQUEST })
export class PostsLoader {
  constructor(private postsService: PostsService) {}

  readonly batchPosts = new DataLoader<string, Post[]>(async (userIds) => {
    // Single query for all users' posts
    const posts = await this.postsService.findByUserIds([...userIds]);

    // Group by userId
    const postsMap = new Map<string, Post[]>();
    for (const post of posts) {
      const userPosts = postsMap.get(post.userId) || [];
      userPosts.push(post);
      postsMap.set(post.userId, userPosts);
    }

    // Return in same order as input
    return userIds.map((id) => postsMap.get(id) || []);
  });
}

// In resolver
@ResolveField()
async posts(@Parent() user: User): Promise<Post[]> {
  // DataLoader batches multiple calls into single query
  return this.postsLoader.batchPosts.load(user.id);
}

// Enable query logging in development to detect N+1
TypeOrmModule.forRoot({
  logging: ['query', 'error'],
  logger: 'advanced-console',
});
```

Reference: [TypeORM Relations](https://typeorm.io/relations)

---

### 9.2 Use Database Migrations

**Impact: HIGH** — Enables safe, repeatable database schema changes

Never use `synchronize: true` in production. Use migrations for all schema changes. Migrations provide version control for your database, enable safe rollbacks, and ensure consistency across all environments.

**Incorrect (using synchronize or manual SQL):**

```typescript
// Use synchronize in production
TypeOrmModule.forRoot({
  type: 'postgres',
  synchronize: true, // DANGEROUS in production!
  // Can drop columns, tables, or data
});

// Manual SQL in production
@Injectable()
export class DatabaseService {
  async addColumn(): Promise<void> {
    await this.dataSource.query('ALTER TABLE users ADD COLUMN age INT');
    // No version control, no rollback, inconsistent across envs
  }
}

// Modify entities without migration
@Entity()
export class User {
  @Column()
  email: string;

  @Column() // Added without migration
  newField: string; // Will crash in production if synchronize is false
}
```

**Correct (use migrations for all schema changes):**

```typescript
// Configure TypeORM for migrations
// data-source.ts
export const dataSource = new DataSource({
  type: 'postgres',
  host: process.env.DB_HOST,
  port: parseInt(process.env.DB_PORT),
  username: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  entities: ['dist/**/*.entity.js'],
  migrations: ['dist/migrations/*.js'],
  synchronize: false, // Always false in production
  migrationsRun: true, // Run migrations on startup
});

// app.module.ts
TypeOrmModule.forRootAsync({
  inject: [ConfigService],
  useFactory: (config: ConfigService) => ({
    type: 'postgres',
    host: config.get('DB_HOST'),
    synchronize: config.get('NODE_ENV') === 'development', // Only in dev
    migrations: ['dist/migrations/*.js'],
    migrationsRun: true,
  }),
});

// migrations/1705312800000-AddUserAge.ts
import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddUserAge1705312800000 implements MigrationInterface {
  name = 'AddUserAge1705312800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Add column with default to handle existing rows
    await queryRunner.query(`
      ALTER TABLE "users" ADD "age" integer DEFAULT 0
    `);

    // Add index for frequently queried columns
    await queryRunner.query(`
      CREATE INDEX "IDX_users_age" ON "users" ("age")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Always implement down for rollback
    await queryRunner.query(`DROP INDEX "IDX_users_age"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "age"`);
  }
}

// Safe column rename (two-step)
export class RenameNameToFullName1705312900000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    // Step 1: Add new column
    await queryRunner.query(`
      ALTER TABLE "users" ADD "full_name" varchar(255)
    `);

    // Step 2: Copy data
    await queryRunner.query(`
      UPDATE "users" SET "full_name" = "name"
    `);

    // Step 3: Add NOT NULL constraint
    await queryRunner.query(`
      ALTER TABLE "users" ALTER COLUMN "full_name" SET NOT NULL
    `);

    // Step 4: Drop old column (after verifying app works)
    await queryRunner.query(`
      ALTER TABLE "users" DROP COLUMN "name"
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" ADD "name" varchar(255)`);
    await queryRunner.query(`UPDATE "users" SET "name" = "full_name"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "full_name"`);
  }
}
```

Reference: [TypeORM Migrations](https://typeorm.io/migrations)

---

### 9.3 Use Transactions for Multi-Step Operations

**Impact: HIGH** — Ensures data consistency in multi-step operations

When multiple database operations must succeed or fail together, wrap them in a transaction. This prevents partial updates that leave your data in an inconsistent state. Use TypeORM's transaction APIs or the DataSource query runner for complex scenarios.

A transaction holds database work only. A call to another system (a payment, an email, an upload, another service) cannot roll back, and it holds row locks and a pool connection for as long as it takes. Record the intent in the transaction and run the call after commit: see [rel-no-network-in-transactions](rules/rel-no-network-in-transactions.md) and [rel-transactional-outbox](rules/rel-transactional-outbox.md). Keep transactions short.

**Incorrect (multiple saves without transaction):**

```typescript
// Multiple saves without transaction
@Injectable()
export class OrdersService {
  async createOrder(userId: string, items: OrderItem[]): Promise<Order> {
    // If any step fails, data is inconsistent
    const order = await this.orderRepo.save({ userId, status: 'pending' });

    for (const item of items) {
      await this.orderItemRepo.save({ orderId: order.id, ...item });
      await this.inventoryRepo.decrement({ productId: item.productId }, 'stock', item.quantity);
    }

    await this.paymentService.charge(order.id);
    // If payment fails, order and inventory are already modified!

    return order;
  }
}
```

**Correct (use DataSource.transaction for automatic rollback):**

```typescript
// Use DataSource.transaction() for automatic rollback
@Injectable()
export class OrdersService {
  constructor(private dataSource: DataSource) {}

  async createOrder(userId: string, items: OrderItem[]): Promise<Order> {
    return this.dataSource.transaction(async (manager) => {
      // All operations use the same transactional manager
      const order = await manager.save(Order, { userId, status: 'pending' });

      for (const item of items) {
        await manager.save(OrderItem, { orderId: order.id, ...item });
        await manager.decrement(
          Inventory,
          { productId: item.productId },
          'stock',
          item.quantity,
        );
      }

      // No call to the payment provider in here: it could not roll back.
      // The request is a row in the same transaction. A worker charges after commit,
      // with an idempotency key, and marks the order paid or failed.
      await manager.save(OutboxMessage, {
        topic: 'order.payment-requested',
        payload: { orderId: order.id },
      });

      return order;
    });
  }
}

// QueryRunner for manual transaction control
@Injectable()
export class TransferService {
  constructor(private dataSource: DataSource) {}

  async transfer(fromId: string, toId: string, amount: number): Promise<void> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // Debit source account
      await queryRunner.manager.decrement(
        Account,
        { id: fromId },
        'balance',
        amount,
      );

      // Verify sufficient funds
      const source = await queryRunner.manager.findOne(Account, {
        where: { id: fromId },
      });
      if (source.balance < 0) {
        throw new BadRequestException('Insufficient funds');
      }

      // Credit destination account
      await queryRunner.manager.increment(
        Account,
        { id: toId },
        'balance',
        amount,
      );

      // Log the transaction
      await queryRunner.manager.save(TransactionLog, {
        fromId,
        toId,
        amount,
        timestamp: new Date(),
      });

      await queryRunner.commitTransaction();
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
  }
}

// Repository method with transaction support
@Injectable()
export class UsersRepository {
  constructor(
    @InjectRepository(User) private repo: Repository<User>,
    private dataSource: DataSource,
  ) {}

  async createWithProfile(
    userData: CreateUserDto,
    profileData: CreateProfileDto,
  ): Promise<User> {
    return this.dataSource.transaction(async (manager) => {
      const user = await manager.save(User, userData);
      await manager.save(Profile, { ...profileData, userId: user.id });
      return user;
    });
  }
}
```

Reference: [TypeORM Transactions](https://typeorm.io/transactions), [rel-no-network-in-transactions](rules/rel-no-network-in-transactions.md), [rel-transactional-outbox](rules/rel-transactional-outbox.md)

---

## 10. API Design

**Section Impact: MEDIUM**

### 10.1 Use DTOs and Serialization for API Responses

**Impact: MEDIUM** — Response DTOs prevent accidental data exposure and ensure consistency

Never return entity objects directly from controllers. Use response DTOs with class-transformer's `@Exclude()` and `@Expose()` decorators to control exactly what data is sent to clients. This prevents accidental exposure of sensitive fields and provides a stable API contract.

**Incorrect (returning entities directly or manual spreading):**

```typescript
// Return entities directly
@Controller('users')
export class UsersController {
  @Get(':id')
  async findOne(@Param('id') id: string): Promise<User> {
    return this.usersService.findById(id);
    // Returns: { id, email, passwordHash, ssn, internalNotes, ... }
    // Exposes sensitive data!
  }
}

// Manual object spreading (error-prone)
@Get(':id')
async findOne(@Param('id') id: string) {
  const user = await this.usersService.findById(id);
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    // Easy to forget to exclude sensitive fields
    // Hard to maintain across endpoints
  };
}
```

**Correct (use class-transformer with @Exclude and response DTOs):**

```typescript
// Enable class-transformer globally
async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.useGlobalInterceptors(new ClassSerializerInterceptor(app.get(Reflector)));
  await app.listen(3000);
}

// Entity with serialization control
@Entity()
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  email: string;

  @Column()
  name: string;

  @Column()
  @Exclude() // Never include in responses
  passwordHash: string;

  @Column({ nullable: true })
  @Exclude()
  ssn: string;

  @Column({ default: false })
  @Exclude({ toPlainOnly: true }) // Exclude from response, allow in requests
  isAdmin: boolean;

  @CreateDateColumn()
  createdAt: Date;

  @Column()
  @Exclude()
  internalNotes: string;
}

// Now returning entity is safe
@Controller('users')
export class UsersController {
  @Get(':id')
  async findOne(@Param('id') id: string): Promise<User> {
    return this.usersService.findById(id);
    // Returns: { id, email, name, createdAt }
    // Sensitive fields excluded automatically
  }
}

// For different response shapes, use explicit DTOs
export class UserResponseDto {
  @Expose()
  id: string;

  @Expose()
  email: string;

  @Expose()
  name: string;

  @Expose()
  @Transform(({ obj }) => obj.posts?.length || 0)
  postCount: number;

  constructor(partial: Partial<User>) {
    Object.assign(this, partial);
  }
}

export class UserDetailResponseDto extends UserResponseDto {
  @Expose()
  createdAt: Date;

  @Expose()
  @Type(() => PostResponseDto)
  posts: PostResponseDto[];
}

// Controller with explicit DTOs
@Controller('users')
export class UsersController {
  @Get()
  @SerializeOptions({ type: UserResponseDto })
  async findAll(): Promise<UserResponseDto[]> {
    const users = await this.usersService.findAll();
    return users.map(u => plainToInstance(UserResponseDto, u));
  }

  @Get(':id')
  async findOne(@Param('id') id: string): Promise<UserDetailResponseDto> {
    const user = await this.usersService.findByIdWithPosts(id);
    return plainToInstance(UserDetailResponseDto, user, {
      excludeExtraneousValues: true,
    });
  }
}

// Groups for conditional serialization
export class UserDto {
  @Expose()
  id: string;

  @Expose()
  name: string;

  @Expose({ groups: ['admin'] })
  email: string;

  @Expose({ groups: ['admin'] })
  createdAt: Date;

  @Expose({ groups: ['admin', 'owner'] })
  settings: UserSettings;
}

@Controller('users')
export class UsersController {
  @Get()
  @SerializeOptions({ groups: ['public'] })
  async findAllPublic(): Promise<UserDto[]> {
    // Returns: { id, name }
  }

  @Get('admin')
  @UseGuards(AdminGuard)
  @SerializeOptions({ groups: ['admin'] })
  async findAllAdmin(): Promise<UserDto[]> {
    // Returns: { id, name, email, createdAt }
  }

  @Get('me')
  @SerializeOptions({ groups: ['owner'] })
  async getProfile(@CurrentUser() user: User): Promise<UserDto> {
    // Returns: { id, name, settings }
  }
}
```

Reference: [NestJS Serialization](https://docs.nestjs.com/application/serialization)

---

### 10.2 Use Interceptors for Cross-Cutting Concerns

**Impact: MEDIUM-HIGH** — Interceptors provide clean separation for cross-cutting logic

Interceptors can transform responses, add logging, handle caching, and measure performance without polluting your business logic. They wrap the route handler execution, giving you access to both the request and response streams.

**Incorrect (logging and transformation in every method):**

```typescript
// Logging in every controller method
@Controller('users')
export class UsersController {
  @Get()
  async findAll(): Promise<User[]> {
    const start = Date.now();
    this.logger.log('findAll called');

    const users = await this.usersService.findAll();

    this.logger.log(`findAll completed in ${Date.now() - start}ms`);
    return users;
  }

  @Get(':id')
  async findOne(@Param('id') id: string): Promise<User> {
    const start = Date.now();
    this.logger.log(`findOne called with id: ${id}`);

    const user = await this.usersService.findOne(id);

    this.logger.log(`findOne completed in ${Date.now() - start}ms`);
    return user;
  }
  // Repeated in every method!
}

// Manual response wrapping
@Get()
async findAll(): Promise<{ data: User[]; meta: Meta }> {
  const users = await this.usersService.findAll();
  return {
    data: users,
    meta: { timestamp: new Date(), count: users.length },
  };
}
```

**Correct (use interceptors for cross-cutting concerns):**

```typescript
// Logging interceptor
@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const request = context.switchToHttp().getRequest();
    const { method, url, body } = request;
    const now = Date.now();

    return next.handle().pipe(
      tap({
        next: (data) => {
          const response = context.switchToHttp().getResponse();
          this.logger.log(
            `${method} ${url} ${response.statusCode} - ${Date.now() - now}ms`,
          );
        },
        error: (error) => {
          this.logger.error(
            `${method} ${url} ${error.status || 500} - ${Date.now() - now}ms`,
            error.stack,
          );
        },
      }),
    );
  }
}

// Response transformation interceptor
@Injectable()
export class TransformInterceptor<T> implements NestInterceptor<T, Response<T>> {
  intercept(context: ExecutionContext, next: CallHandler): Observable<Response<T>> {
    return next.handle().pipe(
      map((data) => ({
        data,
        meta: {
          timestamp: new Date().toISOString(),
          path: context.switchToHttp().getRequest().url,
        },
      })),
    );
  }
}

// Timeout interceptor
@Injectable()
export class TimeoutInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    return next.handle().pipe(
      timeout(5000),
      catchError((err) => {
        if (err instanceof TimeoutError) {
          throw new RequestTimeoutException('Request timed out');
        }
        throw err;
      }),
    );
  }
}

// Apply globally or per-controller
@Module({
  providers: [
    { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
    { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
  ],
})
export class AppModule {}

// Or per-controller
@Controller('users')
@UseInterceptors(LoggingInterceptor)
export class UsersController {
  @Get()
  async findAll(): Promise<User[]> {
    // Clean business logic only
    return this.usersService.findAll();
  }
}

// Custom cache interceptor with TTL
@Injectable()
export class HttpCacheInterceptor implements NestInterceptor {
  constructor(
    private cacheManager: Cache,
    private reflector: Reflector,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<any>> {
    const request = context.switchToHttp().getRequest();

    // Only cache GET requests
    if (request.method !== 'GET') {
      return next.handle();
    }

    const cacheKey = this.generateKey(request);
    const ttl = this.reflector.get<number>('cacheTTL', context.getHandler()) || 300;

    const cached = await this.cacheManager.get(cacheKey);
    if (cached) {
      return of(cached);
    }

    return next.handle().pipe(
      tap((response) => {
        this.cacheManager.set(cacheKey, response, ttl);
      }),
    );
  }

  private generateKey(request: Request): string {
    return `cache:${request.url}:${JSON.stringify(request.query)}`;
  }
}

// Usage with custom TTL
@Get()
@SetMetadata('cacheTTL', 600)
@UseInterceptors(HttpCacheInterceptor)
async findAll(): Promise<User[]> {
  return this.usersService.findAll();
}

// Error mapping interceptor
@Injectable()
export class ErrorMappingInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    return next.handle().pipe(
      catchError((error) => {
        if (error instanceof EntityNotFoundError) {
          throw new NotFoundException(error.message);
        }
        if (error instanceof QueryFailedError) {
          if (error.message.includes('duplicate')) {
            throw new ConflictException('Resource already exists');
          }
        }
        throw error;
      }),
    );
  }
}
```

Reference: [NestJS Interceptors](https://docs.nestjs.com/interceptors)

---

### 10.3 Use Pipes for Input Transformation

**Impact: MEDIUM** — Pipes ensure clean, validated data reaches your handlers

Use built-in pipes like `ParseIntPipe`, `ParseUUIDPipe`, and `DefaultValuePipe` for common transformations. Create custom pipes for business-specific transformations. Pipes separate validation/transformation logic from controllers.

**Incorrect (manual type parsing in handlers):**

```typescript
// Manual type parsing in handlers
@Controller('users')
export class UsersController {
  @Get(':id')
  async findOne(@Param('id') id: string): Promise<User> {
    // Manual validation in every handler
    const uuid = id.trim();
    if (!isUUID(uuid)) {
      throw new BadRequestException('Invalid UUID');
    }
    return this.usersService.findOne(uuid);
  }

  @Get()
  async findAll(
    @Query('page') page: string,
    @Query('limit') limit: string,
  ): Promise<User[]> {
    // Manual parsing and defaults
    const pageNum = parseInt(page) || 1;
    const limitNum = parseInt(limit) || 10;
    return this.usersService.findAll(pageNum, limitNum);
  }
}

// Type coercion without validation
@Get()
async search(@Query('price') price: string): Promise<Product[]> {
  const priceNum = +price; // NaN if invalid, no error
  return this.productsService.findByPrice(priceNum);
}
```

**Correct (use built-in and custom pipes):**

```typescript
// Use built-in pipes for common transformations
@Controller('users')
export class UsersController {
  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string): Promise<User> {
    // id is guaranteed to be a valid UUID
    return this.usersService.findOne(id);
  }

  @Get()
  async findAll(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
  ): Promise<User[]> {
    // Automatic defaults and type conversion
    return this.usersService.findAll(page, limit);
  }

  @Get('by-status/:status')
  async findByStatus(
    @Param('status', new ParseEnumPipe(UserStatus)) status: UserStatus,
  ): Promise<User[]> {
    return this.usersService.findByStatus(status);
  }
}

// Custom pipe for business logic
@Injectable()
export class ParseDatePipe implements PipeTransform<string, Date> {
  transform(value: string): Date {
    const date = new Date(value);
    if (isNaN(date.getTime())) {
      throw new BadRequestException('Invalid date format');
    }
    return date;
  }
}

@Get('reports')
async getReports(
  @Query('from', ParseDatePipe) from: Date,
  @Query('to', ParseDatePipe) to: Date,
): Promise<Report[]> {
  return this.reportsService.findBetween(from, to);
}

// Custom transformation pipes
@Injectable()
export class NormalizeEmailPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!value) return value;
    return value.trim().toLowerCase();
  }
}

// Parse comma-separated values
@Injectable()
export class ParseArrayPipe implements PipeTransform<string, string[]> {
  transform(value: string): string[] {
    if (!value) return [];
    return value.split(',').map((v) => v.trim()).filter(Boolean);
  }
}

@Get('products')
async findProducts(
  @Query('ids', ParseArrayPipe) ids: string[],
  @Query('email', NormalizeEmailPipe) email: string,
): Promise<Product[]> {
  // ids is already an array, email is normalized
  return this.productsService.findByIds(ids);
}

// Sanitize HTML input
@Injectable()
export class SanitizeHtmlPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!value) return value;
    return sanitizeHtml(value, { allowedTags: [] });
  }
}

// Global validation pipe with transformation
app.useGlobalPipes(
  new ValidationPipe({
    whitelist: true, // Strip non-DTO properties
    transform: true, // Auto-transform to DTO types
    transformOptions: {
      enableImplicitConversion: true, // Convert query strings to numbers
    },
    forbidNonWhitelisted: true, // Throw on extra properties
  }),
);

// DTO with transformation decorators
export class FindProductsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 10;

  @IsOptional()
  @Transform(({ value }) => value?.toLowerCase())
  @IsString()
  search?: string;

  @IsOptional()
  @Transform(({ value }) => value?.split(','))
  @IsArray()
  @IsString({ each: true })
  categories?: string[];
}

@Get()
async findAll(@Query() dto: FindProductsDto): Promise<Product[]> {
  // dto is already transformed and validated
  return this.productsService.findAll(dto);
}

// Pipe error customization
@Injectable()
export class CustomParseIntPipe extends ParseIntPipe {
  constructor() {
    super({
      exceptionFactory: (error) =>
        new BadRequestException(`${error} must be a valid integer`),
    });
  }
}

// Or use options on built-in pipes
@Get(':id')
async findOne(
  @Param(
    'id',
    new ParseIntPipe({
      errorHttpStatusCode: HttpStatus.NOT_ACCEPTABLE,
      exceptionFactory: () => new NotAcceptableException('ID must be numeric'),
    }),
  )
  id: number,
): Promise<Item> {
  return this.itemsService.findOne(id);
}
```

Reference: [NestJS Pipes](https://docs.nestjs.com/pipes)

---

### 10.4 Use API Versioning for Breaking Changes

**Impact: MEDIUM** — Versioning allows you to evolve APIs without breaking existing clients

Use NestJS built-in versioning when making breaking changes to your API. Choose a versioning strategy (URI, header, or media type) and apply it consistently. This allows old clients to continue working while new clients use updated endpoints.

**Incorrect (breaking changes without versioning):**

```typescript
// Breaking changes without versioning
@Controller('users')
export class UsersController {
  @Get(':id')
  async findOne(@Param('id') id: string): Promise<User> {
    // Original response: { id, name, email }
    // Later changed to: { id, firstName, lastName, emailAddress }
    // Old clients break!
    return this.usersService.findOne(id);
  }
}

// Manual versioning in routes
@Controller('v1/users')
export class UsersV1Controller {}

@Controller('v2/users')
export class UsersV2Controller {}
// Inconsistent, error-prone, hard to maintain
```

**Correct (use NestJS built-in versioning):**

```typescript
// Enable versioning in main.ts
async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // URI versioning: /v1/users, /v2/users
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: '1',
  });

  // Or header versioning: X-API-Version: 1
  app.enableVersioning({
    type: VersioningType.HEADER,
    header: 'X-API-Version',
    defaultVersion: '1',
  });

  // Or media type: Accept: application/json;v=1
  app.enableVersioning({
    type: VersioningType.MEDIA_TYPE,
    key: 'v=',
    defaultVersion: '1',
  });

  await app.listen(3000);
}

// Version-specific controllers
@Controller('users')
@Version('1')
export class UsersV1Controller {
  @Get(':id')
  async findOne(@Param('id') id: string): Promise<UserV1Response> {
    const user = await this.usersService.findOne(id);
    // V1 response format
    return {
      id: user.id,
      name: user.name,
      email: user.email,
    };
  }
}

@Controller('users')
@Version('2')
export class UsersV2Controller {
  @Get(':id')
  async findOne(@Param('id') id: string): Promise<UserV2Response> {
    const user = await this.usersService.findOne(id);
    // V2 response format with breaking changes
    return {
      id: user.id,
      firstName: user.firstName,
      lastName: user.lastName,
      emailAddress: user.email,
      createdAt: user.createdAt,
    };
  }
}

// Per-route versioning - different versions for different routes
@Controller('users')
export class UsersController {
  @Get()
  @Version('1')
  findAllV1(): Promise<UserV1Response[]> {
    return this.usersService.findAllV1();
  }

  @Get()
  @Version('2')
  findAllV2(): Promise<UserV2Response[]> {
    return this.usersService.findAllV2();
  }

  @Get(':id')
  @Version(['1', '2']) // Same handler for multiple versions
  findOne(@Param('id') id: string): Promise<User> {
    return this.usersService.findOne(id);
  }

  @Post()
  @Version(VERSION_NEUTRAL) // Available in all versions
  create(@Body() dto: CreateUserDto): Promise<User> {
    return this.usersService.create(dto);
  }
}

// Shared service with version-specific logic
@Injectable()
export class UsersService {
  async findOne(id: string, version: string): Promise<any> {
    const user = await this.repo.findOne({ where: { id } });

    if (version === '1') {
      return this.toV1Response(user);
    }
    return this.toV2Response(user);
  }

  private toV1Response(user: User): UserV1Response {
    return {
      id: user.id,
      name: `${user.firstName} ${user.lastName}`,
      email: user.email,
    };
  }

  private toV2Response(user: User): UserV2Response {
    return {
      id: user.id,
      firstName: user.firstName,
      lastName: user.lastName,
      emailAddress: user.email,
      createdAt: user.createdAt,
    };
  }
}

// Controller extracts version
@Controller('users')
export class UsersController {
  @Get(':id')
  async findOne(
    @Param('id') id: string,
    @Headers('X-API-Version') version: string = '1',
  ): Promise<any> {
    return this.usersService.findOne(id, version);
  }
}

// Deprecation strategy - mark old versions as deprecated
@Controller('users')
@Version('1')
@UseInterceptors(DeprecationInterceptor)
export class UsersV1Controller {
  // All V1 routes will include deprecation warning
}

@Injectable()
export class DeprecationInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const response = context.switchToHttp().getResponse();
    response.setHeader('Deprecation', 'true');
    response.setHeader('Sunset', 'Sat, 1 Jan 2025 00:00:00 GMT');
    response.setHeader('Link', '</v2/users>; rel="successor-version"');

    return next.handle();
  }
}
```

Reference: [NestJS Versioning](https://docs.nestjs.com/http/versioning)

---

## 11. Microservices

**Section Impact: MEDIUM**

### 11.1 Implement Health Checks for Microservices

**Impact: MEDIUM-HIGH** — Health checks enable orchestrators to manage service lifecycle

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
- **Keep probes out of the request metrics**, and remember that a passing check does not show that anything is being served. Alert on silence and on error rates as well ([obs-traces-metrics-alerts](rules/obs-traces-metrics-alerts.md)).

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

Reference: [NestJS Health checks](https://docs.nestjs.com/reliability/terminus), [devops-graceful-shutdown](rules/devops-graceful-shutdown.md)

**How to check it:**
- An e2e test stops the fake database: `/health/live` answers 200 and `/health/ready` answers 503.
- A test with a dependency that never answers asserts `/health/ready` answers within the check's timeout.
- A test sends SIGTERM and asserts `/health/ready` answers 503 while in-flight requests finish.

---

### 11.2 Use Message and Event Patterns Correctly

**Impact: MEDIUM** — Proper patterns ensure reliable microservice communication

NestJS microservices support two communication patterns: request-response (MessagePattern) and event-based (EventPattern). Use MessagePattern when you need a response, and EventPattern for notifications. Understanding the difference prevents communication bugs.

`client.emit()` publishes from memory. A crash or a broker outage between the save and the emit loses the event. So a bare `emit()` after a save is only for effects you can afford to lose (a cache hint, a live counter). An event that must arrive goes through the outbox ([rel-transactional-outbox](rules/rel-transactional-outbox.md)), and every consumer expects to see it twice ([rel-idempotent-consumers](rules/rel-idempotent-consumers.md)).

**Incorrect (using wrong pattern for use case):**

```typescript
// Use @MessagePattern for fire-and-forget
@Controller()
export class NotificationsController {
  @MessagePattern('user.created')
  async handleUserCreated(data: UserCreatedEvent) {
    // This WAITS for response, blocking the sender
    await this.emailService.sendWelcome(data.email);
    // If email fails, sender gets an error (coupling!)
  }
}

// Use @EventPattern expecting a response
@Controller()
export class OrdersController {
  @EventPattern('inventory.check')
  async checkInventory(data: CheckInventoryDto) {
    const available = await this.inventory.check(data);
    return available; // This return value is IGNORED with @EventPattern!
  }
}

// Tight coupling in client
@Injectable()
export class UsersService {
  async createUser(dto: CreateUserDto): Promise<User> {
    const user = await this.repo.save(dto);

    // Blocks until notification service responds
    await this.client.send('user.created', user).toPromise();
    // If notification service is down, user creation fails!

    return user;
  }
}
```

**Correct (use MessagePattern for request-response, EventPattern for fire-and-forget):**

```typescript
// MessagePattern: Request-Response (when you NEED a response)
@Controller()
export class InventoryController {
  @MessagePattern({ cmd: 'check_inventory' })
  async checkInventory(data: CheckInventoryDto): Promise<InventoryResult> {
    const result = await this.inventoryService.check(data.productId, data.quantity);
    return result; // Response sent back to caller
  }
}

// Client expects response
@Injectable()
export class OrdersService {
  async createOrder(dto: CreateOrderDto): Promise<Order> {
    // Check inventory - we NEED this response to proceed
    // Every send() has a timeout: without one it waits forever for a service that is down
    const inventory = await firstValueFrom(
      this.inventoryClient
        .send<InventoryResult>(
          { cmd: 'check_inventory' },
          { productId: dto.productId, quantity: dto.quantity },
        )
        .pipe(timeout(5000)),
    );

    if (!inventory.available) {
      throw new BadRequestException('Insufficient inventory');
    }

    return this.repo.save(dto);
  }
}

// EventPattern: no reply (for notifications, side effects)
@Controller()
export class NotificationsController {
  @EventPattern('user.created')
  async handleUserCreated(data: UserCreatedEvent): Promise<void> {
    // No return value needed - just process the event
    // The same event can arrive twice: skip an eventId this consumer already handled
    await this.welcomeEmails.sendOnce(data.eventId, data.email);
  }
}

// An effect you can afford to lose: emit from memory, after the save
@Injectable()
export class UsersService {
  async updateProfile(id: string, dto: UpdateProfileDto): Promise<User> {
    const user = await this.repo.save({ id, ...dto });

    // Doesn't block, doesn't wait. If the process stops here, the hint is lost. That is acceptable.
    this.eventClient.emit('user.profile.updated', { userId: user.id });

    return user;
  }
}

// An event that must arrive: record it in the transaction, publish it after commit
@Injectable()
export class OrdersService {
  async createOrder(dto: CreateOrderDto): Promise<Order> {
    return this.db.transaction(async (tx) => {
      const order = await this.orders.insert(tx, { ...dto, status: 'pending' });

      // The outbox row commits with the order. A relay publishes it with client.emit(), with retries.
      // The inventory service reserves the stock and answers with its own event;
      // a handler here then marks the order confirmed or cancelled.
      await this.outbox.add(tx, {
        topic: 'order.created',
        payload: { orderId: order.id, userId: dto.userId, items: dto.items },
      });

      return order;
    });
  }
}
// Never: save, call another service, and delete the row when the call fails.
// A crash between the steps leaves an order with no reservation, or a reservation with no order.

// Error handling patterns
// MessagePattern errors propagate to caller
@MessagePattern({ cmd: 'get_user' })
async getUser(userId: string): Promise<User> {
  const user = await this.repo.findOne({ where: { id: userId } });
  if (!user) {
    throw new RpcException('User not found'); // Received by caller
  }
  return user;
}

// EventPattern errors have no caller to go to
@EventPattern('order.created')
async handleOrderCreated(data: OrderCreatedEvent): Promise<void> {
  try {
    await this.processOrder(data);
  } catch (error) {
    this.logger.error('Failed to process order event', error);
    // An error that can succeed later: rethrow, and do not acknowledge, so the transport redelivers.
    // An error that never can: record it as a dead letter, with an alert, and acknowledge.
    if (!isPermanent(error)) throw error;
    await this.deadLetters.add(data, error);
  }
}
```

Reference: [NestJS Microservices](https://docs.nestjs.com/microservices/basics), [rel-transactional-outbox](rules/rel-transactional-outbox.md), [rel-idempotent-consumers](rules/rel-idempotent-consumers.md), [rel-timeouts-everywhere](rules/rel-timeouts-everywhere.md)

---

### 11.3 Use Message Queues for Background Jobs

**Impact: MEDIUM-HIGH** — Queues enable reliable background processing

Use `@nestjs/bullmq` for background job processing. Queues decouple long-running tasks from HTTP requests, enable retry logic, and distribute workload across workers. Use them for emails, file processing, notifications, and any task that shouldn't block user requests.

**Incorrect (long-running tasks in HTTP handlers):**

```typescript
// Long-running tasks in HTTP handlers
@Controller('reports')
export class ReportsController {
  @Post()
  async generate(@Body() dto: GenerateReportDto): Promise<Report> {
    // This blocks the request for potentially minutes
    const data = await this.fetchLargeDataset(dto);
    const report = await this.processData(data); // Slow!
    await this.sendEmail(dto.email, report); // Can fail!
    return report; // Client times out
  }
}

// Send inside the request, with no retry
@Injectable()
export class EmailService {
  async sendWelcome(email: string): Promise<void> {
    // If this fails, email is never sent; a crash before it loses the email
    await this.mailer.send({ to: email, template: 'welcome' });
    // No retry, no tracking, no visibility
  }
}

// Use setInterval for scheduled tasks
setInterval(async () => {
  await cleanupOldRecords();
}, 60000); // No error handling, memory leaks
```

**Correct (use BullMQ for background processing):**

```typescript
// Configure BullMQ
import { BullModule } from '@nestjs/bullmq';

@Module({
  imports: [
    BullModule.forRoot({
      connection: {
        host: 'localhost',
        port: 6379,
      },
      defaultJobOptions: {
        removeOnComplete: 1000,
        removeOnFail: 5000,
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
      },
    }),
    BullModule.registerQueue(
      { name: 'email' },
      { name: 'reports' },
      { name: 'notifications' },
    ),
  ],
})
export class QueueModule {}

// Producer: Add jobs to queue
@Injectable()
export class ReportsService {
  constructor(
    @InjectQueue('reports') private reportsQueue: Queue,
  ) {}

  async requestReport(dto: GenerateReportDto): Promise<{ jobId: string }> {
    // Return immediately, process in background
    const job = await this.reportsQueue.add('generate', dto, {
      priority: dto.urgent ? 1 : 10,
      delay: dto.scheduledFor ? Date.parse(dto.scheduledFor) - Date.now() : 0,
    });

    return { jobId: job.id };
  }

  async getJobStatus(jobId: string): Promise<JobStatus> {
    const job = await this.reportsQueue.getJob(jobId);
    return {
      status: await job.getState(),
      progress: job.progress,
      result: job.returnvalue,
    };
  }
}

// Consumer: a BullMQ consumer extends WorkerHost and implements process().
// BullMQ has no @Process('name'): switch on job.name instead.
@Processor('reports')
export class ReportsProcessor extends WorkerHost {
  private readonly logger = new Logger(ReportsProcessor.name);

  async process(job: Job<GenerateReportDto, Report, string>): Promise<Report> {
    switch (job.name) {
      case 'generate': {
        const data = await this.fetchData(job.data);
        await job.updateProgress(50);

        const report = await this.processData(data);
        await job.updateProgress(90);

        await this.saveReport(report); // safe to repeat: the job can run twice
        await job.updateProgress(100);
        return report;
      }
      default:
        throw new Error(`Unknown job ${job.name}`);
    }
  }

  // Worker events use @OnWorkerEvent(event), inside the consumer class
  @OnWorkerEvent('active')
  onActive(job: Job) {
    this.logger.log(`Processing job ${job.id} of type ${job.name}`);
  }
}

// Email: sent after the data commits, once, with one layer of retries.
// 1. The request records the email in the same transaction as the data (an outbox row).
//    queue.add() runs on the queue's own connection, so calling it next to the save is a dual write.
// 2. After commit, the relay adds the job. The outbox message id is the job id:
//    a job with an id that already exists is not added, so a republished message is ignored.
await this.emailQueue.add(
  'send',
  { to: user.email, template: 'welcome', data: { name: user.name } },
  { jobId: message.id, attempts: 5, backoff: { type: 'exponential', delay: 5000 } },
);

@Processor('email')
export class EmailProcessor extends WorkerHost {
  async process(job: Job<SendEmailDto>): Promise<void> {
    const { to, template, data } = job.data;

    try {
      await this.mailer.send({
        to,
        template,
        context: data,
        idempotencyKey: job.id, // the same key on every attempt, so the provider can drop a duplicate
        retry: false,           // the queue retries; the mailer does not retry underneath
      });
    } catch (error) {
      // Transient (a timeout, a 429, a 4xx SMTP reply such as greylisting): rethrow, the queue retries.
      // Permanent (a refused address): retrying cannot succeed. Record it as failed for good,
      // with an alert, and do not use up the remaining attempts.
      if (this.isPermanent(error)) {
        await this.failedEmails.record(job.id, to, error);
        return;
      }
      throw error;
    }
  }
}

// Scheduled jobs: one run across all instances.
// BullMQ no longer takes a `repeat` option in Queue.add(). Create a job scheduler with
// Queue#upsertJobScheduler() (see Job Schedulers in the BullMQ documentation).
// A plain @Cron() runs on every instance: see rel-one-instance-jobs.
@Processor('maintenance')
export class MaintenanceProcessor extends WorkerHost {
  async process(job: Job): Promise<void> {
    switch (job.name) {
      case 'cleanup':
        await this.cleanupOldReports();
        await this.cleanupExpiredSessions();
        return;
      case 'digest': {
        const users = await this.getUsersForDigest();
        for (const user of users) {
          // One job per user and period: a re-run of this job adds nothing twice
          await this.emailQueue.add(
            'send',
            { to: user.email, template: 'digest' },
            { jobId: `digest:${user.id}:${job.data.period}` },
          );
        }
        return;
      }
    }
  }
}

// Queue monitoring with Bull Board
import { BullBoardModule } from '@bull-board/nestjs';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';

@Module({
  imports: [
    BullBoardModule.forRoot({
      route: '/admin/queues',
      adapter: ExpressAdapter,
    }),
    BullBoardModule.forFeature({
      name: 'email',
      adapter: BullMQAdapter,
    }),
    BullBoardModule.forFeature({
      name: 'reports',
      adapter: BullMQAdapter,
    }),
  ],
})
export class AdminModule {}
```

Rules for jobs:
- **A job runs at least once.** A worker that dies after the work and before the acknowledgement runs it again. Make the handler safe to repeat ([rel-idempotent-consumers](rules/rel-idempotent-consumers.md)).
- **Enqueue after commit, through the outbox**, when the job belongs to a data change ([rel-transactional-outbox](rules/rel-transactional-outbox.md)). A queue on Redis, or on its own database pool, cannot join your transaction.
- **Email:** send after commit; pass an idempotency key that is the same on every attempt; retry at one layer ([rel-retry-one-layer](rules/rel-retry-one-layer.md)); treat a permanent error as final and a transient one as retryable. Configure SPF, DKIM and DMARC for the sending domain, and never send through a file or log transport in production.
- **Know it ran:** a queue fails quietly. Measure how long jobs wait apart from how long they run, record attempts and failure reasons, and alert when a named job goes silent ([obs-traces-metrics-alerts](rules/obs-traces-metrics-alerts.md)).
- **Heavy or blocking handlers** can run in a separate process, so they do not stall the worker.

Reference: [NestJS Queues](https://docs.nestjs.com/application/queues), [NestJS Mail](https://docs.nestjs.com/application/mail), [rel-durable-background-work](rules/rel-durable-background-work.md)

---

## 12. DevOps & Deployment

**Section Impact: LOW-MEDIUM**

### 12.1 Implement Graceful Shutdown

**Impact: MEDIUM-HIGH** — Proper shutdown handling ensures zero-downtime deployments

Handle SIGTERM and SIGINT signals to gracefully shutdown your NestJS application. Stop accepting new requests, wait for in-flight requests to complete, close database connections, and clean up resources. This prevents data loss and connection errors during deployments.

**Incorrect (ignoring shutdown signals):**

```typescript
// Ignore shutdown signals
async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  await app.listen(3000);
  // App crashes immediately on SIGTERM
  // In-flight requests fail
  // Database connections are abruptly closed
}

// Long-running tasks without cancellation
@Injectable()
export class ProcessingService {
  async processLargeFile(file: File): Promise<void> {
    // No way to interrupt this during shutdown
    for (let i = 0; i < file.chunks.length; i++) {
      await this.processChunk(file.chunks[i]);
      // May run for minutes, blocking shutdown
    }
  }
}
```

**Correct (enable shutdown hooks and handle cleanup):**

```typescript
// Enable shutdown hooks in main.ts
async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Enable shutdown hooks
  app.enableShutdownHooks();

  // With the hooks on, Nest handles SIGTERM and SIGINT itself: app.close() runs,
  // the HTTP server stops accepting connections, and the lifecycle hooks below run in order.
  // Do not add your own process.on('SIGTERM') with server.close() and process.exit():
  // it races the hooks and cuts them short.
  await app.listen(3000);
}
// The orchestrator's grace period is the hard limit for a forced stop. Fit inside it (see Rules).

// Lifecycle hooks for cleanup
@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  private readonly connections: Connection[] = [];

  async onApplicationShutdown(signal?: string): Promise<void> {
    console.log(`Database service shutting down on ${signal}`);

    // Close all connections gracefully
    await Promise.all(
      this.connections.map((conn) => conn.close()),
    );

    console.log('All database connections closed');
  }
}

// Queue processor with graceful shutdown
@Injectable()
export class QueueService implements OnApplicationShutdown, OnModuleDestroy {
  private isShuttingDown = false;

  onModuleDestroy(): void {
    this.isShuttingDown = true;
  }

  async onApplicationShutdown(): Promise<void> {
    // Wait for current jobs to complete
    await this.queue.close();
  }

  async processJob(job: Job): Promise<void> {
    if (this.isShuttingDown) {
      throw new Error('Service is shutting down');
    }
    await this.doWork(job);
  }
}

// WebSocket gateway cleanup
@WebSocketGateway()
export class EventsGateway implements OnApplicationShutdown {
  @WebSocketServer()
  server: Server;

  async onApplicationShutdown(): Promise<void> {
    // Notify all connected clients
    this.server.emit('shutdown', { message: 'Server is shutting down' });

    // Close all connections
    this.server.disconnectSockets();
  }
}

// Health check integration: let Terminus do it.
// On SIGTERM the health check reports 'shutting_down' with a 503, and the shutdown is delayed,
// so the orchestrator stops sending traffic before the server closes.
// Set the delay slightly longer than the readiness probe interval.
@Module({
  imports: [
    TerminusModule.forRoot({
      gracefulShutdownTimeoutMs: 6000,
    }),
  ],
})
export class HealthModule {}

// Background work drains too
@Injectable()
export class RelayService implements OnModuleDestroy {
  async onModuleDestroy(): Promise<void> {
    // Stop claiming new messages and jobs.
    // Wait for the ones in flight, each for at most its own timeout.
    // Release the leases on what was claimed but not started, and hand job leases back,
    // so another instance takes them at once instead of waiting for them to expire.
    await this.relay.drain();
  }
}
// Order matters: drain in onModuleDestroy(), close pools and clients in onApplicationShutdown().

// Request tracking for in-flight requests
@Injectable()
export class RequestTracker implements NestMiddleware, OnApplicationShutdown {
  private activeRequests = 0;
  private isShuttingDown = false;
  private shutdownPromise: Promise<void> | null = null;
  private resolveShutdown: (() => void) | null = null;

  use(req: Request, res: Response, next: NextFunction): void {
    if (this.isShuttingDown) {
      res.status(503).send('Service Unavailable');
      return;
    }

    this.activeRequests++;

    res.on('finish', () => {
      this.activeRequests--;
      if (this.isShuttingDown && this.activeRequests === 0 && this.resolveShutdown) {
        this.resolveShutdown();
      }
    });

    next();
  }

  async onApplicationShutdown(): Promise<void> {
    this.isShuttingDown = true;

    if (this.activeRequests > 0) {
      console.log(`Waiting for ${this.activeRequests} requests to complete`);
      this.shutdownPromise = new Promise((resolve) => {
        this.resolveShutdown = resolve;
      });

      // Wait with timeout
      await Promise.race([
        this.shutdownPromise,
        new Promise((resolve) => setTimeout(resolve, 30000)),
      ]);
    }

    console.log('All requests completed');
  }
}
```

Rules:
- **Call `app.enableShutdownHooks()`.** Without it nothing below runs, and a deploy leaves messages leased, jobs half done and locks to expire on their own.
- **Fit the platform's grace period.** The whole shutdown (the readiness delay, in-flight requests, the drain) finishes before the orchestrator kills the process (30 seconds by default on Kubernetes). Set each timeout below it.
- **Drain, then close.** Relays, queue workers, schedulers and lock holders stop taking work and hand back what they hold, before the database pool and the clients close.
- **Pass an abort signal to long work**, so a shutdown can stop it at a safe point.

Reference: [NestJS Lifecycle Events](https://docs.nestjs.com/fundamentals/lifecycle-events), [Health checks: graceful shutdown timeout](https://docs.nestjs.com/reliability/terminus#graceful-shutdown-timeout), [micro-use-health-checks](rules/micro-use-health-checks.md)

**How to check it:**
- A test sends SIGTERM during a slow request, and asserts the request completes and the process exits 0 within the grace period.
- A test sends SIGTERM to a worker holding a lease, and asserts a second instance takes the work over at once.

---

### 12.2 Use ConfigModule for Environment Configuration

**Impact: LOW-MEDIUM** — Proper configuration prevents deployment failures

Use `@nestjs/config` for environment-based configuration. Validate configuration at startup to fail fast on misconfigurations. Use namespaced configuration for organization and type safety.

**Incorrect (accessing process.env directly):**

```typescript
// Access process.env directly
@Injectable()
export class DatabaseService {
  constructor() {
    // No validation, can fail at runtime
    this.connection = new Pool({
      host: process.env.DB_HOST,
      port: parseInt(process.env.DB_PORT), // NaN if missing
      password: process.env.DB_PASSWORD, // undefined if missing
    });
  }
}

// Scattered env access
@Injectable()
export class EmailService {
  sendEmail() {
    // Different services access env differently
    const apiKey = process.env.SENDGRID_API_KEY || 'default';
    // Typos go unnoticed: process.env.SENDGRID_API_KY
  }
}
```

**Correct (use @nestjs/config with validation):**

```typescript
// Setup validated configuration
import { ConfigModule, ConfigService, registerAs } from '@nestjs/config';
import * as Joi from 'joi';

// config/database.config.ts
export const databaseConfig = registerAs('database', () => ({
  host: process.env.DB_HOST,
  port: parseInt(process.env.DB_PORT, 10),
  username: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
}));

// config/app.config.ts
export const appConfig = registerAs('app', () => ({
  port: parseInt(process.env.PORT, 10) || 3000,
  environment: process.env.NODE_ENV || 'development',
  apiPrefix: process.env.API_PREFIX || 'api',
}));

// config/validation.schema.ts
export const validationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  PORT: Joi.number().default(3000),
  DB_HOST: Joi.string().required(),
  DB_PORT: Joi.number().default(5432),
  DB_USERNAME: Joi.string().required(),
  DB_PASSWORD: Joi.string().required(),
  DB_NAME: Joi.string().required(),
  JWT_SECRET: Joi.string().min(32).required(),
  REDIS_URL: Joi.string().uri().required(),
});

// app.module.ts
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true, // Available everywhere without importing
      load: [databaseConfig, appConfig],
      validationSchema,
      validationOptions: {
        abortEarly: true, // Stop on first error
        allowUnknown: true, // Allow other env vars
      },
    }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        host: config.get('database.host'),
        port: config.get('database.port'),
        username: config.get('database.username'),
        password: config.get('database.password'),
        database: config.get('database.database'),
        autoLoadEntities: true,
      }),
    }),
  ],
})
export class AppModule {}

// Type-safe configuration access
export interface AppConfig {
  port: number;
  environment: 'development' | 'production' | 'test';
  apiPrefix: string;
}

export interface DatabaseConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  database: string;
}

// Type-safe access
@Injectable()
export class AppService {
  constructor(private config: ConfigService) {}

  getPort(): number {
    // Type-safe with generic
    return this.config.get<number>('app.port');
  }

  getDatabaseConfig(): DatabaseConfig {
    return this.config.get<DatabaseConfig>('database');
  }
}

// Inject namespaced config directly
@Injectable()
export class DatabaseService {
  constructor(
    @Inject(databaseConfig.KEY)
    private dbConfig: ConfigType<typeof databaseConfig>,
  ) {
    // Full type inference!
    const host = this.dbConfig.host; // string
    const port = this.dbConfig.port; // number
  }
}

// Environment files support
ConfigModule.forRoot({
  envFilePath: [
    `.env.${process.env.NODE_ENV}.local`,
    `.env.${process.env.NODE_ENV}`,
    '.env.local',
    '.env',
  ],
});

// .env.development
// DB_HOST=localhost
// DB_PORT=5432

// .env.production
// DB_HOST=prod-db.example.com
// DB_PORT=5432
```

Reference: [NestJS Configuration](https://docs.nestjs.com/application/configuration)

---

### 12.3 Use Structured Logging

**Impact: MEDIUM-HIGH** — Structured logging enables effective debugging and monitoring

Use NestJS Logger with structured JSON output in production. Include contextual information (request ID, user ID, operation) to trace requests across services. Avoid console.log and implement proper log levels.

**Incorrect (using console.log in production):**

```typescript
// Use console.log in production
@Injectable()
export class UsersService {
  async createUser(dto: CreateUserDto): Promise<User> {
    console.log('Creating user:', dto);
    // Not structured, no levels, lost in production logs

    try {
      const user = await this.repo.save(dto);
      console.log('User created:', user.id);
      return user;
    } catch (error) {
      console.log('Error:', error); // Using log for errors
      throw error;
    }
  }
}

// Log sensitive data
console.log('Login attempt:', { email, password }); // SECURITY RISK!

// Inconsistent log format
logger.log('User ' + userId + ' created at ' + new Date());
// Hard to parse, no structure
```

**Correct (use structured logging with context):**

```typescript
// Configure logger in main.ts
async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    logger:
      process.env.NODE_ENV === 'production'
        ? ['error', 'warn', 'log']
        : ['error', 'warn', 'log', 'debug', 'verbose'],
  });
}

// Use NestJS Logger with context
@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  async createUser(dto: CreateUserDto): Promise<User> {
    this.logger.log('Creating user', { email: dto.email });

    try {
      const user = await this.repo.save(dto);
      this.logger.log('User created', { userId: user.id });
      return user;
    } catch (error) {
      this.logger.error('Failed to create user', error.stack, {
        email: dto.email,
      });
      throw error;
    }
  }
}

// Custom logger for JSON output
@Injectable()
export class JsonLogger implements LoggerService {
  log(message: string, context?: object): void {
    console.log(
      JSON.stringify({
        level: 'info',
        timestamp: new Date().toISOString(),
        message,
        ...context,
      }),
    );
  }

  error(message: string, trace?: string, context?: object): void {
    console.error(
      JSON.stringify({
        level: 'error',
        timestamp: new Date().toISOString(),
        message,
        trace,
        ...context,
      }),
    );
  }

  warn(message: string, context?: object): void {
    console.warn(
      JSON.stringify({
        level: 'warn',
        timestamp: new Date().toISOString(),
        message,
        ...context,
      }),
    );
  }

  debug(message: string, context?: object): void {
    console.debug(
      JSON.stringify({
        level: 'debug',
        timestamp: new Date().toISOString(),
        message,
        ...context,
      }),
    );
  }
}

// Request context logging with ClsModule
import { ClsModule, ClsService } from 'nestjs-cls';

@Module({
  imports: [
    ClsModule.forRoot({
      global: true,
      middleware: {
        mount: true,
        generateId: true,
      },
    }),
  ],
})
export class AppModule {}

// Middleware to set request context
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  constructor(private cls: ClsService) {}

  use(req: Request, res: Response, next: NextFunction): void {
    const requestId = req.headers['x-request-id'] || randomUUID();
    this.cls.set('requestId', requestId);
    this.cls.set('userId', req.user?.id);

    res.setHeader('x-request-id', requestId);
    next();
  }
}

// Logger that includes request context
@Injectable()
export class ContextLogger {
  constructor(private cls: ClsService) {}

  log(message: string, data?: object): void {
    console.log(
      JSON.stringify({
        level: 'info',
        timestamp: new Date().toISOString(),
        requestId: this.cls.get('requestId'),
        userId: this.cls.get('userId'),
        message,
        ...data,
      }),
    );
  }

  error(message: string, error: Error, data?: object): void {
    console.error(
      JSON.stringify({
        level: 'error',
        timestamp: new Date().toISOString(),
        requestId: this.cls.get('requestId'),
        userId: this.cls.get('userId'),
        message,
        error: error.message,
        stack: error.stack,
        ...data,
      }),
    );
  }
}

// Pino integration for high-performance logging
import { LoggerModule } from 'nestjs-pino';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
        transport:
          process.env.NODE_ENV !== 'production'
            ? { target: 'pino-pretty' }
            : undefined,
        redact: ['req.headers.authorization', 'req.body.password'],
        serializers: {
          req: (req) => ({
            method: req.method,
            url: req.url,
            query: req.query,
          }),
          res: (res) => ({
            statusCode: res.statusCode,
          }),
        },
      },
    }),
  ],
})
export class AppModule {}

// Usage with Pino
@Injectable()
export class UsersService {
  constructor(private logger: PinoLogger) {
    this.logger.setContext(UsersService.name);
  }

  async findOne(id: string): Promise<User> {
    this.logger.info({ userId: id }, 'Finding user');
    // Pino uses first arg for data, second for message
  }
}
```

Reference: [NestJS Logger](https://docs.nestjs.com/application/logger)

---

## References

- https://docs.nestjs.com
- https://github.com/nestjs/nest
- https://typeorm.io
- https://github.com/typestack/class-validator
- https://github.com/goldbergyoni/nodebestpractices

---

*Generated by scripts/build-agents.ts from SKILL.md and rules/ (version 1.2.0, December 2026)*
