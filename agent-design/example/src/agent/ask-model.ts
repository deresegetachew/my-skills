import type { StepContext } from "../workflow/step-context.ts";
import type { Message, Model } from "./model.port.ts";

/** What a model step asks for, and the gate its answer must pass. */
export interface Ask<A> {
  readonly instructions: string;
  readonly task: string;
  /** Checks the answer and gives it a type, or throws with words the model can act on. */
  readonly gate: (text: string) => A;
  /** Model calls, the first included. */
  readonly attempts: number;
}

/** One model call with a gate: read a text, write a text. A refused answer goes back with the reason, a few times. */
export async function askModel<A>(model: Model, ask: Ask<A>, context: StepContext): Promise<A> {
  const messages: Message[] = [{ role: "user", text: ask.task }];
  let refused: unknown;
  for (let attempt = 1; attempt <= ask.attempts; attempt += 1) {
    const reply = await model.reply({ instructions: ask.instructions, messages: [...messages], tools: [] }, context.signal);
    context.modelCalled(reply.usage);
    try {
      return ask.gate(reply.text);
    } catch (error) {
      refused = error;
      const said = error instanceof Error ? error.message : String(error);
      messages.push({ role: "assistant", text: reply.text, toolCalls: [] }, { role: "user", text: `Not accepted: ${said}` });
    }
  }
  throw new Error(`No accepted answer in ${ask.attempts} attempts`, { cause: refused });
}
