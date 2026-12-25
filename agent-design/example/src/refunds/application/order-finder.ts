import type { AgentSpec } from "../../agent/agent-spec.ts";
import { Refusal } from "../../agent/refusal.ts";
import { defineTool } from "../../agent/tool.ts";
import type { OrderBook } from "../domain/order-book.port.ts";

const orderIdOf = (raw: unknown): string | null => {
  const id = (raw as { orderId?: unknown } | null)?.orderId;
  if (id === null) return null;
  if (typeof id !== "string" || !/^\d{4}$/.test(id)) throw new Error('"orderId" must be four digits, or null when unsure');
  return id;
};

const ID_INPUT = { type: "object", properties: { orderId: { type: ["string", "null"] } }, required: ["orderId"] };

/**
 * The one step that is an agent: which order does the customer mean, when they gave no number? How many lookups it
 * takes depends on what they find. It can read this customer's orders and nothing else: it has no tool that pays.
 */
export const orderFinder = (orders: OrderBook, customer: string): AgentSpec<string | null> => ({
  name: "order-finder",
  instructions: `You find which of a customer's orders a message is about.
You look up orders and hand in one order number. You never promise anything and never decide about money.
If two orders fit, or none, hand in null: a person will ask.`,
  tools: [
    defineTool({
      name: "list_orders",
      description: "All orders of this customer: number and item. Start here.",
      input: { type: "object", properties: {} },
      parse: () => undefined,
      run: async (_input, signal) =>
        (await orders.ordersOf(customer, signal)).map(({ id, item }) => ({ orderId: id, item })),
    }),
    defineTool({
      name: "order_status",
      description: "Whether one order was delivered or refunded. Use it when two orders have the same item.",
      input: ID_INPUT,
      parse: orderIdOf,
      run: async (orderId, signal) => {
        const order = orderId === null ? undefined : await orders.find(customer, orderId, signal);
        if (!order) throw new Refusal(`This customer has no order ${orderId}`);
        return { orderId, delivered: order.isDelivered, refunded: order.isRefunded };
      },
    }),
  ],
  submit: { name: "submit", description: "Hand in the order number, or null when unsure.", input: ID_INPUT, parse: orderIdOf },
  limits: { turns: 6, tokens: 20_000, callsPerTurn: 3, sameCall: 2 },
});
