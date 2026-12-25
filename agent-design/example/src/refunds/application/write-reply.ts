import { askModel } from "../../agent/ask-model.ts";
import type { Model } from "../../agent/model.port.ts";
import type { StepContext } from "../../workflow/step-context.ts";
import { Money } from "../domain/money.ts";
import type { RefundCaseState } from "./refund-case-state.ts";

const INSTRUCTIONS = `You write to a shop's customer, in at most three friendly sentences.
Say exactly what the outcome says. Promise nothing else and mention no rule that is not in it.`;

/** What the model may know: the outcome in words. Not the order, the limits or the case's inner notes. */
const outcomeOf = ({ refunded, decision }: RefundCaseState): string => {
  if (refunded) return `${Money.from(refunded.amount).toString()} was given back.`;
  if (decision?.kind === "refuse") return `There is no refund: ${decision.why}.`;
  return "A colleague looks at this and answers within one working day.";
};

/** The gate: money is named when it was given back, and not when it was not. */
const checked = (text: string, { refunded }: RefundCaseState): string => {
  const reply = text.trim();
  if (reply.length === 0 || reply.length > 600) throw new Error("Write one to three sentences");
  const amount = refunded && Money.from(refunded.amount).toString();
  if (amount && !reply.includes(amount)) throw new Error(`Name the amount, ${amount}`);
  if (!amount && /\d+[.,]\d{2}/.test(reply)) throw new Error("Name no amount: nothing was given back");
  return reply;
};

/**
 * The model writes it nicely. When it can't, for whatever reason (it is down, it makes nothing of it), the customer gets
 * the plain outcome: the money may be paid already. Only a stop goes on up; the next try comes back to this step.
 */
export async function writeReply(model: Model, state: RefundCaseState, context: StepContext): Promise<string> {
  const outcome = outcomeOf(state);
  const ask = { name: "write-reply", instructions: INSTRUCTIONS, task: `Outcome: ${outcome}`, attempts: 3 };
  try {
    return await askModel(model, { ...ask, gate: (text) => checked(text, state) }, context);
  } catch {
    context.signal.throwIfAborted();
    return `Thank you for your message. ${outcome}`;
  }
}
