import type { Model } from "../../agent/model.port.ts";
import type { OrderBook } from "../domain/order-book.port.ts";
import type { People } from "../domain/people.port.ts";
import type { RefundPolicy } from "../domain/refund-policy.ts";
import type { Refunds } from "../domain/refunds.port.ts";

/** What the refund case needs from outside. Tests give fakes, the composition root gives the real ones. */
export interface RefundCasePorts {
  readonly model: Model;
  readonly orders: OrderBook;
  readonly refunds: Refunds;
  readonly people: People;
  readonly policy: RefundPolicy;
  readonly today: () => Date;
}
