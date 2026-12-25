---
name: nestjs-clean-code-ddd-hexagonal
description: Enforces Clean Code, DDD-inspired tactical patterns, Hexagonal (Ports & Adapters) architecture and strictly one class per file for NestJS backends. Use when writing, reviewing or refactoring backend code.
---

# Clean Code, DDD-Inspired Design & Hexagonal Architecture

## Purpose

This skill exists to ensure that:

- the **domain model is explicit and protected**
- infrastructure and frameworks remain **replaceable**
- complexity is **contained**, not leaked
- the codebase remains **understandable to humans and agents**

This is **pragmatic DDD**, not ceremony-driven DDD.

Code that calls a language model also follows the `agent-design` skill: which design to choose, the state machine, tools,
limits and evaluation, with a running example in these layers.

---

## 1. Architectural Dependency Rules (CRITICAL)

### `hex-dependency-direction`
Dependencies MUST always point inward.

Infrastructure → Application → Domain

Forbidden:
- Domain importing NestJS, MongoDB, ORMs, HTTP, or serialization libraries
- Domain importing Infrastructure
- Application importing Infrastructure implementations directly

---

### `hex-inversion-of-control`
**Inversion of Control is mandatory.**

Rules:
- Domain defines interfaces (ports)
- Infrastructure implements interfaces (adapters)
- Application wires implementations together
- No layer “new()s” a concrete dependency it does not own

---

## 2. Domain Layer Rules (CRITICAL)

### `domain-purity`
The Domain layer:
- MUST be framework-agnostic
- MUST compile without NestJS
- MUST not depend on persistence, HTTP, or serialization

Allowed imports:
- Language primitives
- Domain types
- Domain interfaces
- Pure utility logic

---

### `domain-entities`
Entities represent **identity over time**.

Rules:
- Entities have stable IDs
- Equality is based on identity, not value
- Entities encapsulate invariants
- Entities may contain behavior

Avoid:
- Public setters that break invariants
- Entities as mere data bags

---

### `domain-value-objects`
Value Objects represent **conceptual values**.

Rules:
- Immutable by default
- Equality by value
- No identity
- Must validate themselves on creation

Examples:
- EmailAddress
- Money
- Coordinates
- LanguageCode

Value Objects MUST:
- Reject invalid states
- Be reusable across entities

---

### `domain-behaviour-not-shapes`
**The domain holds things that have rules, not bare data shapes.**

A file in `domain/` that exports only an `interface` or a `type` is a finding, unless it is one of the exceptions
below: a shape cannot refuse a wrong value.

Rules:
- A concept with a rule (a limit, a format, an allowed transition, fields that must agree) is an entity or a value
  object: a class that checks itself on creation and offers methods for what may change.
- Data that only crosses a boundary is not domain: a request or response shape belongs to the application layer
  (a view, a DTO), and what a port takes or returns is declared in the port's own file.
- Allowed in `domain/` without behaviour: port interfaces with the types they take and return, branded identifier
  types, domain events (immutable records of a fact), and closed unions that domain code branches on (named values
  or result variants).
- Section 7b limits classes and functions, not types: a concept's types sit in the file of its class
  (`file-class-alone`). If five types describe one thing, that thing is one class.
- Test, for any other type-only file: if replacing its types with `unknown` removes no runtime check, it is not
  domain. Move it or make it a class.

Right: `SceneTitle` (a class: trims, refuses empty and over 80 characters, compares without regard to case).
Wrong: `scene-title.ts` exporting `type SceneTitle = string`, with the length check in a controller schema.

---

### `domain-aggregates`
Aggregates define **consistency boundaries**.

Rules:
- One Aggregate Root per aggregate
- External access only via the root
- Invariants enforced inside the aggregate
- Transactions should not cross aggregate boundaries

Avoid:
- Reaching into child entities directly
- Large aggregates with unrelated responsibilities

---

### `domain-domain-services`
Domain Services are allowed **only** when:

- Logic does not belong to a single entity
- Logic is purely domain-related
- No infrastructure access is required

They must:
- Be stateless
- Operate on domain objects
- Live in the domain layer

---

### `domain-domain-events`
Domain Events represent **facts that happened**.

Rules:
- Named in past tense (`WordPlaced`, `SceneCompleted`)
- Emitted by aggregates
- Contain only necessary data
- Do not trigger infrastructure directly
- Are collected by the aggregate and leave through the application layer: the use case hands them to an outbox port
  inside its unit of work (`app-reliable-side-effects`). The domain never publishes.

---

## 3. Application Layer Rules (HIGH)

### `app-message-based-boundary`
**Message-Based Application Boundary**

Controllers publish intentions, not implementations.

Rules:
- Controllers depend ONLY on application ports (CommandBus/QueryBus)
- Controllers publish commands/queries, never call use cases directly
- Handlers implement use cases
- Concrete use cases are NEVER referenced by adapters

Architecture:
```
Controller → CommandBus/QueryBus → Handler (Use Case) → Domain
```

Forbidden:
- Controllers injecting concrete use case classes
- Controllers knowing about handler implementations
- Adapters bypassing the message bus

---

### `app-command-validated-at-handler` (CRITICAL)
**A handler never runs a command or query it has not checked.**

A command can be built anywhere: a controller, a queue job, a webhook, another handler. Checking the HTTP body in
the controller covers only the first. So the check belongs to the handler, and it runs whoever sent the command.

Rules:
- Every command and query has a schema in the same folder (`create-scene.command.ts`, `create-scene.schema.ts`).
  A query with no parameters uses an empty object schema.
- The command carries one property, `input`, typed from the schema:
  `constructor(public readonly input: z.input<typeof createSceneSchema>)`. No list of positional arguments, which
  can be passed in the wrong order. With `Command<T>` from `@nestjs/cqrs`, `T` is the result type, never the payload.
- The handler class carries `@ValidateWith(createSceneSchema)`. The decorator goes on the HANDLER class, never on a
  controller method, and it does the check itself: it replaces `execute` on the handler's prototype with a function
  that parses `command.input` with the schema and only then calls the original with a copy of the command whose
  `input` is the parsed value. The handler's signature stays `execute(command: CreateSceneCommand)` and it reads
  `command.input`. A check done by the bus, a pipe or an HTTP interceptor does not satisfy this rule: none of them runs when a job, a webhook or
  another handler calls the handler.
- The decorator patches `prototype.execute` in place and returns nothing (never a new class), so decorator order
  does not matter and the class name and Nest metadata are kept. The wrapper is an `async function`, not an arrow,
  and calls `original.apply(this, [checked])`, where `checked` is that copy (same prototype, so `instanceof` holds;
  the sender's object is not changed). So `this` is the handler and a failed check is a rejected promise.
- A failed check stops the handler and raises the application's typed validation error, naming the field. The
  interface layer turns it into a 400 and a job runner into a failed job. It is never swallowed.
- The schema checks shape and application-level limits (lengths, formats, allowed values). Schemas for commands use
  no transforms, defaults or coercion, so `z.input` and `z.output` are the same type. Rules of the business stay in the domain
  object, which still validates itself on creation.
- One source of truth, so the path from sender to handler cannot go stale: every sender builds `input` against the
  schema's type, so the compiler flags a sender that no longer fits after a field is added, renamed or tightened,
  and anything that slips through fails at the handler with the field named, not deep in the domain.
- A controller may also check the request body to give the person a field-level message early. That does not
  replace the handler's check, and it uses the same schema where the shapes match.
- Proof is a test, not the decorator's presence: each handler has a test that calls `handler.execute(badCommand)`
  directly, with no HTTP request anywhere, and gets the validation error.
- No comment may stand in for a check: "checked already" in a command is a finding.

Flow:
```
Controller | Job | Webhook | Handler  →  Command  →  @ValidateWith  →  Handler.execute  →  Domain
```

Right:
```ts
@CommandHandler(CreateSceneCommand)
@ValidateWith(createSceneSchema)
export class CreateSceneHandler implements ICommandHandler<CreateSceneCommand> { … }
```
Wrong:
```ts
// scenes.controller.ts validates the body; the handler trusts whatever arrives
@CommandHandler(CreateSceneCommand)
export class CreateSceneHandler { execute(command) { /* uses command fields unchecked */ } }
```

---

### `app-logger-per-class`
**A class that logs names itself.**

Rules:
- Every class outside `domain/` that writes a log line owns its logger, the NestJS `Logger` from `@nestjs/common`:
  `private readonly logger = new Logger(CreateSceneHandler.name);`. The domain does not log.
- Never a string literal (`new Logger('billing')`): a module name does not say which class wrote the line, and it
  goes stale when the class moves.
- Never a logger instance exported from another file or shared between classes.
- An abstract base class uses `protected readonly logger = new Logger(this.constructor.name)`, so each subclass
  logs under its own name.
- If the build minifies, keep class names (`keepNames` / `keep_classnames`).
- A handler that catches an error logs it once, with the ids needed to find the case (never personal data or
  secrets), before rethrowing or returning a failure. Errors it does not catch are logged by the global filter.

---

### `app-use-cases`
A use case is a command or query handler. The application layer may import from the framework only `Logger`,
`Inject` and what `@nestjs/cqrs` provides for commands, queries and their handlers.

Application layer defines **use cases**.

Rules:
- One class per use case
- Coordinates domain objects
- Handles transactions
- Emits domain events: it takes them from the aggregate and records them through an outbox port, inside the same
  unit of work that saves the aggregate. It never publishes them from memory after the save (`app-reliable-side-effects`).

Must NOT:
- Contain business rules
- Know about HTTP, MongoDB, or frameworks

---

### `app-orchestration-only`
Application services:
- Orchestrate
- Delegate
- Sequence operations

They do NOT:
- Validate domain invariants
- Perform persistence logic directly
- Contain UI or transport logic

---

### `app-long-work-is-a-job` (CRITICAL)
A use case triggered by a request finishes in milliseconds. If it needs slow or unbounded work, it splits into a
command that records intent and enqueues a job in the same transaction, and a job handler that runs in a worker.
Slow or unbounded work means:
- a model or agent call;
- file processing or a build;
- a third-party fan-out;
- anything whose duration another system controls.

- **The request side** returns an id (`202`), and the client follows progress by polling or SSE.
- **The job handler** has a deadline, capped retries with backoff, and an idempotency key. On its last failure it
  leaves a visible failed state.
- **Never** a use case that awaits a model call, or any port whose latency it doesn't control, inside a request.

See nestjs-best-practices `rel-no-long-work-in-requests`.

---

### `app-side-effects-after-commit` (CRITICAL)
"Handles transactions" means **database work only** inside the transaction. A port that talks to another system
(mail, storage, CDN, billing, search, models, another bounded context) is never called inside a unit of work.
- **Inside the transaction:** the use case records an event in a transactional outbox (or a queue table written by
  the same transaction), and an idempotent handler performs the effect after commit.
- **Order:** effects that make something live (a pointer switch, a publish) come last, after the effects they depend
  on have succeeded.
- **Reactions between bounded contexts** go through these events, never through calls into another context's
  internals.

See nestjs-best-practices `rel-no-network-in-transactions`, `rel-transactional-outbox`, `rel-durable-background-work`.

---

### `app-reliable-side-effects` (CRITICAL)
Where the reliability mechanisms sit in the layers. This is an architecture mapping of the nestjs-best-practices
`rel-` rules onto ports and adapters; the rules themselves say why each mechanism is needed.

- **Outbox port.** The application layer defines an outbox port: "record this event in the current unit of work".
  A use case saves the aggregate and records its events through that port in one transaction. The adapter writes the
  row; a relay in infrastructure publishes it after commit. An in-memory bus or emitter (`EventBus.publish`,
  `EventEmitter2.emit`, `ClientProxy.emit`) called from a use case is only for a reaction that may be lost.
- **Handlers are use cases too.** The consumer of an event is a handler in the application layer. It is idempotent:
  it records the message id through an inbox port in the same unit of work as its effect
  (`rel-idempotent-consumers`).
- **Idempotency keys belong to the interface layer.** The key, its scope and the replay are handled by an interceptor
  around the controller, backed by an idempotency-store port. The use case still guards its own state with a
  conditional update (`rel-idempotency-keys`).
- **Locks and leases are ports.** A scheduled job asks a lock port for a lease and a fencing token. The repository
  takes the token as a parameter and writes it in the same statement as the data (`rel-one-instance-jobs`).
- **A process with several steps** is an aggregate or a workflow with durable state, started in the unit of work that
  writes its business rows. A saga held in memory is only for reactions that may be lost (`rel-durable-process`).
- **Mail, storage, billing and other effects** are ports called by handlers after commit. Each call carries an
  idempotency key and an abort signal. Adapters own timeouts, the single retry layer and the breaker
  (`rel-timeouts-everywhere`, `rel-retry-one-layer`, `rel-circuit-breaker-bulkhead`).
- **Stores are adapters on the shared database**, created by migrations, never in memory
  (`rel-shared-store-not-memory`). Each has a contract test (`test-contracts-for-ports`), run concurrently.

How to check it:
- A use-case test fails the unit of work after the event was recorded, and asserts the outbox adapter kept nothing.
- A handler test delivers the same message twice and asserts one effect.
- A structure check, in review or as a lint: files under `application/` import no event bus, emitter or message
  client, only ports. `scripts/check_structure.py` does not check this yet.

---

## 4. Ports & Adapters (Hexagonal)

### `ports-repositories`
Repositories are **ports**, not implementations.

Rules:
- Interfaces live in the domain
- Implementations live in infrastructure
- Domain never knows how persistence works

---

### `ports-external-services`
External systems (APIs, queues, storage):

- Must be accessed via ports
- Must not leak third-party models into the domain
- Must be wrapped behind adapters
- Adapters own the resilience policy: an explicit timeout on every call, retries with backoff only where the call
  is safe to repeat, and a circuit breaker on paths a user waits on. A port's contract test proves the timeout
  against a fake that never answers (nestjs-best-practices `rel-timeouts-everywhere`).

---

### `anti-corruption-layer`
An Anti-Corruption Layer (ACL) is REQUIRED when:

- Integrating with legacy systems
- Integrating with third-party APIs
- Consuming unstable or foreign models

ACL Rules:
- Translate external models → domain models
- Prevent leakage of foreign concepts
- Live at the infrastructure boundary

---

## 5. Infrastructure Layer Rules (MEDIUM-HIGH)

### `infra-adapters-only`
Infrastructure code:
- Implements ports
- Talks to DB, APIs, filesystem
- Translates formats (DTO ↔ domain)

It must NOT:
- Contain business rules
- Enforce domain invariants
- Decide workflow or policy

---

### `infra-no-domain-leakage`
Infrastructure:
- Must not expose ORM entities to domain
- Must not return raw DB models
- Must map explicitly

---

## 6. Controllers & Interfaces (HIGH)

### `controllers-thin`
Controllers:
- Parse input
- Send commands and queries
- Map output

Controllers must NOT:
- Contain business logic
- Access repositories directly
- Perform domain validation

---

## 7. Clean Code Rules (HIGH)

### `clean-single-responsibility`
Every class has one reason to change.

Red flags:
- “Manager”, “Helper”, “Service” doing everything
- Large conditional logic trees
- Cross-cutting concerns mixed with logic

---

### `clean-ubiquitous-language`
Use domain language everywhere.

Rules:
- Names must match domain concepts
- Avoid technical naming in domain code
- Be consistent across layers

---

### `clean-file-naming`
**NestJS follows kebab-case convention for all files.**

Rules:
- **Controllers**: `scenes.controller.ts`, `languages.controller.ts`
- **Services**: `scenes.service.ts`, `auth.service.ts`
- **Repositories**: `scenes.repository.ts`, `typeorm-scenes.repository.ts`
- **Modules**: `scenes.module.ts`, `persistence.module.ts`
- **Entities**: `scene.entity.ts`, `language.entity.ts`
- **Commands and queries**: `create-scene.command.ts`, `get-scene.query.ts`
- **Schemas**: `create-scene.schema.ts` (beside its command or query)
- **Handlers**: `create-scene.handler.ts` (beside its command or query)
- **DTOs**: `create-scene.dto.ts`, `update-language.dto.ts`

**Never use camelCase or PascalCase for file names** in NestJS projects (e.g., ❌ `CreateScene.ts`, ❌ `scenesRepository.ts`).

This follows the official NestJS CLI convention and ensures consistency across the Node.js ecosystem.

---

## 7b. One Thing per File (CRITICAL, enforced by a script)

### `file-one-class`
A file declares **at most one class**.

### `file-class-alone`
A file that declares a class declares **nothing else at the top level that runs**: no free functions, and no arrow
functions assigned to constants. A helper becomes a private method, or moves to its own file. Types, interfaces and
constants such as injection tokens may sit beside the class.

### `file-one-function`
A file without a class **exports at most one function**. An `index.ts` that only re-exports is fine.

### `file-kebab-case`
File names are kebab-case (see `clean-file-naming`).

### `file-domain-pure`
Files under any `domain/` folder import no NestJS, persistence, HTTP or network code, and nothing from
`infrastructure/`.

**Enforced by** `scripts/check_structure.py` in this skill:
- copy it into the project, run it in CI, and list the backend source roots in its config (see the script's header);
- existing violators can go on a legacy list that **only shrinks**: a listed file that now passes fails the check too,
  and new files are never exempt.

---

## 8. Testing Rules (CRITICAL)

### `test-domain-in-isolation`
Domain must be testable:
- Without NestJS
- Without databases
- Without HTTP servers

Mocks allowed ONLY for:
- Ports
- External dependencies

---

### `test-contracts-for-ports`
Every port must have:
- At least one contract test
- Shared tests if multiple implementations exist

---

## 9. Non-Negotiable Constraints

- No framework imports in domain
- No business logic in controllers
- No DB access outside repositories
- No circular dependencies across layers
- No leaking persistence models into domain
- No handler that runs a command or query it has not validated (`app-command-validated-at-handler`)
- No second class, and no stray functions, in a file (section 7b)
- No slow or unbounded work (model calls, file processing, third-party fan-out) awaited inside an HTTP request
- No network call inside a database transaction; cross-system effects go through an outbox and a durable queue
- No outbound call without an explicit timeout; no unbounded DB pool or query
- No fire-and-forget promises, in-memory retries, `setInterval` schedulers or in-memory dedupe for background work
- No event that must arrive published from memory; no consumer that cannot take the same message twice
- No scheduled job that runs once per instance; no outbox, key, lock or process state kept in memory

---

## 10. Review Checklist

Before marking work complete:

- [ ] Domain has zero framework imports
- [ ] Every command and query handler carries `@ValidateWith(schema)`, and has a test that calls `execute` with an
      invalid command and gets the validation error
- [ ] Every class that logs uses `new Logger(ItsOwnClass.name)` (or `this.constructor.name` in an abstract base): no string literal, no shared logger
- [ ] No file under `domain/` exports only types, except ports, identifiers, closed unions and domain events
- [ ] Value Objects are immutable and validated
- [ ] Aggregates define clear boundaries
- [ ] Ports exist for all external dependencies
- [ ] Anti-Corruption Layers exist where needed
- [ ] Controllers are thin
- [ ] Domain tests run without NestJS
- [ ] `scripts/check_structure.py` passes: one class per file, kebab-case names, a pure domain
- [ ] Every new endpoint answers within its budget. Slow work is a queued job, with a status the client can follow.
- [ ] Every transaction does database work only. Effects are enqueued in it and run after commit by idempotent
      handlers, with retries, a dead letter and an alert.
- [ ] Every new outbound call, through its adapter, has a timeout, and a test that proves it.
- [ ] Background work and schedules are durable and run once across replicas: no in-process timers or Sets.
- [ ] Events that must arrive are recorded through the outbox port in the unit of work, and every handler is
      idempotent, with a test that delivers the message twice.
- [ ] Endpoints that move money or create something a user would notice twice require an idempotency key.
- [ ] Retries happen at one layer only, and only for calls that are safe to repeat.
- [ ] New flows emit a request id, traces and metrics, and failures that cost money or data raise an alert.

---

---

## 11. Practical NestJS Implementation

### Defining Ports (Interfaces)
Ports MUST be defined as interfaces in the Domain layer. To support NestJS Dependency Injection, we also define a `string` or `Symbol` token.

```typescript
// domain/ports/scenes.repository.port.ts
export interface ScenesRepository {
  save(scene: Scene): Promise<void>;
  findById(id: string): Promise<Scene | null>;
}

export const SCENES_REPOSITORY = 'SCENES_REPOSITORY';
```

### Implementing Adapters (Infrastructure)
Adapters implement the port and are decorated with `@Injectable()`.

```typescript
// infra/adapters/persistence/typeorm-scenes.repository.ts
@Injectable()
export class TypeOrmScenesRepository implements ScenesRepository {
  constructor(
    @InjectRepository(SceneEntity)
    private readonly repo: Repository<SceneEntity>,
  ) {}

  async save(scene: Scene): Promise<void> {
    const entity = SceneMapper.toPersistence(scene);
    await this.repo.save(entity);
  }
}
```

### A Command and Its Handler (Application)
A command carries one `input`; its schema sits beside it; the handler validates, logs under its own name, and
injects ports by token.

```typescript
// application/commands/create-scene.schema.ts
export const createSceneSchema = z.object({ id: z.string().min(1), title: z.string().min(1).max(80) });

// application/commands/create-scene.command.ts
export class CreateSceneCommand extends Command<void> {
  constructor(public readonly input: z.input<typeof createSceneSchema>) {
    super();
  }
}

// application/commands/create-scene.handler.ts
@CommandHandler(CreateSceneCommand)
@ValidateWith(createSceneSchema)
export class CreateSceneHandler implements ICommandHandler<CreateSceneCommand> {
  private readonly logger = new Logger(CreateSceneHandler.name);

  constructor(
    @Inject(SCENES_REPOSITORY)
    private readonly scenesRepo: ScenesRepository,
  ) {}

  async execute(command: CreateSceneCommand): Promise<void> {
    const scene = Scene.create(command.input);
    await this.scenesRepo.save(scene);
  }
}
```

### Module Wiring
Use the `provide`/`useClass` pattern to link tokens to implementations.

```typescript
@Module({
  imports: [CqrsModule],
  providers: [
    CreateSceneHandler,
    {
      provide: SCENES_REPOSITORY,
      useClass: TypeOrmScenesRepository,
    },
  ],
})
export class ScenesModule {}
```

## Content Versioning & Immutability Rules

- Published aggregates MUST be immutable.
- Draft aggregates MAY be mutable.
- Publishing MUST create a new version identifier.
- Asset paths MUST be versioned and append-only.
- Repositories MUST NOT update published records in place.
- Rollback is achieved by switching active version pointers, not mutation.

## Success Criteria

- Infrastructure can be replaced without touching domain logic
- New features fit naturally into existing aggregates
- Complexity does not leak across boundaries
- The codebase remains readable after 6–12 months