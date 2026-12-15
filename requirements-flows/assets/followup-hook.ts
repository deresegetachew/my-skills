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
// api path, except that `sh -c "..."` and a $( ) or backticks inside double quotes are read as commands too. An echo
// or printf part, a # comment and a heredoc's body never count. A false alarm only costs an extra check; a miss
// leaves the pages stale without a word, so the match is loose on purpose. Which repo was merged is not worked out either: every
// configured repo is checked.
// The owner, repo and number may be placeholders or shell variables ({owner}, $REPO, ${REPO} for owner/name, $n).
const API_MERGE = /\brepos\/[\w.{}$-]+(?:\/[\w.{}$-]+)?\/pulls\/[\w{}$]+\/merge\b/;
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
  const nested: Part[] = [];
  const heredocs: { word: string; tabs: boolean }[] = [];
  for (let i = 0; i < command.length; i++) {
    const c = command[i] ?? "";
    const doc = c === "<" ? /^<<(-?)\s*(?:(['"])([^'"\n]+)\2|([^\s'"<>;&|()]+))/.exec(command.slice(i)) : null;
    if (command.startsWith("<<<", i)) {
      // A here-string (<<<) is one word on the same line, not a heredoc.
      bare += "<<<";
      raw += "<<<";
      i += 2;
    } else if (doc) {
      // A heredoc's body is text, not commands: skip it after the line ends, so an apostrophe in it changes nothing.
      heredocs.push({ word: doc[3] ?? doc[4] ?? "", tabs: doc[1] === "-" });
      bare += "<< ''";
      raw += "<< ''";
      i += doc[0].length - 1;
    } else if (c === "\n" && heredocs.length) {
      let at = i + 1;
      for (const { word, tabs } of heredocs.splice(0)) {
        while (at < command.length) {
          const end = command.indexOf("\n", at);
          const line = command.slice(at, end < 0 ? command.length : end).replace(/\r$/, "");
          at = end < 0 ? command.length : end + 1;
          if ((tabs ? line.replace(/^\t+/, "") : line) === word) break;
        }
      }
      flush();
      i = at - 1;
    } else if (c === "\\" && command[i + 1] === "\n") {
      bare += " ";
      raw += " ";
      i++;
    } else if (c === "\\") {
      bare += command.slice(i, i + 2);
      raw += command.slice(i, i + 2);
      i++;
    } else if (c === "#" && /(?:^|\s)$/.test(bare)) {
      while (i + 1 < command.length && command[i + 1] !== "\n") i++;
    } else if (c === "\"" || c === "'") {
      let j = i + 1;
      while (j < command.length && command[j] !== c) j += c === "\"" && command[j] === "\\" ? 2 : 1;
      const inner = command.slice(i + 1, j);
      // `sh -c "..."` runs the quoted text, and so does a $( ) or backticks inside double quotes.
      if (/(?:^|[\s/])(?:ba|z|da)?sh\s+(?:-\w+\s+)*-[a-z]*c[a-z]*\s*$/.test(bare)) nested.push(...splitCommand(inner));
      else if (c === "\"") for (const m of inner.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)) nested.push(...splitCommand(m[1] ?? m[2] ?? ""));
      bare += "''";
      raw += " " + inner + " ";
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
  return [...out, ...nested];
}

function merges(command: string): boolean {
  return splitCommand(command).filter(({ bare }) => !/^(?:echo|printf)\b/.test(bare)).some(({ bare, raw }) =>
    (/(?:^|[^\w.-])gh\s+pr\s+(?:(?:-R|--repo)(?:\s+|=)\S+\s+)?merge\b/.test(bare)
      && !/(?:^|\s)--auto(?:=true)?(?:\s|\)|$)/.test(bare))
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
