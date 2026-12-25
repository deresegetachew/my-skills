import type { Money } from "./money.ts";

/** Gives money back. */
export interface Refunds {
  /**
   * Checks and pays in one step: an order is refunded once, however often or however much at once this is called.
   * `paidNow` is false when it had been refunded already.
   */
  refundOnce(orderId: string, amount: Money): Promise<{ readonly refundId: string; readonly paidNow: boolean }>;
}
