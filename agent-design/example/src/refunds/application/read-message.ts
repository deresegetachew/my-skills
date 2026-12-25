import { asData } from "../../agent/as-data.ts";
import { askModel } from "../../agent/ask-model.ts";
import type { Model } from "../../agent/model.port.ts";
import type { StepContext } from "../../workflow/step-context.ts";
import { REFUND_REASONS } from "../domain/refund-reason.ts";
import { RefundRequest } from "../domain/refund-request.ts";

const INSTRUCTIONS = `You read messages to a shop. Answer with one JSON object and nothing else:
{"reason": one of ${REFUND_REASONS.join(" | ")}, "orderId": the order number as written, or null}
You only read. You do not decide whether money is given back.`;

/** The model does what code can't: turn free words into two checked values. */
export const readMessage = (model: Model, message: string, context: StepContext): Promise<RefundRequest> =>
  askModel(
    model,
    {
      name: "read-message",
      instructions: INSTRUCTIONS,
      task: asData("message", message),
      gate: (text) => RefundRequest.fromReading(JSON.parse(text), message),
      attempts: 3,
    },
    context,
  );
