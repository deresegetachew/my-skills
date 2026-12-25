import type { Checks } from "./test-case.ts";

// One result per level, in the same groups: task completion, quality, tool interaction, system. A level has only the
// groups it can see. What it can't see is left out, never guessed: a guessed `true` would count as a pass.

/** The result alone. It decides, but it can't say why. */
export interface FinalResponseResult {
  readonly level: "final-response";
  readonly taskCompletion: Checks;
  /** Left out when no question was answered. */
  readonly quality?: Checks;
  /** Questions nobody answered (the judge did not know, or there was none): the run is not passed until a person has looked. */
  readonly unanswered?: readonly string[];
}

/** The whole path: what was called, in what order where that matters, and what it cost. */
export interface TrajectoryResult {
  readonly level: "trajectory";
  readonly taskCompletion: Checks;
  readonly toolInteraction: Checks;
  readonly system: {
    readonly steps: number;
    readonly modelCalls: number;
    readonly ms: number;
    /** Left out when no model was called. */
    readonly tokens?: number;
  };
}

/** One step. Used to find where a failed run broke. */
export interface SingleStepResult {
  readonly level: "single-step";
  readonly step: string;
  readonly toolInteraction: Checks;
}

export type EvaluationResult = FinalResponseResult | TrajectoryResult | SingleStepResult;

const GROUPS = ["taskCompletion", "quality", "toolInteraction"] as const;

/** The names of the checks that failed, with their group: `toolInteraction: does refund`. */
export const failedChecks = (result: EvaluationResult): string[] =>
  GROUPS.flatMap((group) => {
    const checks = (result as Partial<Record<(typeof GROUPS)[number], Checks>>)[group] ?? {};
    return Object.entries(checks).flatMap(([name, passed]) => (passed ? [] : [`${group}: ${name}`]));
  });
