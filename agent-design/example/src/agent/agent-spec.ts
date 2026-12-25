import type { ToolOffer } from "./model.port.ts";
import type { Tool } from "./tool.ts";

/** Where an agent must stop. Every one is required: an agent without a limit is a bill without a limit. */
export interface AgentLimits {
  /** Model calls. */
  readonly turns: number;
  /** Input and output together. Looked at before each call, so a run can pass it by one call. */
  readonly tokens: number;
  /** Tool calls in one turn. Those past it are answered, not run. */
  readonly callsPerTurn: number;
  /** The same tool with the same input: the sign of an agent going round in circles. */
  readonly sameCall: number;
}

/** How an agent hands in its answer: a tool of its own, whose `parse` is the gate the answer must pass. */
export interface Submit<A> extends ToolOffer {
  readonly parse: (raw: unknown) => A;
}

/** One role: what it is, what it does not do, the few tools it has, how it answers, and where it stops. */
export interface AgentSpec<A> {
  readonly name: string;
  readonly instructions: string;
  readonly tools: readonly Tool[];
  readonly submit: Submit<A>;
  readonly limits: AgentLimits;
}
