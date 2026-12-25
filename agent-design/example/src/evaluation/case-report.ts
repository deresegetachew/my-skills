import type { TestCase } from "./test-case.ts";

/** One run of a test case. `needs-a-person`: nothing failed, but a question was not answered. That is not a pass. */
export interface Trial {
  readonly result: "passed" | "failed" | "needs-a-person";
  /** The checks that failed, the step where it broke when one can be named, the questions left open. */
  readonly why: readonly string[];
  /** Left out when it is not known what the run cost: it crashed, or called no model. */
  readonly tokens?: number;
}

/** A test case over all its trials. One run that passes proves little, because runs differ. */
export class CaseReport {
  constructor(
    readonly id: string,
    readonly suite: TestCase<unknown, unknown>["suite"],
    readonly trials: readonly Trial[],
  ) {
    if (trials.length === 0) throw new Error(`${id} was never run`);
  }

  /** The share of trials that passed. An estimate: from three trials a rough one. */
  get passRate(): number {
    return this.passed / this.trials.length;
  }

  /** pass@k: the chance that one of k runs is good, as far as these trials tell. For work where a person picks the best. */
  atLeastOnce(k: number): number {
    return 1 - (1 - this.passRate) ** k;
  }

  /** pass^k: the chance that k runs in a row are all good. For work where every customer must get it right. */
  everyTime(k: number): number {
    return this.passRate ** k;
  }

  /** What one good result costs, the other runs paid along. Left out when none passed or a cost is not known. */
  get tokensPerSuccess(): number | undefined {
    if (this.passed === 0 || this.trials.some(({ tokens }) => tokens === undefined)) return undefined;
    return this.trials.reduce((sum, { tokens = 0 }) => sum + tokens, 0) / this.passed;
  }

  private get passed(): number {
    return this.trials.filter(({ result }) => result === "passed").length;
  }
}
