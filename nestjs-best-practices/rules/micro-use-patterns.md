---
title: Use Message and Event Patterns Correctly
impact: MEDIUM
impactDescription: Proper patterns ensure reliable microservice communication
tags: microservices, message-pattern, event-pattern, communication
---

## Use Message and Event Patterns Correctly

NestJS microservices support two communication patterns: request-response (MessagePattern) and event-based (EventPattern). Use MessagePattern when you need a response, and EventPattern for notifications. Understanding the difference prevents communication bugs.

`client.emit()` publishes from memory. A crash or a broker outage between the save and the emit loses the event. So a bare `emit()` after a save is only for effects you can afford to lose (a cache hint, a live counter). An event that must arrive goes through the outbox ([rel-transactional-outbox](rel-transactional-outbox.md)), and every consumer expects to see it twice ([rel-idempotent-consumers](rel-idempotent-consumers.md)).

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

Reference: [NestJS Microservices](https://docs.nestjs.com/microservices/basics), [rel-transactional-outbox](rel-transactional-outbox.md), [rel-idempotent-consumers](rel-idempotent-consumers.md), [rel-timeouts-everywhere](rel-timeouts-everywhere.md)
