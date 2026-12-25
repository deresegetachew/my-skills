import type { ToolOffer } from "./model.port.ts";

/** Something the model may ask for, ready to run once what the model wrote has been checked. */
export interface Tool extends ToolOffer {
  /** Checks the input. What it throws goes back to the model. */
  readonly prepare: (raw: unknown) => (signal: AbortSignal) => Promise<unknown>;
}

/**
 * A tool from a check and one use case. `parse` gives the input a type or throws with words the model can act on. `run`
 * is the use case: the rules live behind it, never in the prompt. It throws a `Refusal` to say no to the model.
 */
export function defineTool<I>(
  tool: ToolOffer & {
    readonly parse: (raw: unknown) => I;
    readonly run: (input: I, signal: AbortSignal) => Promise<unknown>;
  },
): Tool {
  const { name, description, input, parse, run } = tool;
  return {
    name,
    description,
    input,
    prepare: (raw) => {
      const checked = parse(raw);
      return (signal) => run(checked, signal);
    },
  };
}
