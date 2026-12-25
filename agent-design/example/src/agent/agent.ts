import { LimitReached } from "../workflow/limit-reached.ts";
import type { StepContext } from "../workflow/step-context.ts";
import { addUsage, NO_USAGE, tokensOf, type Usage } from "../workflow/usage.ts";
import type { AgentSpec } from "./agent-spec.ts";
import type { Message, Model, ToolCall } from "./model.port.ts";

/** What the model is told when it answers in words instead of handing in its answer. */
const USE_SUBMIT = "Hand in your answer with the submit tool, or use one of the other tools.";

/**
 * The tool loop: the model picks a tool, code runs it, the model reads the result, until it hands in an answer that
 * passes the gate. Used as ONE step of a workflow, for the part whose path depends on what is found on the way.
 * What the model gets wrong (an unknown tool, a bad input, a refused answer) goes back to it as a message.
 * What it may not do is not its choice: the limits stop the run, and each tool checks for itself.
 */
export class Agent<A> {
  constructor(
    private readonly model: Model,
    private readonly spec: AgentSpec<A>,
  ) {}

  async run(task: string, context: StepContext): Promise<A> {
    const { limits, name, instructions, tools, submit } = this.spec;
    const offered = [...tools, submit].map(({ name, description, input }) => ({ name, description, input }));
    const messages: Message[] = [{ role: "user", text: task }];
    const seen = new Map<string, number>();
    let used: Usage = NO_USAGE;
    for (let turn = 1; turn <= limits.turns; turn += 1) {
      context.signal.throwIfAborted();
      if (tokensOf(used) >= limits.tokens) throw new LimitReached("tokens", limits.tokens, name);
      const reply = await this.model.reply({ instructions, messages: [...messages], tools: offered }, context.signal);
      used = addUsage(used, reply.usage);
      context.modelCalled(reply.usage);
      messages.push({ role: "assistant", text: reply.text, toolCalls: reply.toolCalls });
      if (reply.toolCalls.length === 0) messages.push({ role: "user", text: USE_SUBMIT });
      for (const call of reply.toolCalls) {
        this.countSame(call, seen);
        const outcome = await this.answer(call, context);
        if ("submitted" in outcome) return outcome.submitted;
        messages.push({ role: "tool", callId: call.id, text: outcome.text });
      }
    }
    throw new LimitReached("turns", limits.turns, name);
  }

  private countSame(call: ToolCall, seen: Map<string, number>): void {
    const key = `${call.tool} ${JSON.stringify(call.input)}`;
    const times = (seen.get(key) ?? 0) + 1;
    seen.set(key, times);
    if (times > this.spec.limits.sameCall) throw new LimitReached("same-call", this.spec.limits.sameCall, this.spec.name);
  }

  private async answer(call: ToolCall, context: StepContext): Promise<{ submitted: A } | { text: string }> {
    const { tool: name, input } = call;
    try {
      if (name === this.spec.submit.name) {
        const submitted = this.spec.submit.parse(input);
        context.toolCalled({ tool: name, input, ok: true, output: submitted });
        return { submitted };
      }
      const tool = this.spec.tools.find((t) => t.name === name);
      if (!tool) throw new Error(`There is no tool "${name}"`);
      const output = await tool.run(input, context.signal);
      context.toolCalled({ tool: name, input, ok: true, output });
      return { text: JSON.stringify(output) };
    } catch (error) {
      context.signal.throwIfAborted();
      const said = error instanceof Error ? error.message : String(error);
      context.toolCalled({ tool: name, input, ok: false, output: said });
      return { text: `Error: ${said}` };
    }
  }
}
