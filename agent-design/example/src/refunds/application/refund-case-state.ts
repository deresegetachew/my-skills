import type { MoneyData } from "../domain/money.ts";
import type { RefundReason } from "../domain/refund-reason.ts";

/** The policy's decision as it is stored. */
export type DecisionData =
  | { readonly kind: "refund"; readonly amount: MoneyData }
  | { readonly kind: "refuse" | "ask-a-person"; readonly why: string };

/**
 * Everything a refund case knows, from the message to the reply. Each step adds its own field; none changes another's.
 * Plain data only: it is saved as JSON after every step and read back by another process, where an object of a class
 * would come back without its methods. A step builds the values it needs from it (`Money.from`).
 */
export interface RefundCaseState {
  readonly caseId: string;
  /** From the sign-in, never from the message. */
  readonly customer: string;
  readonly message: string;
  readonly reason?: RefundReason;
  readonly orderId?: string;
  readonly decision?: DecisionData;
  /** The end state that counts: the refund that stands, with the amount that was really paid. */
  readonly refunded?: { readonly refundId: string; readonly amount: MoneyData };
  readonly reply?: string;
}
