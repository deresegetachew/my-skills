import { IllegalTransition } from "./illegal-transition.ts";
import { LimitReached } from "./limit-reached.ts";
import type { RunRecord, StepRecord } from "./run-record.ts";
import { END, type End, type Step, type Workflow } from "./step.ts";
import { StepRecorder } from "./step-recorder.ts";

/** The state after a step, and the step to go on with: enough to continue the run in another process. */
export interface Snapshot<S, N extends string> {
  readonly step: N;
  readonly next: N | End;
  readonly state: Readonly<S>;
}

export interface RunOptions<S, N extends string> {
  readonly workflow: Workflow<S, N>;
  /** The first step, or a snapshot's `next` to go on where a run stopped. */
  readonly start: N;
  readonly state: S;
  /** No default: whoever starts a run decides how long it may go on. */
  readonly maxSteps: number;
  readonly signal: AbortSignal;
  /** Called after each step, before the next one starts: save the snapshot here. */
  readonly onStep?: (snapshot: Snapshot<S, N>) => void | Promise<void>;
}

/** Runs a workflow step by step until it ends, a limit is reached or it is told to stop. */
export class WorkflowRunner {
  async run<S extends object, N extends string>(
    options: RunOptions<S, N>,
  ): Promise<{ state: Readonly<S>; record: RunRecord }> {
    const { workflow, maxSteps, signal, onStep } = options;
    const steps: StepRecord[] = [];
    let state: Readonly<S> = Object.freeze({ ...options.state });
    let current: N | End = options.start;
    while (current !== END) {
      signal.throwIfAborted();
      if (steps.length >= maxSteps) throw new LimitReached("steps", maxSteps, "Workflow");
      const name: N = current;
      const recorder = new StepRecorder(name, signal);
      const changes = await workflow[name].run(state, recorder);
      steps.push(recorder.finish());
      state = Object.freeze({ ...state, ...changes });
      current = this.nextOf(name, workflow[name], state);
      await onStep?.({ step: name, next: current, state });
    }
    return { state, record: { steps } };
  }

  private nextOf<S, N extends string>(name: N, step: Step<S, N>, state: Readonly<S>): N | End {
    const { next } = step;
    if (typeof next === "string") return next;
    const { oneOf, choose } = next as Exclude<typeof next, string>;
    const picked = choose(state);
    if (!oneOf.includes(picked)) throw new IllegalTransition(name, picked, oneOf);
    return picked;
  }
}
