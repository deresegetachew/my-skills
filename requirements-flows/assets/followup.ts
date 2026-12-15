// Usage: bun followup.ts --repo <owner/name> [--since YYYY-MM-DD] [--check] <file>...
// Lists every open item on the journeys and flows pages (a gap or question case, a failing, blocked or open step) whose
// linked issue has closed or whose linked pull request has merged: each one needs re-checking, retesting and a new
// result. Reads the built flows page (HTML rows with data-status), flow JSON files, and journeys result exports (JSON:
// any object with a status and an issue number or link). Asks GitHub through `gh`. Exit 0 when nothing is due; with
// --check, exit 1 when something is due (so a loop or a hook can act on it); exit 2 on an error.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const OPEN = new Set(['gap', 'question', 'fail', 'failed', 'blocked', 'open']);
type Item = { file: string; id: string; status: string; refs: number[] };
type Ref = { n: number; kind: 'issue' | 'pr'; state: string; closedAt: string; reason: string; title: string };

function fail(code: string, message: string, fix: string): never {
  process.stderr.write(`${code}: ${message}\nfix: ${fix}\n`);
  process.exit(2);
}

// An issue or pull request is a GitHub link to this repo, or a "#n" in the text (not in a tag, an entity, a colour or
// an anchor). Links to other repos are left out: their numbers are not this repo's.
function refsIn(text: string, repo: string): number[] {
  const found = new Set<number>();
  for (const m of text.matchAll(/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)/g)) {
    if (m[1]?.toLowerCase() === repo.toLowerCase()) found.add(Number(m[2]));
  }
  // A GitHub link's own text is covered by its href above; drop it so "#5" pointing elsewhere is not read as ours.
  const plain = text.replace(/<a\b[^>]*github\.com[^>]*>[\s\S]*?<\/a>/g, " ").replace(/<[^>]*>/g, " ");
  for (const m of plain.matchAll(/(?:^|[\s(\[,])#(\d+)\b/g)) found.add(Number(m[1]));
  return [...found];
}

function fromHtml(file: string, html: string, repo: string): Item[] {
  const items: Item[] = [];
  for (const m of html.matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/g)) {
    const attrs = m[1] ?? '';
    const status = (/data-status="([^"]+)"/.exec(attrs)?.[1] ?? '').toLowerCase();
    if (!OPEN.has(status)) continue;
    const id = /(?:^|\s)id="([^"]+)"/.exec(attrs)?.[1] ?? '(row without id)';
    const refs = refsIn(m[2] ?? '', repo);
    if (refs.length) items.push({ file, id, status, refs });
  }
  return items;
}

function fromJson(file: string, value: unknown, repo: string, items: Item[] = []): Item[] {
  if (Array.isArray(value)) {
    for (const v of value) fromJson(file, v, repo, items);
    return items;
  }
  if (value === null || typeof value !== 'object') return items;
  const o = value as Record<string, unknown>;
  const status = typeof o.status === 'string' ? o.status.toLowerCase() : '';
  if (OPEN.has(status)) {
    const refs = new Set<number>();
    if (typeof o.issue === 'number') refs.add(o.issue);
    const issueNumber = typeof o.issue === 'object' && o.issue !== null ? (o.issue as Record<string, unknown>).number : undefined;
    if (typeof issueNumber === 'number') refs.add(issueNumber);
    for (const v of Object.values(o)) if (typeof v === 'string') for (const n of refsIn(v, repo)) refs.add(n);
    const label = [o.id, o.step, o.case].find(v => typeof v === 'string' || typeof v === 'number');
    if (refs.size) items.push({ file, id: String(label ?? '(item without id)'), status, refs: [...refs] });
  }
  for (const v of Object.values(o)) if (typeof v === 'object') fromJson(file, v, repo, items);
  return items;
}

function readItems(file: string, repo: string): Item[] {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    fail('file_unreadable', `Cannot read ${file}.`, 'Pass the path of the built flows page (.html) or a flow or results file (.json).');
  }
  if (file.endsWith('.html')) return fromHtml(basename(file), text, repo);
  if (file.endsWith('.json')) {
    try {
      return fromJson(basename(file), JSON.parse(text), repo);
    } catch {
      fail('bad_json', `${file} is not valid JSON.`, `Check the file, for example with: bun -e 'JSON.parse(await Bun.file("${file}").text())'`);
    }
  }
  fail('unknown_file', `${file} is neither .html nor .json.`, 'Pass the built flows page (.html), flow files or a journeys results export (.json).');
}

// Null when the number is not an issue or pull request in this repo: that ref is skipped with a note, not fatal.
function lookUp(repo: string, n: number): Ref | null {
  let run: { exitCode: number | null; stdout: Buffer; stderr: Buffer };
  try {
    run = Bun.spawnSync(['gh', 'api', `repos/${repo}/issues/${n}`], { stdout: 'pipe', stderr: 'pipe' });
  } catch {
    fail('github_unavailable', 'gh is not installed or not on PATH.', 'Install the GitHub CLI and run `gh auth login`, then try again.');
  }
  if (run.exitCode !== 0 && /HTTP 404|HTTP 410/.test(run.stderr.toString())) {
    process.stderr.write(`${repo}#${n} was not found; check the link on the page.\n`);
    return null;
  }
  if (run.exitCode !== 0) {
    fail('github_unavailable', `gh could not read ${repo}#${n}: ${run.stderr.toString().trim()}`,
      'Run `gh auth status`, then try again.');
  }
  type Issue = {
    state: string; closed_at: string | null; state_reason: string | null; title: string;
    pull_request?: { merged_at: string | null };
  };
  let j: Issue;
  try {
    j = JSON.parse(run.stdout.toString()) as Issue;
  } catch {
    fail('github_unavailable', `gh gave a reply for ${repo}#${n} that is not JSON: ${run.stdout.toString().slice(0, 80)}`,
      'Run `gh auth status` and `gh api rate_limit`, then try again.');
  }
  if (j.pull_request) {
    const merged = j.pull_request.merged_at;
    return { n, kind: 'pr', state: merged ? 'merged' : j.state, closedAt: merged ?? j.closed_at ?? '', reason: '', title: j.title };
  }
  return { n, kind: 'issue', state: j.state, closedAt: j.closed_at ?? '', reason: j.state_reason ?? '', title: j.title };
}

function main(argv: string[]): void {
  let repo = '';
  let since = '';
  let check = false;
  const files: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? '';
    if (a === '--repo') repo = argv[++i] ?? '';
    else if (a === '--since') since = argv[++i] ?? '';
    else if (a === '--check') check = true;
    else files.push(a);
  }
  if (!repo || !files.length) {
    fail('usage', 'A repo and at least one file are needed.', 'bun followup.ts --repo owner/name [--since 2026-12-01] [--check] flows.html results.json');
  }
  if (since && Number.isNaN(Date.parse(since))) fail('bad_date', `--since ${since} is not a date.`, 'Use YYYY-MM-DD, for example --since 2026-12-01.');

  const items = files.flatMap(f => readItems(f, repo));
  const cache = new Map<number, Ref | null>();
  const due: string[] = [];
  for (const item of items) {
    const done = item.refs.map(n => (cache.has(n) ? cache.get(n) : cache.set(n, lookUp(repo, n)).get(n)) ?? null)
      .filter((r): r is Ref => r !== null)
      .filter(r => r.state === 'merged' || (r.kind === 'issue' && r.state === 'closed'))
      .filter(r => !since || Date.parse(r.closedAt) >= Date.parse(since));
    for (const r of done) {
      const what = r.kind === 'pr' ? `PR #${r.n} merged` : `#${r.n} closed${r.reason ? ` (${r.reason.replace('_', ' ')})` : ''}`;
      due.push(`${item.file}  ${item.id} (${item.status}): ${what} ${r.closedAt.slice(0, 10)}: ${r.title}`);
    }
  }
  if (!due.length) {
    process.stdout.write(`Nothing to follow up: ${items.length} open items checked, none linked to a closed issue or merged pull request.\n`);
    return;
  }
  process.stdout.write(`${due.length} to follow up:\n${due.map(d => `  ${d}`).join('\n')}\n\n`
    + 'For each: re-check the case in the code on main (handled needs a test name), retest the journey steps it covers, '
    + 'write the result with the date, then republish both pages. "not planned" means the item stays open: link its new issue.\n');
  if (check) process.exit(1);
}

main(process.argv.slice(2));
