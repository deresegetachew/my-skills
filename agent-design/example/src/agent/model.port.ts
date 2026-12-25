import type { Usage } from "../workflow/usage.ts";

/** A tool as the model sees it: a name, when to use it, and the shape of its input (JSON schema). */
export interface ToolOffer {
  readonly name: string;
  readonly description: string;
  readonly input: Readonly<Record<string, unknown>>;
}

export interface ToolCall {
  readonly id: string;
  readonly tool: string;
  readonly input: unknown;
}

export type Message =
  | { readonly role: "user"; readonly text: string }
  | { readonly role: "assistant"; readonly text: string; readonly toolCalls: readonly ToolCall[] }
  | { readonly role: "tool"; readonly callId: string; readonly text: string };

export interface ModelRequest {
  readonly instructions: string;
  readonly messages: readonly Message[];
  readonly tools: readonly ToolOffer[];
}

export interface ModelReply {
  readonly text: string;
  readonly toolCalls: readonly ToolCall[];
  /** False when the answer was cut off at its longest: a tool call in it may be half a call, so nothing of it is used. */
  readonly complete: boolean;
  readonly usage: Usage;
}

/**
 * The port to a language model. No provider's type stands here: an adapter translates, and it owns the timeout, the
 * one retry layer and the breaker. The signal is the caller's stop: an adapter must end its request on it.
 */
export interface Model {
  reply(request: ModelRequest, signal: AbortSignal): Promise<ModelReply>;
}
