import type { Money } from "../domain/money.ts";
import type { RefundRequest } from "../domain/refund-request.ts";
import type { RefundDecision } from "../domain/refund-decision.ts";

/** Everything a refund case knows, from the message to the reply. Each step adds its own field; none changes another's. */
export interface RefundCaseState {
  readonly caseId: string;
  /** From the sign-in, never from the message. */
  readonly customer: string;
  readonly message: string;
  readonly request?: RefundRequest;
  readonly orderId?: string;
  readonly decision?: RefundDecision;
  /** The end state that counts: the money that was really given back. */
  readonly refunded?: { readonly refundId: string; readonly amount: Money };
  readonly reply?: string;
}
