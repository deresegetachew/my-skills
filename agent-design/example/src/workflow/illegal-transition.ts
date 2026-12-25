/** A step picked a next step it had not declared. The drawing of the machine would be wrong, so the run stops. */
export class IllegalTransition extends Error {
  constructor(readonly from: string, readonly to: string, allowed: readonly string[]) {
    super(`Step "${from}" may go to ${allowed.join(", ")}, not to "${to}"`);
    this.name = "IllegalTransition";
  }
}
