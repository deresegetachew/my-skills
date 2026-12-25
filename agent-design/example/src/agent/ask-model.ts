import { LimitReached } from "../workflow/limit-reached.ts";
import type { StepContext } from "../workflow/step-context.ts";
import type { Message, Model } from "./model.port.ts";

/** What a model step asks for, and the gate its answer must pass. */
export interface Ask<A> {
  readonly name: string;
  readonly instructions: string;
  readonly task: string;
  /** Checks the answer and gives it a type, or throws with words the model can act on. Pure: it calls nothing. */
  readonly gate: (text: string) => A;
  /** Model calls, the first included. */
  readonly attempts: number;
}

/**
 * One model call with a gate: read a text, write a text. A refused answer goes back with the reason, a few times. After
 * the last one it is a `LimitReached`: the step that asked must have a way to go on without the model.
 */
export async function askModel<A>(model: Model, ask: Ask<A>, context: StepContext): Promise<A> {
  const messages: Message[] = [{ role: "user", text: ask.task }];
  for (let attempt = 1; attempt <= ask.attempts; attempt += 1) {
    const reply = await model.reply({ instructions: ask.instructions, messages: [...messages], tools: [] }, context.signal);
    context.modelCalled(reply.usage);
    if (!reply.complete) throw new LimitReached("answer-length", ask.name);
    try {
      return ask.gate(reply.text);
    } catch (error) {
      const said = error instanceof Error ? error.message : String(error);
      messages.push({ role: "assistant", text: reply.text, toolCalls: [] }, { role: "user", text: `Not accepted: ${said}` });
    }
  }
  throw new LimitReached("attempts", ask.name, ask.attempts);
}
