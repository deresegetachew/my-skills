import type { Money } from "./money.ts";
import type { Order } from "./order.ts";
import type { RefundDecision } from "./refund-decision.ts";
import type { RefundReason } from "./refund-reason.ts";

/** The shop's rules for giving money back. Plain code: the same request always gets the same answer. */
export class RefundPolicy {
  constructor(
    private readonly daysToAsk: number,
    /** Above this a person decides. */
    private readonly mostWithoutAPerson: Money,
  ) {}

  decide(order: Order, reason: RefundReason, today: Date): RefundDecision {
    if (order.isRefunded) return { kind: "refuse", why: "this order was refunded before" };
    if (reason === "other") return { kind: "ask-a-person", why: "the reason is not one of ours" };
    if (reason === "never-arrived" && order.isDelivered) {
      return { kind: "ask-a-person", why: "the carrier says the parcel was delivered" };
    }
    const days = order.daysSinceDelivery(today);
    if (reason !== "never-arrived" && days === undefined) {
      return { kind: "ask-a-person", why: "the parcel is still on its way" };
    }
    if (days !== undefined && days > this.daysToAsk) {
      return { kind: "refuse", why: `more than ${this.daysToAsk} days have passed since delivery` };
    }
    if (order.paid.isMoreThan(this.mostWithoutAPerson)) {
      return { kind: "ask-a-person", why: "the amount needs a person" };
    }
    return { kind: "refund", amount: order.paid };
  }
}
