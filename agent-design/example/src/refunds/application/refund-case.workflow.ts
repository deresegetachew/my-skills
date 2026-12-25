import { Agent } from "../../agent/agent.ts";
import { asData } from "../../agent/as-data.ts";
import { LimitReached } from "../../workflow/limit-reached.ts";
import { END, type Workflow } from "../../workflow/step.ts";
import type { RefundDecision } from "../domain/refund-decision.ts";
import { orderFinder } from "./order-finder.ts";
import type { RefundCasePorts } from "./ports.ts";
import { readMessage } from "./read-message.ts";
import type { RefundCaseState } from "./refund-case-state.ts";
import { writeReply } from "./write-reply.ts";

export type RefundStep = "read" | "find" | "decide" | "refund" | "person" | "reply";

const askAPerson = (why: string): { decision: RefundDecision } => ({ decision: { kind: "ask-a-person", why } });

/**
 * A refund case as a state machine. The model reads, looks for the order and writes; code decides, pays and picks
 * every next step. So whatever a message talks the model into, the money follows the policy.
 */
export const refundCase = (ports: RefundCasePorts): Workflow<RefundCaseState, RefundStep> => ({
  read: {
    run: async ({ message }, context) => {
      const request = await readMessage(ports.model, message, context);
      return { request, ...(request.orderId ? { orderId: request.orderId } : {}) };
    },
    next: { oneOf: ["decide", "find"], choose: ({ orderId }) => (orderId ? "decide" : "find") },
  },
  find: {
    run: async ({ customer, message }, context) => {
      const finder = new Agent(ports.model, orderFinder(ports.orders, customer));
      try {
        const orderId = await finder.run(asData("message", message), context);
        return orderId === null ? askAPerson("it is not clear which order is meant") : { orderId };
      } catch (error) {
        // Running into a limit is an outcome with a next step, not a crash.
        if (error instanceof LimitReached) return askAPerson(error.message);
        throw error;
      }
    },
    next: { oneOf: ["decide", "person"], choose: ({ orderId }) => (orderId ? "decide" : "person") },
  },
  decide: {
    run: async ({ customer, orderId, request }) => {
      const order = orderId && (await ports.orders.find(customer, orderId));
      if (!order || !request) return askAPerson("this customer has no such order");
      return { decision: ports.policy.decide(order, request.reason, ports.today()) };
    },
    next: {
      oneOf: ["refund", "person", "reply"],
      choose: ({ decision }) =>
        decision?.kind === "refund" ? "refund" : decision?.kind === "refuse" ? "reply" : "person",
    },
  },
  refund: {
    run: async ({ orderId, decision }) => {
      if (!orderId || decision?.kind !== "refund") throw new Error("Nothing was decided to refund");
      const { refundId } = await ports.refunds.refundOnce(orderId, decision.amount);
      return { refunded: { refundId, amount: decision.amount } };
    },
    next: "reply",
  },
  person: {
    run: async ({ caseId, decision }) => {
      await ports.people.handOver(caseId, decision?.kind === "ask-a-person" ? decision.why : "unclear");
      return {};
    },
    next: "reply",
  },
  reply: {
    run: async (state, context) => ({ reply: await writeReply(ports.model, state, context) }),
    next: END,
  },
});
