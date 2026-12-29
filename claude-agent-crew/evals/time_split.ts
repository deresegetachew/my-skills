#!/usr/bin/env bun
// Where a finished claude job's minutes went, from its session transcript (<conversation id>.jsonl).
// Run: bun time_split.ts <transcript.jsonl>
// Each step is a tool call with the model's own time before it. The kind of a step is a first guess from its command:
// read the longest steps it prints and move minutes by hand where the guess is wrong.
import { readFileSync } from "node:fs";

export const KINDS = ["install and build", "start the product", "measure", "read", "write"] as const;
export type Kind = (typeof KINDS)[number];

export interface Step {
  kind: Kind;
  seconds: number;
  what: string;
}

type Json = Record<string, unknown>;
const isJson = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** The first rule that fits decides; a command that fits none is reading. */
const RULES: Array<[RegExp, Kind]> = [
  [/\b(pnpm|npm|bun|yarn)\b[^|;&]*\b(install|ci|build|bundle)\b|\bturbo\b|playwright install|docker build|submodule/, "install and build"],
  [/docker (run|start|exec|compose|logs|ps)|e2e-stack|\b(preview|migrate|seed|serve)\b|\/health\b|\b(up|start)\.(sh|log)\b/, "start the product"],
  [/measure\.ts|playwright|chromium|screenshot|getComputedStyle|getBoundingClientRect|\w\.mjs\b|\.(png|jpe?g|webp)\b/, "measure"],
];

export function kindOf(tool: string, input: Json): Kind {
  const text = String(input.command ?? input.file_path ?? input.pattern ?? "");
  if (tool === "Read") return /\.(png|jpe?g|webp)$/.test(text) ? "measure" : "read";
  return RULES.find(([rule]) => rule.test(text))?.[1] ?? "read";
}

export function split(transcript: string): { steps: Step[]; turns: number } {
  const steps: Step[] = [];
  const turns = new Set<string>();
  const open = new Map<string, Step>();
  let last: number | undefined;
  for (const line of transcript.split("\n")) {
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isJson(entry) || entry.isSidechain === true || !isJson(entry.message)) continue;
    const at = Date.parse(String(entry.timestamp));
    if (Number.isNaN(at)) continue;
    const passed = last === undefined ? 0 : Math.max(0, at - last) / 1000;
    const parts = (Array.isArray(entry.message.content) ? entry.message.content : []).filter(isJson);
    if (entry.type === "assistant") turns.add(String(entry.message.id));
    const call = parts.find((p) => p.type === "tool_use");
    const result = parts.find((p) => p.type === "tool_result");
    if (call) {
      const input = isJson(call.input) ? call.input : {};
      const what = String(input.command ?? input.file_path ?? input.pattern ?? "").replace(/\s+/g, " ");
      const step: Step = { kind: kindOf(String(call.name), input), seconds: passed, what: `${String(call.name)} ${what}`.slice(0, 150) };
      steps.push(step);
      open.set(String(call.id), step);
    } else if (result) {
      const step = open.get(String(result.tool_use_id));
      if (step) step.seconds += passed;
    } else if (entry.type === "assistant" && parts.some((p) => p.type === "text")) {
      steps.push({ kind: "write", seconds: passed, what: "text" });
    } else if (entry.type !== "user") {
      continue; // thinking: its time goes to the step that follows
    }
    last = at;
  }
  return { steps, turns: turns.size };
}

if (import.meta.main) {
  const file = process.argv[2];
  if (!file) {
    console.error(JSON.stringify({ code: "NO_TRANSCRIPT", message: "No transcript was named.", fix: "Run: bun time_split.ts <transcript.jsonl>" }));
    process.exit(1);
  }
  const { steps, turns } = split(readFileSync(file, "utf8"));
  const minutes = (s: Step[]): string => (s.reduce((sum, step) => sum + step.seconds, 0) / 60).toFixed(1);
  console.log(`Turns: ${turns}. Minutes: ${minutes(steps)}`);
  for (const kind of KINDS) console.log(`${minutes(steps.filter((s) => s.kind === kind)).padStart(6)}  ${kind}`);
  console.log("\nThe longest steps:");
  for (const s of steps.toSorted((a, b) => b.seconds - a.seconds).slice(0, 12)) console.log(`${(s.seconds / 60).toFixed(1).padStart(6)}  ${s.kind}: ${s.what}`);
}
