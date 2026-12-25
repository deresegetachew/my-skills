import type { Snapshot } from "../../workflow/workflow-runner.ts";
import type { RefundStep } from "./refund-case.workflow.ts";
import type { RefundCaseState } from "./refund-case-state.ts";

/** A saved step, with the version of the code's state that wrote it. */
export interface RefundSnapshot extends Snapshot<RefundCaseState, RefundStep> {
  readonly version: number;
}

/** Where a case's state is kept between steps, so a restarted worker goes on instead of starting over. */
export interface CaseStore {
  last(caseId: string): Promise<RefundSnapshot | undefined>;
  /**
   * Saves a step, or throws `CaseMovedOn` when the store already has this step or a later one: another worker is on the
   * case, and an older state must not take the place of a newer one. Checked and written in one statement.
   */
  save(caseId: string, snapshot: RefundSnapshot): Promise<void>;
}
