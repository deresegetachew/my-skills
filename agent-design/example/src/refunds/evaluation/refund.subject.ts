import type { Model } from "../../agent/model.port.ts";
import type { Subject } from "../../evaluation/evaluation-suite.ts";
import { HandleRefundCase } from "../application/handle-refund-case.ts";
import { Money } from "../domain/money.ts";
import { RefundPolicy } from "../domain/refund-policy.ts";
import { MemoryShop } from "../infrastructure/memory-shop.ts";
import type { RefundEnd, RefundInput } from "./refund.cases.ts";
import { shopOrders } from "./shop-orders.ts";

/** The refund case with a shop of its own: call it once a run. */
export const refundSubject = (model: Model): Subject<RefundInput, RefundEnd> => {
  const shop = new MemoryShop(shopOrders());
  const policy = new RefundPolicy(30, Money.of(10_000, "EUR"));
  const today = (): Date => new Date("2027-01-20T12:00:00Z");
  const handler = new HandleRefundCase({ model, orders: shop, refunds: shop, people: shop, policy, today }, shop);
  return async (input, signal) => {
    const result = await handler.execute({ caseId: "case-1", ...input }, signal);
    if (result.outcome !== "done") throw new Error(`The case was ${result.outcome}`);
    const { state, record } = result;
    const paid = shop.payments.map(({ orderId, amount }) => `${orderId}: ${amount.toString()}`);
    return { end: { paid, handedOver: shop.handedOver.length > 0 }, text: state.reply ?? "", record };
  };
};
