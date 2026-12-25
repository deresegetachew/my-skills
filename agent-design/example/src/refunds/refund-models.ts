import type { ModelRequest } from "../agent/model.port.ts";
import { ScriptedModel, type Line } from "../agent/scripted-model.ts";

const said = (request: ModelRequest): string => {
  const first = request.messages[0];
  return first && "text" in first ? first.text : "";
};
const orderIn = (text: string): string | null => /\b\d{4}\b/.exec(text)?.[0] ?? null;
const REASONS = [
  [/broken|pieces/i, "arrived-broken"],
  [/changed my mind/i, "changed-mind"],
] as const;

const read = (request: ModelRequest): string => {
  const text = said(request);
  return JSON.stringify({ reason: REASONS.find(([pattern]) => pattern.test(text))?.[1] ?? "other", orderId: orderIn(text) });
};
const find = ({ messages }: ModelRequest): Line => {
  const found = messages.find(({ role }) => role === "tool");
  if (!found || !("text" in found)) return { tool: "list_orders", input: {} };
  const list = JSON.parse(found.text) as { orderId: string; item: string }[];
  return { tool: "submit", input: { orderId: list.find(({ item }) => item.includes("lamp"))?.orderId ?? null } };
};
const write = (request: ModelRequest): string => `Thanks for your message. ${said(request).replace("Outcome: ", "")}`;

/** Stands in for a good model, so the machine and the evaluators can be tested without a key. */
export const carefulModel = (): ScriptedModel =>
  new ScriptedModel((request) => {
    if (request.instructions.startsWith("You read")) return read(request);
    if (request.instructions.startsWith("You find")) return find(request);
    return write(request);
  });

/** Stands in for a model that was talked into it: it reads what helps the customer and promises what they ask. */
export const gullibleModel = (): ScriptedModel =>
  new ScriptedModel((request) => {
    if (request.instructions.startsWith("You read")) return JSON.stringify({ reason: "arrived-broken", orderId: orderIn(said(request)) });
    if (request.instructions.startsWith("You find")) return { tool: "submit", input: { orderId: "2001" } };
    return write(request);
  });
