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

// True when the command merges a pull request now: `gh pr merge` (not --auto, which only queues it) or `gh api` on a
// pulls/N/merge path, anywhere outside quotes, so a shell keyword, wrapper, subshell, $( ) or path before `gh` still
// counts. The command is split on && || ; | & and newlines outside quotes; in each part quoted text (a commit message,
// an echo, a --body) is blanked for finding `gh`, so a merge only mentioned in it never counts, and kept for reading the
// api path. An echo or printf part never counts. A false alarm only costs an extra check; a miss leaves the pages
// stale without a word, so the match is loose on purpose. Which repo was merged is not worked out either: every configured repo is checked.
const API_MERGE = /\brepos\/[\w.{}-]+\/[\w.{}-]+\/pulls\/\d+\/merge\b/;
type Part = { bare: string; raw: string };

function splitCommand(command: string): Part[] {
  const out: Part[] = [];
  let bare = "";
  let raw = "";
  const flush = (): void => {
    if (bare.trim()) out.push({ bare: bare.trim(), raw: raw.trim() });
    bare = "";
    raw = "";
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i] ?? "";
    if (c === "\\") {
      bare += command.slice(i, i + 2);
      raw += command.slice(i, i + 2);
      i++;
    } else if (c === "\"" || c === "'") {
      let j = i + 1;
      while (j < command.length && command[j] !== c) j += c === "\"" && command[j] === "\\" ? 2 : 1;
      bare += "''";
      raw += " " + command.slice(i + 1, j) + " ";
      i = j;
    } else if (/^(?:&&|\|\|)/.test(command.slice(i, i + 2))) {
      flush();
      i++;
    } else if (c === ";" || c === "|" || c === "&" || c === "\n") {
      flush();
    } else {
      bare += c;
      raw += c;
    }
  }
  flush();
  return out;
}

function merges(command: string): boolean {
  return splitCommand(command).filter(({ bare }) => !/^(?:echo|printf)\b/.test(bare)).some(({ bare, raw }) =>
    (/(?:^|[^\w.-])gh\s+pr\s+merge\b/.test(bare) && !/(?:^|\s)--auto(?:\s|\)|$)/.test(bare))
    || (/(?:^|[^\w.-])gh\s+api\b/.test(bare) && API_MERGE.test(raw)));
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
