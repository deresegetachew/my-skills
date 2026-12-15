// A Claude Code PostToolUse hook (matcher: Bash). After a command that merges a pull request (`gh pr merge`, or a
// merge through `gh api`), it runs followup.ts for every page set in the config and hands the list back to Claude
// as context, so the journeys and flows pages are updated in the same session as the merge.
// Config: ~/.claude/requirements-flows.json (or $REQUIREMENTS_FLOWS_CONFIG):
//   [{ "repo": "owner/name", "files": ["/abs/path/flows.html", "/abs/path/journey-results.json"] }]
// Never blocks the merge and never fails the tool call: on any problem it says so in the context and exits 0.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

type Entry = { repo: string; files: string[] };

function say(text: string): void {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: text } }));
}

// True when a part of the command merges now: a part that starts with `gh pr merge` (not --auto, which only queues
// it), or a `gh api` call on a pulls/N/merge path. A part may start with VAR=value assignments or `timeout N`. Parts
// are split on && || ; | and newlines outside quotes, and quoted text (a commit message, an echo, a --body) is blanked,
// so a merge only mentioned in it never counts. Which repo was merged is not worked out: every configured repo is
// checked, because a wrong guess would miss the follow-up without a word, and an extra check only costs a few gh calls.
const PREFIX = String.raw`^(?:[A-Z_][A-Z0-9_]*=\S*\s+|timeout\s+\S+\s+)*`;
const API_MERGE = /\brepos\/[\w.{}-]+\/[\w.{}-]+\/pulls\/\d+\/merge\b/;

function splitCommand(command: string): string[] {
  const out: string[] = [];
  let part = "";
  for (let i = 0; i < command.length; i++) {
    const c = command[i] ?? "";
    if (c === "\\") {
      part += command.slice(i, i + 2);
      i++;
    } else if (c === "\"" || c === "'") {
      let j = i + 1;
      while (j < command.length && command[j] !== c) j += c === "\"" && command[j] === "\\" ? 2 : 1;
      part += "''";
      i = j;
    } else if (/^(?:&&|\|\|)/.test(command.slice(i, i + 2))) {
      out.push(part.trim());
      part = "";
      i++;
    } else if (c === ";" || c === "|" || c === "\n") {
      out.push(part.trim());
      part = "";
    } else {
      part += c;
    }
  }
  out.push(part.trim());
  return out.filter(Boolean);
}

function merges(command: string): boolean {
  return splitCommand(command).some(p =>
    (new RegExp(PREFIX + String.raw`gh\s+pr\s+merge\b`).test(p) && !/\s--auto\b/.test(p))
    || (new RegExp(PREFIX + String.raw`gh\s+api\b`).test(p) && API_MERGE.test(p)));
}

function isEntries(value: unknown): value is Entry[] {
  return Array.isArray(value) && value.every(e => typeof e === 'object' && e !== null
    && typeof (e as Entry).repo === 'string' && Array.isArray((e as Entry).files)
    && (e as Entry).files.every(f => typeof f === 'string'));
}

function main(): void {
  let command = '';
  try {
    const input = JSON.parse(readFileSync(0, 'utf8')) as { tool_input?: { command?: unknown } };
    command = typeof input.tool_input?.command === 'string' ? input.tool_input.command : '';
  } catch {
    return;
  }
  if (!merges(command)) return;
  const path = process.env.REQUIREMENTS_FLOWS_CONFIG ?? join(homedir(), '.claude', 'requirements-flows.json');
  if (!existsSync(path)) return;
  let entries: unknown;
  try {
    entries = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    say(`requirements-flows follow-up: ${path} is not valid JSON, so the journeys and flows pages were not checked. Fix the file.`);
    return;
  }
  if (!isEntries(entries)) {
    say(`requirements-flows follow-up: ${path} is not a list of {"repo": "owner/name", "files": ["/abs/path"]}, so the pages were not checked. Fix the file.`);
    return;
  }
  const parts: string[] = [];
  for (const e of entries) {
    const files = e.files.filter(f => existsSync(f));
    const missing = e.files.filter(f => !existsSync(f));
    if (missing.length) parts.push(`${e.repo}: missing page files ${missing.join(', ')}; update ${path}.`);
    if (!files.length) continue;
    const run = Bun.spawnSync([process.execPath, join(import.meta.dir, 'followup.ts'), '--repo', e.repo, ...files], { stdout: 'pipe', stderr: 'pipe' });
    const out = run.stdout.toString().trim();
    const notes = run.stderr.toString().trim();
    const text = [out.startsWith('Nothing to follow up') ? '' : out, notes].filter(Boolean).join('\n');
    if (text) parts.push(`${e.repo}:\n${text}`);
  }
  if (parts.length) say(`A pull request was just merged. requirements-flows follow-up:\n\n${parts.join('\n\n')}`);
}

try {
  main();
} catch (error) {
  say(`requirements-flows follow-up could not run: ${error instanceof Error ? error.message : String(error)}. The merge itself is unaffected.`);
}
