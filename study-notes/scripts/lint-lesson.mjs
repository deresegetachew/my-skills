#!/usr/bin/env node
// Lints lesson pages (.astro) for the mechanical checks in WRITING.md.
// Flow, hierarchy, and hidden assumptions still require a real top-to-bottom read.
//
//   node lint-lesson.mjs <file.astro> [...]     exit 1 if any ERROR
//
// A line can opt out of one rule with an HTML/JS comment containing `lint-ok:<rule>`, e.g. for a library version.

import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const COUNT = '(Two|Three|Four|Five|Six|Seven|Eight|Nine|Ten)';
const BANNED = [
  'delve', 'leverage', 'leverages', 'unlock', 'pivotal', 'nuanced', 'landscape', 'realm', 'seamless', 'seamlessly',
  'crucial', 'robust', 'essentially', 'basically', "it's worth noting", 'it is worth noting', 'the key point is',
  "now that we've", 'in short,', 'overall,', 'simply call', "it's easy to",
];

function visibleRegions(lines) {
  // Returns a per-line flag: which lines a reader sees (prose, headings, tables, quiz, DeepDive, mind map, diagrams).
  const show = new Array(lines.length).fill(false);
  let i = 0, inFront = false, frontDone = false, inTemplate = null, inStyle = false;
  for (i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!frontDone && l.trim() === '---') { inFront = !inFront; if (!inFront) frontDone = true; continue; }
    if (inFront) {
      // In the frontmatter only the mind map is visible; code strings are not.
      if (inTemplate) { if (/^`/.test(l.trim()) || /`\.trim\(\)/.test(l)) inTemplate = null; else show[i] = inTemplate === 'map'; continue; }
      const m = l.match(/^const\s+(\w+)\s*=\s*`/);
      if (m) inTemplate = /map/i.test(m[1]) ? 'map' : 'code';
      continue;
    }
    if (/<style/.test(l)) inStyle = true;
    if (inStyle) { if (/<\/style>/.test(l)) inStyle = false; continue; }
    if (/^\s*import\s/.test(l)) continue;
    show[i] = true;
  }
  return show;
}

function stripTags(s) {
  return s.replace(/<[^>]+>/g, '').replace(/&#123;/g, '{').replace(/&#125;/g, '}').replace(/&[a-z]+;/g, ' ');
}

export function lint(file) {
  const src = readFileSync(file, 'utf8');
  const lines = src.split('\n');
  const show = visibleRegions(lines);
  const out = [];
  const standalone = lines.map(() => false);
  let inModel = false;
  lines.forEach((l, n) => {
    if (/id="mental-model"/.test(l)) inModel = true;
    else if (inModel && /<h2/.test(l)) inModel = false;
    const quizProp = /^\s*(q|question|answer|explain|hint|options|a|b)\s*:/.test(l) || /^\s*'.*',?\s*$/.test(l) && /<DeepDive|pitfalls|tensions/.test(lines.slice(Math.max(0, n - 40), n).join('\n'));
    standalone[n] = inModel || quizProp || (show[n] && /^#{1,4}\s|^\s*-\s/.test(l) && n < lines.indexOf('---', 1));
  });
  const add = (lvl, n, rule, msg, text) => {
    if ((lines[n] || '').includes(`lint-ok:${rule}`)) return;
    out.push({ lvl, line: n + 1, rule, msg, text: (text ?? lines[n]).trim().slice(0, 160) });
  };

  lines.forEach((l, n) => {
    if (!show[n]) return;
    const t = stripTags(l);
    // Nicknames and cross-lesson labels a first-time reader can't resolve.
    let m;
    const vre = /(\S+\s+)?\bv\d\b/g;
    while ((m = vre.exec(t))) {
      if (!/(Pydantic|Python|API|HTTP|OpenAI|LangChain|version)\s+$/i.test(m[1] || '')) {
        add('ERROR', n, 'nickname', 'version nickname ("v1", "v2"): name the variant by what it does');
      }
    }
    if (/\b\d\.\d+'s\b/.test(t)) add('ERROR', n, 'lesson-ref', 'lesson number used as a reference ("1.2\'s"): restate the idea, link the lesson by title');
    if (/\b(in|from|see|of) lesson \d+\.\d+\b/i.test(t)) add('ERROR', n, 'lesson-ref', 'reference by lesson number: restate the idea, link by title');
    if (/\bP\d\b(?!\s*[\[({"–-])/.test(t) && !/subgraph/.test(t)) add('ERROR', n, 'nickname', 'practice-lesson label ("P2"): say what it is');
    // "the demo" is fine in a demo lesson's body once introduced; it must not stand alone where readers start or
    // land cold: headings, the mental model, the mind map, quiz and DeepDive text.
    if (/\bthe demo\b/i.test(t) && (standalone[n] || /<h[23]|^#{2,4}\s/.test(l)))
      add('ERROR', n, 'nickname', '"the demo" where the reader lands cold: say what it is');
    if (/\b(the|this) (course|video|lecture|transcript|course page|demo page)('s)?\b/i.test(t) || /\bcourse's\b/i.test(t))
      add('ERROR', n, 'source-ref', 'points at the source ("the course says", "the video"): make the point yourself');
    if (/Before you start/.test(t)) add('WARN', n, 'structure', '"Before you start": not a list of earlier-lesson labels; prefer a titled running-example section');
    const unquoted = t.replace(/"[^"]*"|“[^”]*”/g, '');   // quoting a source is allowed
    for (const w of BANNED) {
      if (new RegExp(`(^|[^a-z])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`, 'i').test(unquoted)) add('ERROR', n, 'banned-word', `banned pattern "${w}" (WRITING.md §3)`);
    }

    // Raw <h1> inside lesson template (LessonHeader renders the page <h1>).
    if (/<h1[\s>]/.test(l)) add('ERROR', n, 'heading-hierarchy', 'raw <h1> in lesson body: use <h2>/<h3> so page hierarchy stays intact');

    // Headings: page headings and mind-map lines.
    const h = l.match(/<h([234])[^>]*>(.*?)<\/h\1>/) || l.match(/^(#{2,4})\s+(.*)$/);
    if (h) {
      const text = stripTags(h[2]).replace(/^Stage \d+ · /, '').trim();
      const words = text.split(/\s+/).filter(Boolean);
      if (new RegExp(`^${COUNT}\\b`).test(text) && words.length <= 6)
        add(words.length <= 3 ? 'ERROR' : 'WARN', n, 'heading', `short count heading ("${text}"): say what the things are and what they do`, text);
      if (/\b(block|blocks|labels?)\b/.test(text) && !/building blocks?/i.test(text))
        add('WARN', n, 'heading', `heading uses a label-like word ("${text}"): is it a coined term a newcomer won't know?`, text);
    }

    // Quiz and DeepDive questions must stand alone.
    if (/^\s*(q|question)\s*:/.test(l) && /\bQ\d\b(?!\s*(\d{4}|revenue|sales|earnings))|\bstage \d\b|\bAgent [A-D]\b|\bthe demo\b|\bv\d\b|\bstep [1-9]\b(?!\.\d)/.test(t))
      add('ERROR', n, 'quiz-standalone', 'quiz/DeepDive question leans on a page label (Q1, stage 3, Agent B, v2): restate the case');
  });

  // Source references split across a line break ("The\n course says").
  lines.forEach((l, n) => {
    if (n === 0 || !show[n] || !show[n - 1]) return;
    if (/\b(the|this)\s*$/i.test(stripTags(lines[n - 1])) && /^\s*(course|video|lecture|transcript)('s)?\b/i.test(stripTags(l)))
      add('ERROR', n, 'source-ref', 'points at the source ("the course says", "the video"): make the point yourself');
  });

  // Heading hierarchy across HTML headings in the template body.
  let lastLevel = 1, h2Count = 0, h3Count = 0, firstH2Line = -1;
  lines.forEach((l, n) => {
    if (!show[n]) return;
    const hm = l.match(/<h([2-6])[\s>]/);
    if (!hm) return;
    const lvl = Number(hm[1]);
    if (lvl > lastLevel + 1) add('WARN', n, 'heading-hierarchy', `heading jumps from <h${lastLevel}> to <h${lvl}>: keep hierarchy contiguous`);
    if (lvl === 2) { h2Count++; if (firstH2Line === -1) firstH2Line = n; }
    if (lvl === 3) h3Count++;
    lastLevel = lvl;
  });
  if (h2Count >= 7 && h3Count === 0 && firstH2Line !== -1) {
    add('WARN', firstH2Line, 'heading-hierarchy', `${h2Count} sibling <h2> sections with no <h3> subsections: check if related ideas should nest under a parent <h2>`);
  }

  // Paragraph and sentence length (body <p> blocks only — flag genuine walls of text, not natural paragraphs).
  const body = lines.map((l, n) => (show[n] ? l : '')).join('\n');
  const pre = /<p>([\s\S]*?)<\/p>/g;
  let pm;
  while ((pm = pre.exec(body))) {
    const n = body.slice(0, pm.index).split('\n').length - 1;
    const text = stripTags(pm[1]).replace(/\s+/g, ' ').trim();
    const words = text.split(' ').filter(Boolean).length;
    if (words > 150) add('WARN', n, 'long-paragraph', `paragraph of ${words} words: split into two thoughts or move side detail to a collapsible`, text.slice(0, 80) + '…');
    for (const s of text.split(/(?<=[.?!])\s+(?=[A-Z])/)) {
      const sw = s.split(' ').length;
      if (sw > 45) add('WARN', n, 'long-sentence', `sentence of ${sw} words: check if it reads cleanly in one pass`, s.slice(0, 100) + '…');
    }
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const files = process.argv.slice(2);
  let errors = 0;
  for (const f of files) {
    for (const r of lint(f)) {
      if (r.lvl === 'ERROR') errors++;
      console.log(`${f}:${r.line} ${r.lvl} [${r.rule}] ${r.msg}\n    ${r.text}`);
    }
  }
  if (errors) { console.log(`\n${errors} error(s). Fix them; warnings need a judgment call.`); process.exit(1); }
}
