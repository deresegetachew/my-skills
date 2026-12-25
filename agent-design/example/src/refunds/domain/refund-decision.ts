import type { Money } from "./money.ts";

/** What the policy says about a request: one of three, each with only the fields that belong to it. */
export type RefundDecision =
  | { readonly kind: "refund"; readonly amount: Money }
  | { readonly kind: "refuse"; readonly why: string }
  | { readonly kind: "ask-a-person"; readonly why: string };
