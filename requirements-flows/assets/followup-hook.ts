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

function isMerge(command: string): boolean {
  return /\bgh\s+pr\s+merge\b/.test(command) || /\bgh\s+api\b[^\n]*\/pulls\/\d+\/merge\b/.test(command);
}

function repoOf(command: string): string {
  return /(?:-R|--repo)[\s=]+([\w.-]+\/[\w.-]+)/.exec(command)?.[1] ?? '';
}

function main(): void {
  let command = '';
  try {
    const input = JSON.parse(readFileSync(0, 'utf8')) as { tool_input?: { command?: unknown } };
    command = typeof input.tool_input?.command === 'string' ? input.tool_input.command : '';
  } catch {
    return;
  }
  if (!isMerge(command)) return;
  const path = process.env.REQUIREMENTS_FLOWS_CONFIG ?? join(homedir(), '.claude', 'requirements-flows.json');
  if (!existsSync(path)) return;
  let entries: Entry[];
  try {
    entries = JSON.parse(readFileSync(path, 'utf8')) as Entry[];
  } catch {
    say(`requirements-flows follow-up: ${path} is not valid JSON, so the journeys and flows pages were not checked. Fix the file.`);
    return;
  }
  const merged = repoOf(command);
  const parts: string[] = [];
  for (const e of entries) {
    if (merged && merged !== e.repo) continue;
    const files = e.files.filter(f => existsSync(f));
    const missing = e.files.filter(f => !existsSync(f));
    if (missing.length) parts.push(`${e.repo}: missing page files ${missing.join(', ')}; update ${path}.`);
    if (!files.length) continue;
    const run = Bun.spawnSync(['bun', join(import.meta.dir, 'followup.ts'), '--repo', e.repo, ...files], { stdout: 'pipe', stderr: 'pipe' });
    const out = (run.stdout.toString() + run.stderr.toString()).trim();
    if (!out.startsWith('Nothing to follow up')) parts.push(`${e.repo}:\n${out}`);
  }
  if (parts.length) say(`A pull request was just merged. requirements-flows follow-up:\n\n${parts.join('\n\n')}`);
}

main();
