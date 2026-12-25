import type { RunRecord } from "../workflow/run-record.ts";
import { CaseReport, type Trial } from "./case-report.ts";
import type { FinalResponseEvaluator } from "./final-response.evaluator.ts";
import { failedChecks } from "./results.ts";
import { SingleStepEvaluator } from "./single-step.evaluator.ts";
import type { TestCase } from "./test-case.ts";
import { TrajectoryEvaluator } from "./trajectory.evaluator.ts";

/** What is evaluated: takes an input, gives its end state, the text a person reads, and the record of the run. */
export type Subject<I, O> = (
  input: I,
  signal: AbortSignal,
) => Promise<{ readonly end: O; readonly text: string; readonly record: RunRecord }>;

/** Runs every test case several times, each on a subject made new, and says what failed and where it broke. */
export class EvaluationSuite {
  private readonly path = new TrajectoryEvaluator();
  private readonly step = new SingleStepEvaluator();

  constructor(private readonly final: FinalResponseEvaluator) {}

  async run<I, O>(options: {
    readonly cases: readonly TestCase<I, O>[];
    readonly trials: number;
    /** Called for every single run, so nothing one run remembers reaches the next. */
    readonly fresh: () => Subject<I, O>;
    readonly signal: AbortSignal;
  }): Promise<readonly CaseReport[]> {
    if (options.cases.length === 0) throw new Error("There are no cases to run");
    const reports: CaseReport[] = [];
    for (const test of options.cases) {
      const trials: Trial[] = [];
      for (let n = 0; n < options.trials; n += 1) trials.push(await this.trial(test, options.fresh(), options.signal));
      reports.push(new CaseReport(test.id, test.suite, trials));
    }
    return reports;
  }

  /** The names of the regression cases below the bar. The test that runs in CI expects none: that is the gate. */
  static broken(reports: readonly CaseReport[], leastPassRate = 1): readonly string[] {
    return reports.filter(({ suite, passRate }) => suite === "regression" && passRate < leastPassRate).map(({ id }) => id);
  }

  private async trial<I, O>(test: TestCase<I, O>, subject: Subject<I, O>, signal: AbortSignal): Promise<Trial> {
    let run: Awaited<ReturnType<Subject<I, O>>>;
    try {
      run = await subject(test.input, signal);
    } catch (error) {
      signal.throwIfAborted();
      return { result: "failed", why: [`crashed: ${error instanceof Error ? error.message : String(error)}`] };
    }
    const path = this.path.evaluate(run.record, test.path);
    const final = await this.final.evaluate(test, run.end, run.text, signal);
    const failed = [...failedChecks(final), ...failedChecks(path)];
    const broken = failed.length > 0 ? this.step.firstBroken(run.record) : undefined;
    const open = (final.unanswered ?? []).map((question) => `not answered: ${question}`);
    return {
      result: failed.length > 0 ? "failed" : open.length > 0 ? "needs-a-person" : "passed",
      why: [...failed, ...(broken ? [`broke at step ${broken.step}: ${failedChecks(broken).join(", ")}`] : []), ...open],
      ...(path.system.tokens === undefined ? {} : { tokens: path.system.tokens }),
    };
  }
}
