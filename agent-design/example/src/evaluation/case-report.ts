import type { TestCase } from "./test-case.ts";

/** One run of a test case. */
export interface Trial {
  readonly passed: boolean;
  /** Why it failed: the checks by name, and the step where it broke when one can be named. */
  readonly why: readonly string[];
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

  get passRate(): number {
    return this.trials.filter(({ passed }) => passed).length / this.trials.length;
  }

  /** pass@k: the chance that one of k runs is good. For work where a person picks the best. */
  atLeastOnce(k: number): number {
    return 1 - (1 - this.passRate) ** k;
  }

  /** pass^k: the chance that k runs in a row are all good. For work where every customer must get it right. */
  everyTime(k: number): number {
    return this.passRate ** k;
  }

  /** What one good result costs, the failed runs paid along. Left out when none passed. */
  get tokensPerSuccess(): number | undefined {
    const good = this.trials.filter(({ passed }) => passed).length;
    return good === 0 ? undefined : this.trials.reduce((sum, { tokens = 0 }) => sum + tokens, 0) / good;
  }
}
