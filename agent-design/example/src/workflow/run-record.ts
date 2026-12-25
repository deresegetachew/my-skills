import type { Usage } from "./usage.ts";
import type { ToolCallRecord } from "./step-context.ts";

/** What one step did. */
export interface StepRecord {
  readonly step: string;
  readonly ms: number;
  readonly toolCalls: readonly ToolCallRecord[];
  readonly modelCalls: number;
  /** Left out when no model was called: a 0 would claim it was measured. */
  readonly usage?: Usage;
}

/** What a run looks like from outside: the steps in order. The runner writes it; evaluations only read it. */
export interface RunRecord {
  readonly steps: readonly StepRecord[];
}
