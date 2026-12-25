/** A tool broke, through no fault of the model (a database that is down). Carries what happened out of the loop. */
export class ToolFault extends Error {
  constructor(override readonly cause: unknown) {
    super("A tool failed");
    this.name = "ToolFault";
  }
}
