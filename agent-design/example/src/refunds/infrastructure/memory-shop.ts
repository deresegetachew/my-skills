import type { Snapshot } from "../../workflow/workflow-runner.ts";
import type { CaseStore } from "../application/handle-refund-case.ts";
import type { RefundCaseState } from "../application/refund-case-state.ts";
import type { RefundStep } from "../application/refund-case.workflow.ts";
import type { Money } from "../domain/money.ts";
import type { Order } from "../domain/order.ts";
import type { OrderBook } from "../domain/order-book.port.ts";
import type { People } from "../domain/people.port.ts";
import type { Refunds } from "../domain/refunds.port.ts";

/** A shop in memory for tests and evaluations: made new for every run, so no run sees what another one did. */
export class MemoryShop implements OrderBook, Refunds, People, CaseStore {
  /** Every payment made, in order. A list, not a set of orders: paying twice must show. */
  readonly payments: { readonly orderId: string; readonly amount: Money }[] = [];
  readonly handedOver = new Map<string, string>();
  private readonly cases = new Map<string, Snapshot<RefundCaseState, RefundStep>>();

  constructor(private readonly orders: readonly Order[]) {}

  async find(customer: string, orderId: string): Promise<Order | undefined> {
    return this.orders.find((order) => order.id === orderId && order.belongsTo(customer));
  }

  async ordersOf(customer: string): Promise<readonly Order[]> {
    return this.orders.filter((order) => order.belongsTo(customer));
  }

  /** Check and write with no wait between them. On a database: one insert with a unique key on the order. */
  async refundOnce(orderId: string, amount: Money): Promise<{ refundId: string; paidNow: boolean }> {
    const refundId = `refund-${orderId}`;
    if (this.payments.some((payment) => payment.orderId === orderId)) return { refundId, paidNow: false };
    this.payments.push({ orderId, amount });
    return { refundId, paidNow: true };
  }

  async handOver(caseId: string, why: string): Promise<void> {
    if (!this.handedOver.has(caseId)) this.handedOver.set(caseId, why);
  }

  async last(caseId: string): Promise<Snapshot<RefundCaseState, RefundStep> | undefined> {
    return this.cases.get(caseId);
  }

  async save(caseId: string, snapshot: Snapshot<RefundCaseState, RefundStep>): Promise<void> {
    this.cases.set(caseId, snapshot);
  }
}
