import type { Usage } from "./usage.ts";

/** One tool call as an evaluator reads it: what was asked, and whether it worked. */
export interface ToolCallRecord {
  readonly tool: string;
  readonly input: unknown;
  readonly ok: boolean;
  /** What came back: the result, or the error the model was told. */
  readonly output: unknown;
}

/** What a step gets besides the state: the stop signal, and where it writes down what it did. */
export interface StepContext {
  readonly signal: AbortSignal;
  toolCalled(call: ToolCallRecord): void;
  modelCalled(usage: Usage): void;
}
