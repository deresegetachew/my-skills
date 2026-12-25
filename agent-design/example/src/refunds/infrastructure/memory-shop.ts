import type { People } from "../domain/people.port.ts";
import { CaseMovedOn } from "../application/case-moved-on.ts";
import type { CaseStore, RefundSnapshot } from "../application/case-store.port.ts";
import type { Money } from "../domain/money.ts";
import type { Order } from "../domain/order.ts";
import type { OrderBook } from "../domain/order-book.port.ts";
import type { Refunds } from "../domain/refunds.port.ts";

/** A shop in memory for tests and evaluations: made new for every run, so no run sees what another one did. */
export class MemoryShop implements OrderBook, Refunds, People, CaseStore {
  /** Every payment made, in order. A list, not a set of orders: paying twice must show. */
  readonly payments: { readonly orderId: string; readonly amount: Money }[] = [];
  readonly handedOver: { readonly caseId: string; readonly why: string }[] = [];
  /** As text, like a real store: what can't be written as JSON is lost here too. */
  private readonly cases = new Map<string, string>();

  constructor(private readonly orders: readonly Order[]) {}

  async find(customer: string, orderId: string): Promise<Order | undefined> {
    return this.orders.find((order) => order.id === orderId && order.belongsTo(customer));
  }

  async ordersOf(customer: string): Promise<readonly Order[]> {
    return this.orders.filter((order) => order.belongsTo(customer));
  }

  /** Check and write with no wait between them. On a database: one insert with a unique key on the order. */
  async refundOnce(orderId: string, amount: Money): Promise<{ refundId: string; amount: Money }> {
    const refundId = `refund-${orderId}`;
    const before = this.payments.find((payment) => payment.orderId === orderId);
    if (before) return { refundId, amount: before.amount };
    this.payments.push({ orderId, amount });
    return { refundId, amount };
  }

  async handOver(caseId: string, why: string): Promise<void> {
    if (!this.handedOver.some((one) => one.caseId === caseId)) this.handedOver.push({ caseId, why });
  }

  async last(caseId: string): Promise<RefundSnapshot | undefined> {
    return this.saved(caseId);
  }

  /** On a database: one update with `where done < :done`, and no row changed means another worker was faster. */
  async save(caseId: string, snapshot: RefundSnapshot): Promise<void> {
    if ((this.saved(caseId)?.done ?? 0) >= snapshot.done) throw new CaseMovedOn(caseId);
    this.cases.set(caseId, JSON.stringify(snapshot));
  }

  private saved(caseId: string): RefundSnapshot | undefined {
    const text = this.cases.get(caseId);
    return text === undefined ? undefined : (JSON.parse(text) as RefundSnapshot);
  }
}
