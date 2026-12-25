/** Which limit stopped a run. `answer-length`: the model's answer was cut off, so nothing in it can be trusted. */
export type Limit = "steps" | "turns" | "tokens" | "same-call" | "attempts" | "answer-length";

/** A run was stopped by one of its limits. It is an outcome with a next step (ask a person), not a crash. */
export class LimitReached extends Error {
  constructor(
    readonly limit: Limit,
    readonly where: string,
    max?: number,
  ) {
    super(`${where} stopped at its limit of ${limit}${max === undefined ? "" : ` (${max})`}`);
    this.name = "LimitReached";
  }
}
