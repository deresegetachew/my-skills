#!/usr/bin/env node
// Claude Code hooks that enforce WRITING.md's "done" rule for lesson pages.
//
//   post   PostToolUse (Edit|Write): lint the edited lesson page; errors go back to Claude (exit 2).
//   stop   Stop: for every changed lesson page (git), block until lint passes AND the page has a review stamp
//          matching its current content.
//   stamp <file...>   record that the first-time reader ran on these files and its findings were fixed.
//
// Stamps live in <project>/.claude/lesson-reviews.json (gitignored): { "<repo path>": "<sha256 of content>" }.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join, relative, resolve } from 'node:path';
import { lint } from './lint-lesson.mjs';

const LESSON = /\/site\/src\/pages\/lessons\/[^/]+\.astro$/;
const root = process.env.CLAUDE_PROJECT_DIR || execSync('git rev-parse --show-toplevel').toString().trim();
const stampFile = join(root, '.claude', 'lesson-reviews.json');
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
// Fingerprint of what a reader sees: tags and whitespace removed. A markup-only edit (a <br />, a class) keeps it,
// so it doesn't need a new review; any change to the words does.
const textSha = (f) => createHash('sha256').update(readFileSync(f, 'utf8')
  .replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).digest('hex');
const reviewed = (entry, f) => entry && (typeof entry === 'string' ? entry === sha(f) : entry.sha === sha(f) || entry.text === textSha(f));
const stamps = () => (existsSync(stampFile) ? JSON.parse(readFileSync(stampFile, 'utf8')) : {});

function report(file) {
  const rs = lint(file).filter((r) => r.lvl === 'ERROR');
  return rs.map((r) => `${relative(root, file)}:${r.line} [${r.rule}] ${r.msg}\n    ${r.text}`);
}

function readStdin() {
  try { return JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { return {}; }
}

const mode = process.argv[2];

if (mode === 'post') {
  const input = readStdin();
  const file = input.tool_input?.file_path;
  if (!file || !LESSON.test(file) || !existsSync(file)) process.exit(0);
  const errs = report(file);
  if (errs.length) {
    console.error(`Lesson lint (WRITING.md non-negotiables) failed:\n${errs.join('\n')}`);
    process.exit(2);
  }
  process.exit(0);
}

if (mode === 'stop') {
  const input = readStdin();
  if (input.stop_hook_active) process.exit(0);           // already blocked once this turn: don't loop
  const changed = execSync('git status --porcelain', { cwd: root }).toString().split('\n')
    .map((l) => l.slice(3).trim()).filter((p) => p && LESSON.test('/' + p)).map((p) => join(root, p));
  if (!changed.length) process.exit(0);
  const s = stamps();
  const problems = [];
  for (const f of changed) {
    if (!existsSync(f)) continue;
    problems.push(...report(f));
    if (!reviewed(s[relative(root, f)], f))
      problems.push(`${relative(root, f)}: no first-time reader review for the current text. Run the reader ` +
        `(REVIEWERS.md §2) on the changed sections, fix its findings, then: node .claude/skills/study-notes/scripts/lesson-hook.mjs stamp ${relative(root, f)}`);
  }
  if (problems.length) {
    console.error(`Lesson pages are not done (WRITING.md §5):\n${problems.join('\n')}`);
    process.exit(2);
  }
  process.exit(0);
}

if (mode === 'stamp') {
  const s = stamps();
  for (const f of process.argv.slice(3)) {
    const abs = resolve(f);
    const errs = report(abs);
    if (errs.length) { console.error(`Not stamped, lint errors:\n${errs.join('\n')}`); process.exit(1); }
    s[relative(root, abs)] = { sha: sha(abs), text: textSha(abs) };
    console.log(`stamped ${relative(root, abs)}`);
  }
  writeFileSync(stampFile, JSON.stringify(s, null, 2) + '\n');
  process.exit(0);
}

if (mode === 'upgrade') {
  // Add the text fingerprint to old stamps, only where the file is still exactly what was reviewed.
  const s = stamps();
  for (const [p, e] of Object.entries(s)) {
    const abs = join(root, p);
    if (typeof e === 'string' && existsSync(abs) && e === sha(abs)) { s[p] = { sha: e, text: textSha(abs) }; console.log(`upgraded ${p}`); }
  }
  writeFileSync(stampFile, JSON.stringify(s, null, 2) + '\n');
  process.exit(0);
}

console.error('usage: lesson-hook.mjs post|stop|stamp <files>|upgrade');
process.exit(1);
