// A Claude Code PostToolUse hook (matcher: Bash). After a command that merges a pull request (`gh pr merge`, or a
// merge through `gh api`), it runs followup.ts for every page set in the config and hands the list back to Claude
// as context, so the journeys and flows pages are updated in the same session as the merge.
// Config: ~/.claude/requirements-flows.json (or $REQUIREMENTS_FLOWS_CONFIG):
//   [{ "repo": "owner/name", "files": ["/abs/path/flows.html", "/abs/path/journey-results.json"] }]
// Never blocks the merge and never fails the tool call: on any problem it says so in the context and exits 0.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

type Entry = { repo: string; files: string[] };

function say(text: string): void {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: text } }));
}

// The command parts that merge now: a part that starts with `gh pr merge` (not --auto, which only queues it), or a
// `gh api` call on a pulls/N/merge path. A merge only mentioned in a message or an echo does not count.
// Quoted text (a commit message, an echo) is blanked first, so a merge written inside it never counts. A part may start
// with VAR=value assignments or `timeout N`.
const PREFIX = String.raw`^(?:[A-Z_][A-Z0-9_]*=\S*\s+|timeout\s+\S+\s+)*`;
const API_MERGE = /\brepos\/([\w.{}-]+\/[\w.{}-]+)\/pulls\/\d+\/merge\b/;
type Part = { text: string; cwd: string };

// Splits on && || ; | and newlines outside quotes. Each part keeps its text with the quote marks removed, and the
// folder it runs in after any earlier `cd` in the same command.
function splitCommand(command: string, cwd: string): { bare: string; part: Part }[] {
  const out: { bare: string; part: Part }[] = [];
  let bare = '';
  let text = '';
  let here = cwd;
  const flush = (): void => {
    const b = bare.trim();
    const t = text.trim();
    const cd = /^cd\s+(\S+)$/.exec(t)?.[1];
    if (cd) here = resolve(here || process.cwd(), cd.replace(/^~(?=\/|$)/, homedir()));
    else if (b) out.push({ bare: b, part: { text: t, cwd: here } });
    bare = '';
    text = '';
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i] ?? '';
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < command.length && command[j] !== c) j += c === '"' && command[j] === '\\' ? 2 : 1;
      text += command.slice(i + 1, j);
      bare += "''";
      i = j;
    } else if (/^(?:&&|\|\|)/.test(command.slice(i, i + 2))) {
      flush();
      i++;
    } else if (c === ';' || c === '|' || c === '\n') {
      flush();
    } else {
      bare += c;
      text += c;
    }
  }
  flush();
  return out;
}

function mergeParts(command: string, cwd: string): Part[] {
  return splitCommand(command, cwd).filter(({ bare }) =>
    (new RegExp(PREFIX + String.raw`gh\s+pr\s+merge\b`).test(bare) && !/\s--auto\b/.test(bare))
    || (new RegExp(PREFIX + String.raw`gh\s+api\b`).test(bare) && API_MERGE.test(bare))).map(p => p.part);
}

// The merged repo: -R/--repo, a pull request URL, GH_REPO, the gh api path, else the repo of the folder the command ran
// in. Empty when unknown (then every configured repo is checked).
function repoOf({ text: part, cwd }: Part): string {
  const api = API_MERGE.exec(part)?.[1];
  const named = /(?:-R|--repo)[\s=]+([\w.-]+\/[\w.-]+)/.exec(part)?.[1]
    ?? /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+/.exec(part)?.[1]
    ?? /\bGH_REPO=([\w.-]+\/[\w.-]+)/.exec(part)?.[1]
    ?? (api && !api.includes('{') ? api : undefined);
  if (named) return named;
  try {
    const run = Bun.spawnSync(['gh', 'repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], { cwd: cwd || undefined, stdout: 'pipe', stderr: 'pipe' });
    return run.exitCode === 0 ? run.stdout.toString().trim() : '';
  } catch {
    return '';
  }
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
  const merges = mergeParts(command, cwd);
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
  const merged = new Set(merges.map(p => repoOf(p).toLowerCase()));
  const parts: string[] = [];
  for (const e of entries) {
    if (!merged.has('') && !merged.has(e.repo.toLowerCase())) continue;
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
