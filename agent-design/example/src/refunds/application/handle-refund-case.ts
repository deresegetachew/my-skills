import type { RunRecord } from "../../workflow/run-record.ts";
import type { End } from "../../workflow/step.ts";
import { WorkflowRunner, type Snapshot } from "../../workflow/workflow-runner.ts";
import type { RefundCasePorts } from "./ports.ts";
import { refundCase, type RefundStep } from "./refund-case.workflow.ts";
import type { RefundCaseState } from "./refund-case-state.ts";

/** The path from message to reply is at most five steps long; one more is a fault in the machine. */
const MAX_STEPS = 6;

/** Where a case's state is kept between steps, so a restarted worker goes on instead of starting over. */
export interface CaseStore {
  last(caseId: string): Promise<Snapshot<RefundCaseState, RefundStep> | undefined>;
  save(caseId: string, snapshot: Snapshot<RefundCaseState, RefundStep>): Promise<void>;
}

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
      maxSteps: MAX_STEPS,
      signal,
      onStep: (snapshot) => this.store.save(input.caseId, snapshot),
    });
  }
}
