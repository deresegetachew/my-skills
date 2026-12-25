import { addUsage } from "../workflow/add-usage.ts";
import { LimitReached } from "../workflow/limit-reached.ts";
import type { StepContext } from "../workflow/step-context.ts";
import { tokensOf } from "../workflow/tokens-of.ts";
import type { Usage } from "../workflow/usage.ts";
import type { AgentSpec } from "./agent-spec.ts";
import { asData } from "./as-data.ts";
import type { Message, Model, ToolCall } from "./model.port.ts";
import { Refusal } from "./refusal.ts";
import { ToolFault } from "./tool-fault.ts";

/** What the model is told when it answers in words instead of handing in its answer. */
const USE_SUBMIT = "Hand in your answer with the submit tool, or use one of the other tools.";

type Outcome<A> = { readonly submitted: A } | { readonly text: string };

/**
 * The tool loop: the model picks a tool, code runs it, the model reads the result, until it hands in an answer that
 * passes the gate. Used as ONE step of a workflow, for the part whose path depends on what is found on the way.
 * What the model gets wrong (an unknown tool, a bad input, a refused answer) goes back to it as a message. A fault of
 * ours ends the step. The limits stop the run whatever the model wants, and each tool checks for itself.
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
    let used: Usage = { input: 0, output: 0 };
    for (let turn = 1; turn <= limits.turns; turn += 1) {
      context.signal.throwIfAborted();
      if (tokensOf(used) >= limits.tokens) throw new LimitReached("tokens", name, limits.tokens);
      const reply = await this.model.reply({ instructions, messages: [...messages], tools: offered }, context.signal);
      used = addUsage(used, reply.usage);
      context.modelCalled(reply.usage);
      if (!reply.complete) throw new LimitReached("answer-length", name);
      messages.push({ role: "assistant", text: reply.text, toolCalls: reply.toolCalls });
      if (reply.toolCalls.length === 0) messages.push({ role: "user", text: USE_SUBMIT });
      for (const [at, call] of reply.toolCalls.entries()) {
        const outcome = at < limits.callsPerTurn ? await this.answer(call, seen, context) : this.tooMany();
        if ("submitted" in outcome) return outcome.submitted;
        messages.push({ role: "tool", callId: call.id, text: outcome.text });
      }
    }
    throw new LimitReached("turns", name, limits.turns);
  }

  /** Every call needs an answer, also the one that is not run. */
  private tooMany(): Outcome<A> {
    return { text: `Not run: at most ${this.spec.limits.callsPerTurn} calls in one turn. Ask again in the next.` };
  }

  private async answer(call: ToolCall, seen: Map<string, number>, context: StepContext): Promise<Outcome<A>> {
    this.countSame(call, seen);
    const { tool, input } = call;
    try {
      if (tool === this.spec.submit.name) {
        const submitted = this.spec.submit.parse(input);
        context.toolCalled({ tool, input, ok: true, output: submitted });
        return { submitted };
      }
      const output = await this.prepared(call)(context.signal);
      context.toolCalled({ tool, input, ok: true, output });
      // What a tool found was written by someone: it is data too.
      return { text: asData("result", JSON.stringify(output)) };
    } catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof ToolFault) throw error.cause;
      const said = error instanceof Error ? error.message : String(error);
      context.toolCalled({ tool, input, ok: false, output: said });
      return { text: `Error: ${said}` };
    }
  }

  /** The tool's run with its input checked. What `run` throws, other than a refusal, is marked as a fault of ours. */
  private prepared({ tool: name, input }: ToolCall): (signal: AbortSignal) => Promise<unknown> {
    const tool = this.spec.tools.find((t) => t.name === name);
    if (!tool) throw new Refusal(`There is no tool "${name}"`);
    const run = tool.prepare(input);
    return (signal) =>
      run(signal).catch((error: unknown) => {
        throw error instanceof Refusal ? error : new ToolFault(error);
      });
  }

  private countSame({ tool, input }: ToolCall, seen: Map<string, number>): void {
    const { sameCall } = this.spec.limits;
    const key = `${tool} ${JSON.stringify(input)}`;
    const times = (seen.get(key) ?? 0) + 1;
    seen.set(key, times);
    if (times > sameCall) throw new LimitReached("same-call", this.spec.name, sameCall);
  }
}
