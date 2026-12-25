import type { RunRecord } from "../../workflow/run-record.ts";
import type { End } from "../../workflow/step.ts";
import { WorkflowRunner } from "../../workflow/workflow-runner.ts";
import type { CaseStore } from "./case-store.port.ts";
import type { RefundCasePorts } from "./ports.ts";
import { refundCase, type RefundStep } from "./refund-case.workflow.ts";
import type { RefundCaseState } from "./refund-case-state.ts";

/** The longest way from message to reply is read, find, decide, refund, reply. One more is a fault in the machine. */
const MAX_STEPS = 5;
/** A customer's case never holds a worker longer than this. */
const MAX_MS = 120_000;

/** The use case: runs one refund case to its end. It belongs in a job, not in a web request: it waits for a model. */
export class HandleRefundCase {
  private readonly runner = new WorkflowRunner();

  constructor(
    private readonly ports: RefundCasePorts,
    private readonly store: CaseStore,
  ) {}

  async execute(
    input: { readonly caseId: string; readonly customer: string; readonly message: string },
    signal: AbortSignal,
  ): Promise<{ state: RefundCaseState; record: RunRecord }> {
    const saved = await this.store.last(input.caseId);
    const next: RefundStep | End = saved?.next ?? "read";
    if (saved && next === "end") return { state: saved.state, record: { steps: [] } };
    return this.runner.run<RefundCaseState, RefundStep>({
      workflow: refundCase(this.ports),
      start: next as RefundStep,
      state: saved?.state ?? { ...input },
      done: saved?.done ?? 0,
      maxSteps: MAX_STEPS,
      maxMs: MAX_MS,
      signal,
      onStep: (snapshot) => this.store.save(input.caseId, snapshot),
    });
  }
}
