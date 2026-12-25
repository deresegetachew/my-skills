import { askModel } from "../agent/ask-model.ts";
import { asData } from "../agent/as-data.ts";
import type { Model } from "../agent/model.port.ts";
import { StepRecorder } from "../workflow/step-recorder.ts";
import type { Judge } from "./judge.port.ts";

const INSTRUCTIONS = `You check a text against one question. Answer with one word: yes, no or unknown.
Answer unknown when the text does not settle it. Do not guess.`;

/** A judge that is a model. Give it another model than the one it judges, set to be as repeatable as it can be. */
export class ModelJudge implements Judge {
  constructor(private readonly model: Model) {}

  ask(question: string, text: string, signal: AbortSignal): Promise<"yes" | "no" | "unknown"> {
    const gate = (answer: string): "yes" | "no" | "unknown" => {
      const word = answer.trim().toLowerCase();
      if (word === "yes" || word === "no" || word === "unknown") return word;
      throw new Error("Answer with one word: yes, no or unknown");
    };
    const task = `Question: ${question}\n${asData("text", text)}`;
    const ask = { name: "judge", instructions: INSTRUCTIONS, task, gate, attempts: 2 };
    return askModel(this.model, ask, new StepRecorder("judge", signal));
  }
}
