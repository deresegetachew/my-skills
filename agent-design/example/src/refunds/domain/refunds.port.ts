import type { Money } from "./money.ts";

/** Gives money back. It takes no stop signal: a payment under way is not cut in half. */
export interface Refunds {
  /**
   * Checks and pays in one step: an order is refunded once, however often or however much at once this is called.
   * Gives the refund that stands, with ITS amount: this one, or the one made before.
   */
  refundOnce(orderId: string, amount: Money): Promise<{ readonly refundId: string; readonly amount: Money }>;
}
