import type { Order } from "./order.ts";

/** Reads orders. It is always asked for ONE customer's orders, so no prompt can reach another's. */
export interface OrderBook {
  find(customer: string, orderId: string): Promise<Order | undefined>;
  ordersOf(customer: string): Promise<readonly Order[]>;
}
