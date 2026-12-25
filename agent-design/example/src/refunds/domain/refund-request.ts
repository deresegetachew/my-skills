import { isRefundReason, REFUND_REASONS, type RefundReason } from "./refund-reason.ts";

/** What a customer asks for, as read from their message. Built only from checked values. */
export class RefundRequest {
  private constructor(
    readonly reason: RefundReason,
    /** Left out when the message names no order. */
    readonly orderId?: string,
  ) {}

  /** The gate for what a model read. The messages say what to do better, because the model reads them. */
  static fromReading(raw: unknown, message: string): RefundRequest {
    if (typeof raw !== "object" || raw === null) throw new Error("Answer with one JSON object");
    const { reason, orderId } = raw as { reason?: unknown; orderId?: unknown };
    if (!isRefundReason(reason)) throw new Error(`"reason" must be one of ${REFUND_REASONS.join(", ")}`);
    if (orderId === undefined || orderId === null) return new RefundRequest(reason);
    if (typeof orderId !== "string" || !/^\d{4}$/.test(orderId)) {
      throw new Error('"orderId" must be the four digits as the customer wrote them, or null');
    }
    // Grounded: a number the customer never wrote is the model's own.
    if (!message.includes(orderId)) throw new Error(`The message does not say ${orderId}. Use null when it names no order`);
    return new RefundRequest(reason, orderId);
  }
}
