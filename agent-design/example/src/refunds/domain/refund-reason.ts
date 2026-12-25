/** Why a customer wants the money back. Closed: a reason outside this list goes to a person. */
export const REFUND_REASONS = ["arrived-broken", "never-arrived", "wrong-item", "changed-mind", "other"] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];

export const isRefundReason = (value: unknown): value is RefundReason =>
  (REFUND_REASONS as readonly unknown[]).includes(value);
