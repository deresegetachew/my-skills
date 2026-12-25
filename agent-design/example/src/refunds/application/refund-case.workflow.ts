import { Agent } from "../../agent/agent.ts";
import { asData } from "../../agent/as-data.ts";
import { LimitReached } from "../../workflow/limit-reached.ts";
import { END, type Workflow } from "../../workflow/step.ts";
import { Money } from "../domain/money.ts";
import { orderFinder } from "./order-finder.ts";
import type { RefundCasePorts } from "./ports.ts";
import { readMessage } from "./read-message.ts";
import type { RefundCaseState } from "./refund-case-state.ts";
import { writeReply } from "./write-reply.ts";

export type RefundStep = "read" | "find" | "decide" | "refund" | "person" | "reply";
type Changes = Partial<RefundCaseState>;

const askAPerson = (why: string): Changes => ({ decision: { kind: "ask-a-person", why } });

/** A step that uses a model may run into a limit. That is an outcome with a next step: a person. Anything else is a fault. */
const orAPerson = async (work: Promise<Changes>): Promise<Changes> => {
  try {
    return await work;
  } catch (error) {
    if (error instanceof LimitReached) return askAPerson(error.message);
    throw error;
  }
};

/**
 * A refund case as a state machine. The model reads, looks for the order and writes; code decides, pays and picks
 * every next step. So whatever a message talks the model into, the money follows the policy.
 */
export const refundCase = (ports: RefundCasePorts): Workflow<RefundCaseState, RefundStep> => ({
  read: {
    run: ({ message }, context) =>
      orAPerson(
        readMessage(ports.model, message, context).then(({ reason, orderId }) => ({ reason, ...(orderId ? { orderId } : {}) })),
      ),
    next: {
      oneOf: ["decide", "find", "person"],
      choose: ({ orderId, reason }) => (orderId ? "decide" : reason ? "find" : "person"),
    },
  },
  find: {
    run: ({ customer, message }, context) =>
      orAPerson(
        new Agent(ports.model, orderFinder(ports.orders, customer))
          .run(asData("message", message), context)
          .then((orderId) => (orderId === null ? askAPerson("it is not clear which order is meant") : { orderId })),
      ),
    next: { oneOf: ["decide", "person"], choose: ({ orderId }) => (orderId ? "decide" : "person") },
  },
  decide: {
    run: async ({ customer, orderId, reason }, { signal }) => {
      const order = orderId && (await ports.orders.find(customer, orderId, signal));
      if (!order || !reason) return askAPerson("this customer has no such order");
      const decision = ports.policy.decide(order, reason, ports.today());
      return { decision: decision.kind === "refund" ? { kind: "refund", amount: decision.amount.toData() } : decision };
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
      const { refundId, amount } = await ports.refunds.refundOnce(orderId, Money.from(decision.amount));
      return { refunded: { refundId, amount: amount.toData() } };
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
