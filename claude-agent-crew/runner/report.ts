/** The report of a review whose last message is not the report. */
import { GATES, type GateName, hasRole, readVerdict } from "./gate.ts";
import { isRecord, readTranscript } from "./skills.ts";

/** Words with which an agent takes its verdict back. After them a PASS is not restored; a FAIL still is. */
const SECOND_THOUGHTS = /\b(?:fail|incorrect|correction|mistake|withdraw|withdrew|retract|wrong)/i;

/** What the agent itself wrote since `since` (ISO), oldest first: no tool calls, and nothing of its own subagents. */
function messages(transcript: string, since: string): string[] {
  const texts: string[] = [];
  for (const line of transcript.split("\n")) {
    if (!line.includes('"text"')) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(entry) || entry.type !== "assistant" || entry.isSidechain === true) continue;
    if (typeof entry.timestamp !== "string" || !(Date.parse(entry.timestamp) >= Date.parse(since))) continue;
    const content = isRecord(entry.message) && Array.isArray(entry.message.content) ? (entry.message.content as unknown[]) : [];
    for (const part of content) {
      if (isRecord(part) && part.type === "text" && typeof part.text === "string" && part.text.trim()) texts.push(part.text.trim());
    }
  }
  return texts;
}

/**
 * Claude Code gives only an agent's last message. When a background command ends after the report, the agent is woken,
 * says a word about it, and that word would stand in place of the verdict the merge gate reads. So for the roles a gate
 * reads, a last message without a verdict is put below the newest message of this run that starts with one.
 */
export function reportWithVerdict(role: string, last: string, sessionId: string | null, since: string): string {
  if (!(Object.keys(GATES) as GateName[]).some((gate) => hasRole(role, gate)) || readVerdict(last)) return last;
  const said = messages(readTranscript(sessionId) ?? "", since);
  const at = said.findLastIndex((text) => readVerdict(text) !== null);
  const report = said[at];
  if (report === undefined) return last;
  const after = said.slice(at + 1);
  if (after.at(-1) !== last.trim()) after.push(last.trim());
  const later = after.join("\n\n");
  if (readVerdict(report)?.pass && SECOND_THOUGHTS.test(later)) return last;
  return `${report}\n\n---\nSaid after the report (the runner put the report back in front, so its verdict counts):\n\n${later}`;
}
