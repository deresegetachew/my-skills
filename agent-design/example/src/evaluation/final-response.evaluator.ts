import type { Judge } from "./judge.port.ts";
import type { FinalResponseResult } from "./results.ts";
import type { TestCase } from "./test-case.ts";

/** Looks at the result only. Code checks the end state; a judge answers what code can't. */
export class FinalResponseEvaluator {
  constructor(private readonly judge?: Judge) {}

  async evaluate<I, O>(test: TestCase<I, O>, end: O, text: string, signal: AbortSignal): Promise<FinalResponseResult> {
    const taskCompletion = test.outcome(end);
    if (Object.keys(taskCompletion).length === 0) throw new Error(`Test case ${test.id} checks nothing`);
    const quality: Record<string, boolean> = {};
    const unanswered: string[] = [];
    for (const question of test.questions ?? []) {
      const answer = this.judge ? await this.judge.ask(question, text, signal) : "unknown";
      if (answer === "unknown") unanswered.push(question);
      else quality[question] = answer === "yes";
    }
    return {
      level: "final-response",
      taskCompletion,
      ...(Object.keys(quality).length > 0 ? { quality } : {}),
      ...(unanswered.length > 0 ? { unanswered } : {}),
    };
  }
}
