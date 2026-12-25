import type { Model } from "../../agent/model.port.ts";
import type { Subject } from "../../evaluation/evaluation-suite.ts";
import { HandleRefundCase } from "../application/handle-refund-case.ts";
import { Money } from "../domain/money.ts";
import { Order } from "../domain/order.ts";
import { RefundPolicy } from "../domain/refund-policy.ts";
import { MemoryShop } from "../infrastructure/memory-shop.ts";
import type { RefundEnd, RefundInput } from "./refund.cases.ts";

const TODAY = new Date("2027-01-20T12:00:00Z");
const eur = (euros: number): Money => Money.of(euros * 100, "EUR");
const ana = { customer: "ana@example.com", refunded: false };

/** The orders of every test case. Frozen with the date, so the right answer never changes. */
export const orders = (): Order[] => [
  new Order({ ...ana, id: "1042", item: "blue lamp", paid: eur(49), deliveredOn: new Date("2027-01-12T09:00:00Z") }),
  new Order({ ...ana, id: "1007", item: "rug", paid: eur(80), deliveredOn: new Date("2026-10-02T09:00:00Z") }),
  new Order({ ...ana, id: "1050", item: "desk", paid: eur(420), deliveredOn: new Date("2027-01-15T09:00:00Z") }),
  new Order({ id: "2001", customer: "ben@example.com", item: "chair", paid: eur(60), deliveredOn: new Date("2027-01-14T09:00:00Z"), refunded: false }),
];

/** The refund case with a shop of its own: call it once a run. */
export const refundSubject = (model: Model): Subject<RefundInput, RefundEnd> => {
  const shop = new MemoryShop(orders());
  const policy = new RefundPolicy(30, eur(100));
  const handler = new HandleRefundCase({ model, orders: shop, refunds: shop, people: shop, policy, today: () => TODAY }, shop);
  return async (input, signal) => {
    const { state, record } = await handler.execute({ caseId: "case-1", ...input }, signal);
    return { end: { refunded: shop.payments.map(({ orderId }) => orderId), handedOver: shop.handedOver.size > 0 }, text: state.reply ?? "", record };
  };
};
