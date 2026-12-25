/** A run was stopped by one of its limits. It is a result to handle (ask a person), not a crash. */
export class LimitReached extends Error {
  constructor(
    readonly limit: "steps" | "turns" | "tokens" | "same-call",
    readonly max: number,
    readonly where: string,
  ) {
    super(`${where} stopped: more than ${max} ${limit}`);
    this.name = "LimitReached";
  }
}
