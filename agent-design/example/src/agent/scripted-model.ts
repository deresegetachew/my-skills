import type { Model, ModelReply, ModelRequest } from "./model.port.ts";

const USAGE = { input: 100, output: 20 };

/** What a scripted model says: words, or one tool call. */
export type Line = string | { readonly tool: string; readonly input: unknown };

/** A model that answers from a script: tests of the machine, the loop and the evaluators need no key and no money. */
export class ScriptedModel implements Model {
  readonly requests: ModelRequest[] = [];

  constructor(private readonly script: (request: ModelRequest, call: number) => Line) {}

  /** Says these lines, one a call. */
  static saying(...lines: readonly Line[]): ScriptedModel {
    return new ScriptedModel((_request, call) => {
      const line = lines[call];
      if (line === undefined) throw new Error(`The script has ${lines.length} lines, call ${call + 1} has none`);
      return line;
    });
  }

  async reply(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
    signal.throwIfAborted();
    const line = this.script(request, this.requests.length);
    this.requests.push(request);
    if (typeof line === "string") return { text: line, toolCalls: [], complete: true, usage: USAGE };
    return { text: "", toolCalls: [{ id: `call-${this.requests.length}`, ...line }], complete: true, usage: USAGE };
  }
}
