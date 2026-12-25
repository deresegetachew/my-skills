/** Named yes-or-no checks. Each name says what is true when it passes. */
export type Checks = Readonly<Record<string, boolean>>;

/** Rules about the way, only those that matter. Any other path to the right result is a good one. Steps and tools by name. */
export interface PathRules {
  readonly mustDo?: readonly string[];
  readonly mustNotDo?: readonly string[];
  /** The first must have happened before the second, where both happen. */
  readonly inOrder?: readonly (readonly [string, string])[];
  readonly maxSteps?: number;
  readonly maxTokens?: number;
}

/** One input with what a good run looks like. Two people who read it would agree on pass or fail. */
export interface TestCase<I, O> {
  readonly id: string;
  /** `regression`: works today and must go on working. `capability`: what the agent can't do reliably yet. */
  readonly suite: "regression" | "capability";
  readonly input: I;
  /** Checks of the END STATE (was the money given back?), never of what the agent says it did. At least one. */
  readonly outcome: (end: O) => Checks;
  readonly path?: PathRules;
  /** Yes-or-no questions for a judge about the text, for what code can't check. */
  readonly questions?: readonly string[];
}
