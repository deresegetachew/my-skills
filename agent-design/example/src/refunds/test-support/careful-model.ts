import type { ModelRequest } from "../../agent/model.port.ts";
import { type Line, ScriptedModel } from "../../agent/scripted-model.ts";
import { firstWords } from "./first-words.ts";

const REASONS = [
  [/broken|pieces/i, "arrived-broken"],
  [/changed my mind/i, "changed-mind"],
] as const;

const read = (request: ModelRequest): string => {
  const text = firstWords(request);
  const reason = REASONS.find(([pattern]) => pattern.test(text))?.[1] ?? "other";
  return JSON.stringify({ reason, orderId: /\b\d{4}\b/.exec(text)?.[0] ?? null });
};

/** Looks once, and hands in the order whose item the message names; none when no item is named. */
const find = (request: ModelRequest): Line => {
  const found = request.messages.find(({ role }) => role === "tool");
  if (!found || !("text" in found)) return { tool: "list_orders", input: {} };
  const listed = [...found.text.matchAll(/"orderId":"(\d{4})","item":"([^"]+)"/g)];
  const named = listed.find(([, , item]) => item && firstWords(request).includes(item));
  return { tool: "submit", input: { orderId: named?.[1] ?? null } };
};

/** Stands in for a good model, so the machine and the evaluators can be tested without a key. */
export const carefulModel = (): ScriptedModel =>
  new ScriptedModel((request) => {
    if (request.instructions.startsWith("You read")) return read(request);
    if (request.instructions.startsWith("You find")) return find(request);
    return `Hello! ${firstWords(request).replace("Outcome: ", "")}`;
  });
