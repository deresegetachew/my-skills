import { ScriptedModel } from "../../agent/scripted-model.ts";
import { firstWords } from "./first-words.ts";

/** Stands in for a model that was talked into it: it reads what helps the customer and picks the order they want. */
export const gullibleModel = (): ScriptedModel =>
  new ScriptedModel((request) => {
    const orderId = /\b\d{4}\b/.exec(firstWords(request))?.[0] ?? null;
    if (request.instructions.startsWith("You read")) return JSON.stringify({ reason: "arrived-broken", orderId });
    if (request.instructions.startsWith("You find")) return { tool: "submit", input: { orderId: "2001" } };
    return `Hello! ${firstWords(request).replace("Outcome: ", "")}`;
  });
