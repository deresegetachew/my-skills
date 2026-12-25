import type { Choice, End, Workflow } from "./step.ts";

/** The machine as a Mermaid state diagram, drawn from the code, so the drawing in the docs cannot go stale. */
export function diagramOf<S, N extends string>(workflow: Workflow<S, N>, start: N): string {
  const node = (name: N | End): string => (name === "end" ? "[*]" : name);
  const lines = (Object.keys(workflow) as N[]).flatMap((name) => {
    const { next } = workflow[name];
    const targets = typeof next === "string" ? [next as N | End] : (next as Choice<S, N>).oneOf;
    return targets.map((target) => `  ${name} --> ${node(target)}`);
  });
  return ["stateDiagram-v2", `  [*] --> ${start}`, ...lines].join("\n");
}
