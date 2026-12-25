/** Answers one yes-or-no question about a text. `unknown` is allowed, so a judge need not guess. */
export interface Judge {
  ask(question: string, text: string, signal: AbortSignal): Promise<"yes" | "no" | "unknown">;
}
