import type { StepContext } from "./step-context.ts";

/** The state after which a workflow stops. */
export const END = "end";
export type End = typeof END;

/** The next step read from the state. `oneOf` names every step it may pick, so the machine can be checked and drawn. */
export interface Choice<S, N extends string> {
  readonly oneOf: readonly (N | End)[];
  readonly choose: (state: Readonly<S>) => N | End;
}

/** One named step: what it does, and what comes after it. */
export interface Step<S, N extends string> {
  /** Reads the state and returns only the fields it changes. It never edits the state it was given. */
  readonly run: (state: Readonly<S>, context: StepContext) => Partial<S> | Promise<Partial<S>>;
  readonly next: N | End | Choice<S, N>;
}

/** Every step by name. The compiler refuses a `next` that names no step. */
export type Workflow<S, N extends string> = Readonly<Record<N, Step<S, N>>>;
