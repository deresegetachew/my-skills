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

// The command parts that merge now: a part that starts with `gh pr merge` (not --auto, which only queues it), or a
// `gh api` call on a pulls/N/merge path. A merge only mentioned in a message or an echo does not count.
function mergeParts(command: string): string[] {
  return command.split(/&&|\|\||;|\n|\|/).map(p => p.trim()).filter(p =>
    (/^gh\s+pr\s+merge\b/.test(p) && !/\s--auto\b/.test(p)) || /^gh\s+api\b.*\brepos\/[\w.-]+\/[\w.-]+\/pulls\/\d+\/merge\b/.test(p));
}

// The merged repo: -R/--repo, the gh api path, else the repo of the folder the command ran in. Empty when unknown.
function repoOf(part: string, cwd: string): string {
  const named = /(?:-R|--repo)[\s=]+([\w.-]+\/[\w.-]+)/.exec(part)?.[1] ?? /\brepos\/([\w.-]+\/[\w.-]+)\/pulls\//.exec(part)?.[1];
  if (named) return named;
  const run = Bun.spawnSync(['gh', 'repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], { cwd: cwd || undefined, stdout: 'pipe', stderr: 'pipe' });
  return run.exitCode === 0 ? run.stdout.toString().trim() : '';
}

function isEntries(value: unknown): value is Entry[] {
  return Array.isArray(value) && value.every(e => typeof e === 'object' && e !== null
    && typeof (e as Entry).repo === 'string' && Array.isArray((e as Entry).files)
    && (e as Entry).files.every(f => typeof f === 'string'));
}

function main(): void {
  let command = '';
  let cwd = '';
  try {
    const input = JSON.parse(readFileSync(0, 'utf8')) as { cwd?: unknown; tool_input?: { command?: unknown } };
    command = typeof input.tool_input?.command === 'string' ? input.tool_input.command : '';
    cwd = typeof input.cwd === 'string' ? input.cwd : '';
  } catch {
    return;
  }
  const merges = mergeParts(command);
  if (!merges.length) return;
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
  const merged = new Set(merges.map(p => repoOf(p, cwd).toLowerCase()));
  const parts: string[] = [];
  for (const e of entries) {
    if (!merged.has('') && !merged.has(e.repo.toLowerCase())) continue;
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
