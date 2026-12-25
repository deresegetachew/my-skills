import { addUsage } from "./add-usage.ts";
import type { StepRecord } from "./run-record.ts";
import type { StepContext, ToolCallRecord } from "./step-context.ts";
import type { Usage } from "./usage.ts";

/** Writes down what one step does while it runs. */
export class StepRecorder implements StepContext {
  private readonly started = performance.now();
  private readonly toolCalls: ToolCallRecord[] = [];
  private modelCalls = 0;
  private usage: Usage | undefined;

  constructor(
    private readonly step: string,
    readonly signal: AbortSignal,
  ) {}

  toolCalled(call: ToolCallRecord): void {
    this.toolCalls.push(call);
  }

  modelCalled(usage: Usage): void {
    this.modelCalls += 1;
    this.usage = this.usage ? addUsage(this.usage, usage) : usage;
  }

  finish(): StepRecord {
    return {
      step: this.step,
      ms: performance.now() - this.started,
      toolCalls: [...this.toolCalls],
      modelCalls: this.modelCalls,
      ...(this.usage ? { usage: this.usage } : {}),
    };
  }
}
