import type { RunRecord } from "../../workflow/run-record.ts";
import { WorkflowRunner } from "../../workflow/workflow-runner.ts";
import { CaseMovedOn } from "./case-moved-on.ts";
import type { CaseStore, RefundSnapshot } from "./case-store.port.ts";
import type { RefundCasePorts } from "./ports.ts";
import { refundCase, type RefundStep } from "./refund-case.workflow.ts";
import { type RefundCaseState, STATE_VERSION } from "./refund-case-state.ts";

/** The longest way from message to reply is read, find, decide, refund, reply. One more is a fault in the machine. */
const MAX_STEPS = 5;
/** One try never holds a worker longer than this. The job queue caps the tries, and gives the last one to a person. */
const MAX_MS = 120_000;

/** How it went. For the queue each of these is a finished job; only a thrown error is worth another try. */
export type CaseResult =
  | { readonly outcome: "done"; readonly state: RefundCaseState; readonly record: RunRecord }
  /** Another worker has gone further with this case. */
  | { readonly outcome: "left-to-another-worker" }
  /** It was saved by another version of this code, half way: a person finishes it. */
  | { readonly outcome: "left-to-a-person" };

/** The use case: runs one refund case to its end. It belongs in a job, not in a web request: it waits for a model. */
export class HandleRefundCase {
  private readonly runner = new WorkflowRunner();

  constructor(
    private readonly ports: RefundCasePorts,
    private readonly store: CaseStore,
  ) {}

  async execute(
    { caseId, customer, message }: { readonly caseId: string; readonly customer: string; readonly message: string },
    signal: AbortSignal,
  ): Promise<CaseResult> {
    const saved = await this.store.last(caseId);
    if (saved && saved.version !== STATE_VERSION) {
      await this.ports.people.handOver(caseId, "it was begun by another version of the refund desk");
      return { outcome: "left-to-a-person" };
    }
    try {
      // Field by field: nothing else a job carries may slip into the state.
      return await this.runFrom(saved, { caseId, customer, message }, signal);
    } catch (error) {
      if (error instanceof CaseMovedOn) return { outcome: "left-to-another-worker" };
      throw error;
    }
  }

  private async runFrom(saved: RefundSnapshot | undefined, fresh: RefundCaseState, signal: AbortSignal): Promise<CaseResult> {
    if (saved?.next === "end") return { outcome: "done", state: saved.state, record: { steps: [] } };
    const { state, record } = await this.runner.run<RefundCaseState, RefundStep>({
      workflow: refundCase(this.ports),
      start: saved?.next ?? "read",
      state: saved?.state ?? fresh,
      done: saved?.done ?? 0,
      maxSteps: MAX_STEPS,
      maxMs: MAX_MS,
      signal,
      onStep: (snapshot) => this.store.save(fresh.caseId, { ...snapshot, version: STATE_VERSION }),
    });
    return { outcome: "done", state, record };
  }
}
