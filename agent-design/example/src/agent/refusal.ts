/**
 * A tool says no, in words the model can act on ("this customer has no order 9999"). Any other error a tool throws is a
 * fault of ours (a database that is down): it ends the step and is never shown to the model.
 */
export class Refusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Refusal";
  }
}
