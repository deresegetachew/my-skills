/** A review that ends without a verdict is asked for it once, in its own session. */
import { GATES, type GateName, hasRole, readVerdict } from "./gate.ts";
import type { UsageMetrics } from "./types.ts";
import type { ParsedWorkerOutput } from "./worker.ts";

/** The second turn only repeats a report. */
export const ASK_AGAIN_MS = 5 * 60_000;

/**
 * The agent is asked, never its older messages: only it knows whether a verdict still stands after what it saw since.
 * `claude -p` gives only the last message, so a word said after the report (a background command woke the agent) hides it.
 */
export const ASK_AGAIN = `Your last message does not start with a verdict, and the merge gate reads only the first line of your last message.
Send your whole report again as one message. Its first line is exactly \`Verdict: PASS <full sha>\` or \`Verdict: FAIL <full sha>\`:
the verdict you hold now, with everything you have seen since the report, also what a command that ended later showed.
Commands you left running were stopped: what they had not shown yet counts as not checked.
If you did not finish the check, or no longer stand by a verdict, give no verdict line and say why.
Start nothing new.
`;

function gives(out: ParsedWorkerOutput): boolean {
  return !out.isError && !out.timedOut && out.resultText.trim() !== "";
}

/** Whether a finished worker owes a verdict that a merge gate reads, and its last message has none. */
export function owesVerdict(role: string, out: ParsedWorkerOutput): boolean {
  return gives(out) && (Object.keys(GATES) as GateName[]).some((gate) => hasRole(role, gate)) && !readVerdict(out.resultText);
}

/** Tokens are reported per run, but a resumed session's cost is that of the whole session so far (measured, 2 Jan 2027). */
function sum(a: UsageMetrics | null, b: UsageMetrics | null): UsageMetrics | null {
  if (!a || !b) return a ?? b;
  const total: UsageMetrics = { ...a };
  for (const [key, value] of Object.entries(b)) {
    const before = total[key];
    total[key] = typeof value === "number" && typeof before === "number" ? before + value : value;
  }
  const costs = [a.total_cost_usd, b.total_cost_usd].filter((cost) => cost !== undefined);
  if (costs.length > 0) total.total_cost_usd = Math.max(...costs);
  return total;
}

/** The answer that counts after asking: the second one when it has a verdict, else the first as it was. Both are paid for. */
export function afterAsking(first: ParsedWorkerOutput, second: ParsedWorkerOutput): ParsedWorkerOutput {
  const before = first.resultText.trim();
  const answer = gives(second) ? second.resultText.trim() : "";
  const resultText = readVerdict(answer)
    ? `${answer}\n\n---\nThe runner asked for this report, because the last message had no verdict. That message was:\n\n${before}`
    : `${before}\n\n---\nThe runner asked once more for a verdict, and none came.${answer ? ` The answer was:\n\n${answer}` : ""}`;
  return {
    ...first,
    resultText,
    usage: sum(first.usage, second.usage),
    turns: first.turns == null && second.turns == null ? null : (first.turns ?? 0) + (second.turns ?? 0),
  };
}
