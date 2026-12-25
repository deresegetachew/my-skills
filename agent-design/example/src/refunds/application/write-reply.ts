import { askModel } from "../../agent/ask-model.ts";
import type { Model } from "../../agent/model.port.ts";
import type { StepContext } from "../../workflow/step-context.ts";
import type { RefundCaseState } from "./refund-case-state.ts";

const INSTRUCTIONS = `You write to a shop's customer, in at most three friendly sentences.
Say exactly what the outcome says. Promise nothing else and mention no rule that is not in it.`;

/** What the model may know: the outcome in words. Not the order, the limits or the case's inner notes. */
const outcomeOf = ({ refunded, decision }: RefundCaseState): string => {
  if (refunded) return `${refunded.amount.toString()} was given back today.`;
  if (decision?.kind === "refuse") return `No refund: ${decision.why}.`;
  return "A colleague looks at this and answers within one working day.";
};

/** The gate: money is named when it was given back, and not when it was not. */
const checked = (text: string, { refunded }: RefundCaseState): string => {
  const reply = text.trim();
  if (reply.length === 0 || reply.length > 600) throw new Error("Write one to three sentences");
  if (refunded && !reply.includes(refunded.amount.toString())) throw new Error(`Name the amount, ${refunded.amount.toString()}`);
  if (!refunded && /\d+[.,]\d{2}/.test(reply)) throw new Error("Name no amount: nothing was given back");
  return reply;
};

export const writeReply = (model: Model, state: RefundCaseState, context: StepContext): Promise<string> =>
  askModel(
    model,
    { instructions: INSTRUCTIONS, task: `Outcome: ${outcomeOf(state)}`, gate: (text) => checked(text, state), attempts: 3 },
    context,
  );
