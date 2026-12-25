import { describe, expect, test } from "bun:test";
import { diagramOf } from "./diagram-of.ts";
import { IllegalTransition } from "./illegal-transition.ts";
import { LimitReached } from "./limit-reached.ts";
import { END, type Workflow } from "./step.ts";
import { type Snapshot, WorkflowRunner } from "./workflow-runner.ts";

interface Count {
  readonly n: number;
  readonly seen?: string;
}
type Name = "add" | "check";

const upTo = (max: number): Workflow<Count, Name> => ({
  add: { run: ({ n }) => ({ n: n + 1 }), next: "check" },
  check: { run: () => ({ seen: "yes" }), next: { oneOf: ["add", END], choose: ({ n }) => (n < max ? "add" : END) } },
});
const run = (workflow: Workflow<Count, Name>, more: Partial<Parameters<WorkflowRunner["run"]>[0]> = {}) =>
  new WorkflowRunner().run<Count, Name>({
    workflow,
    start: "add",
    state: { n: 0 },
    maxSteps: 10,
    maxMs: 1_000,
    signal: new AbortController().signal,
    ...(more as object),
  });

describe("a workflow", () => {
  test("runs step by step, merges what each changes and writes down the way", async () => {
    const { state, record } = await run(upTo(2));
    expect(state).toEqual({ n: 2, seen: "yes" });
    expect(record.steps.map(({ step }) => step)).toEqual(["add", "check", "add", "check"]);
    expect(record.steps[0]).not.toHaveProperty("usage"); // no model was called: left out, not 0
  });

  test("never changes the state it was given", async () => {
    const given = Object.freeze({ n: 0 });
    await run(upTo(1), { state: given });
    expect(given).toEqual({ n: 0 });
    const cheat: Workflow<{ n: number }, "only"> = { only: { run: (s) => { (s as { n: number }).n = 9; return {}; }, next: END } };
    const cheating = new WorkflowRunner().run({ workflow: cheat, start: "only", state: { n: 0 }, maxSteps: 1, maxMs: 100, signal: new AbortController().signal });
    await expect(cheating).rejects.toThrow(TypeError);
  });

  test("stops at its limit, whatever its steps say", async () => {
    await expect(run(upTo(1_000))).rejects.toThrow(new LimitReached("steps", "Workflow", 10));
  });

  test("refuses a step that was not declared, so the drawing is always true", async () => {
    const wrong = { ...upTo(1), check: { run: () => ({}), next: { oneOf: [END], choose: () => "add" as const } } } as Workflow<Count, Name>;
    await expect(run(wrong)).rejects.toThrow(IllegalTransition);
    expect(diagramOf(upTo(1), "add")).toBe("stateDiagram-v2\n  [*] --> add\n  add --> check\n  check --> add\n  check --> [*]");
  });

  test("goes on from a saved step in another process", async () => {
    const saved: Snapshot<Count, Name>[] = [];
    const stop = new AbortController();
    const first = run(upTo(3), { signal: stop.signal, onStep: (s: Snapshot<Count, Name>) => { saved.push(s); if (saved.length === 3) stop.abort(); } } as never);
    await expect(first).rejects.toThrow();
    const last = saved.at(-1);
    expect(last).toEqual({ done: 3, step: "add", next: "check", state: { n: 2, seen: "yes" } });
    const rest = await run(upTo(3), { start: last?.next, state: last?.state, done: last?.done } as never);
    expect(rest.state.n).toBe(3);
    expect(rest.record.steps.map(({ step }) => step)).toEqual(["check", "add", "check"]);
    const spent = run(upTo(3), { start: "check", state: { n: 2 }, done: 10 } as never);
    await expect(spent).rejects.toThrow(LimitReached); // the limit is the run's, not each process's
  });

  test("is stopped by its time, in the middle of a step that waits", async () => {
    const slow: Workflow<Count, "wait"> = {
      wait: { run: (_state, { signal }) => new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason))), next: END },
    };
    const options = { workflow: slow, start: "wait" as const, state: { n: 0 }, maxSteps: 1, maxMs: 20, signal: new AbortController().signal };
    await expect(new WorkflowRunner().run(options)).rejects.toThrow("timed out");
  });
});
