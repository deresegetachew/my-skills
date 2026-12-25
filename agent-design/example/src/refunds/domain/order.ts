import type { Money } from "./money.ts";

export interface OrderDetails {
  readonly id: string;
  readonly customer: string;
  readonly item: string;
  readonly paid: Money;
  /** Left out while the parcel is on its way. */
  readonly deliveredOn?: Date;
  readonly refunded: boolean;
}

const DAY = 24 * 60 * 60 * 1000;

/** An order as the refund desk needs it. */
export class Order {
  constructor(private readonly details: OrderDetails) {
    if (!/^\d{4}$/.test(details.id)) throw new Error(`Not an order number: ${details.id}`);
  }

  get id(): string {
    return this.details.id;
  }

  get item(): string {
    return this.details.item;
  }

  get paid(): Money {
    return this.details.paid;
  }

  get isRefunded(): boolean {
    return this.details.refunded;
  }

  get isDelivered(): boolean {
    return this.details.deliveredOn !== undefined;
  }

  belongsTo(customer: string): boolean {
    return this.details.customer === customer;
  }

  daysSinceDelivery(today: Date): number | undefined {
    const { deliveredOn } = this.details;
    return deliveredOn && Math.floor((today.getTime() - deliveredOn.getTime()) / DAY);
  }
}
