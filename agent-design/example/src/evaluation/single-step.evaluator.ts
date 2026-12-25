import type { RunRecord, StepRecord } from "../workflow/run-record.ts";
import type { SingleStepResult } from "./results.ts";

/** Looks at one step: did each tool call have an input the tool took, and did it give something back? */
export class SingleStepEvaluator {
  evaluate({ step, toolCalls }: StepRecord): SingleStepResult {
    return {
      level: "single-step",
      step,
      toolInteraction: Object.fromEntries(toolCalls.map(({ tool, ok }, at) => [`call ${at + 1}, ${tool}, worked`, ok])),
    };
  }

  /** The first step where a call went wrong. One early mistake spoils the steps after it. */
  firstBroken(record: RunRecord): SingleStepResult | undefined {
    return record.steps
      .map((step) => this.evaluate(step))
      .find(({ toolInteraction }) => Object.values(toolInteraction).includes(false));
  }
}
