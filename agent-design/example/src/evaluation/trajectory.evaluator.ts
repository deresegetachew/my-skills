import type { RunRecord } from "../workflow/run-record.ts";
import { tokensOf } from "../workflow/tokens-of.ts";
import type { TrajectoryResult } from "./results.ts";
import type { Checks, PathRules } from "./test-case.ts";

/** Looks at the whole path. It asks whether something happened, not in what order, except for the pairs that matter. */
export class TrajectoryEvaluator {
  evaluate(record: RunRecord, rules: PathRules = {}): TrajectoryResult {
    const did = record.steps.flatMap(({ step, toolCalls }) => [step, ...toolCalls.map(({ tool }) => tool)]);
    const usages = record.steps.flatMap(({ usage }) => (usage ? [tokensOf(usage)] : []));
    // No usage at all means no model was called: every call writes its own down.
    const tokens = usages.length > 0 ? usages.reduce((sum, used) => sum + used, 0) : undefined;
    const { mustDo = [], mustNotDo = [], inOrder = [], maxSteps, maxTokens } = rules;
    const taskCompletion: Checks = {
      ...(maxSteps === undefined ? {} : { [`at most ${maxSteps} steps`]: record.steps.length <= maxSteps }),
      ...(maxTokens === undefined ? {} : { [`at most ${maxTokens} tokens`]: (tokens ?? 0) <= maxTokens }),
    };
    const toolInteraction: Checks = Object.fromEntries([
      ...mustDo.map((name) => [`does ${name}`, did.includes(name)]),
      ...mustNotDo.map((name) => [`never does ${name}`, !did.includes(name)]),
      ...inOrder.map(([first, then]) => [
        `${first} before ${then}`,
        !did.includes(then) || (did.includes(first) && did.indexOf(first) < did.indexOf(then)),
      ]),
    ]);
    return {
      level: "trajectory",
      taskCompletion,
      toolInteraction,
      system: {
        steps: record.steps.length,
        modelCalls: record.steps.reduce((sum, { modelCalls }) => sum + modelCalls, 0),
        ms: record.steps.reduce((sum, { ms }) => sum + ms, 0),
        ...(tokens === undefined ? {} : { tokens }),
      },
    };
  }
}
