import type { ToolOffer } from "./model.port.ts";

/**
 * Something the model may ask for. `parse` turns what the model wrote into a checked input or throws with words the
 * model can act on; `run` is one use case of the application. The rules live behind `run`, never in the prompt.
 */
export interface Tool<I = unknown> extends ToolOffer {
  readonly parse: (raw: unknown) => I;
  readonly run: (input: I, signal: AbortSignal) => Promise<unknown>;
}

/** Keeps a tool's input type while it is written, and hides it where tools of many kinds stand in one list. */
export function defineTool<I>(tool: Tool<I>): Tool {
  return { ...tool, run: (input, signal) => tool.run(tool.parse(input), signal) };
}
