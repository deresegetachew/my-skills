/* Ink says what happens, GSAP keeps time, Howler makes the noise. The words live in story.txt, everything
   about one particular story (names, colours, labels, pictures) in story.config.json. See README.md. */
const view = document.getElementById('view'), bar = document.getElementById('bar'), dial = document.getElementById('dial'), soundBtn = document.getElementById('sound');
let CONFIG, NAMES = {};
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
let laptop = null, onScreen = false, art = null, story, run = 0, soundOn = true, place = '', voice = null, music = null, effects = [];
// what this browser remembers is kept apart for each story served from the same address
const store = { get: (k) => { try { return localStorage.getItem(`${CONFIG.title}:${k}`); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(`${CONFIG.title}:${k}`, v); } catch {} } };
const faceSrc = (id) => `art/who/${id}.jpg`;

gsap.config({ nullTargetWarn: false });   // a screen with nothing new to animate is fine
const wait = (seconds) => new Promise(r => gsap.delayedCall(seconds, r));
/* ---------- the helper's chat window ---------- */
const STEPS = [[/^✗\s*(.*)/, 'DID NOT WORK', 'bad'], [/^round \d+ · think:\s*(.*)/, 'THINKS', 'think'], [/^round \d+ · act:\s*(.*)/, 'USES A TOOL', 'tool'],
  [/^round \d+ · look:\s*(.*)/, 'READS THE RESULT', 'result'], [/^(?:act|tool):\s*(.*)/, 'TOOL', 'tool'], [/^(step \d+),\s*(.*)/, null, 'step'],
  [/^(?:from [^:]*|email):\s*(.*)/, 'COMES IN', 'result'], [/^(.*(?:FAIL|fail|refused|error).*)/, 'STOPPED', 'bad'], [/^(.*)/, 'BEHIND THE SCENES', 'step']];
function sheetCard(spec, mark) {
  const card = el('div', 'row sheetcard' + (mark ? ' mark-' + mark : '')), grid = el('table');
  const line = (cells, tag) => { const tr = el('tr'); cells.forEach((c, i) => tr.append(el(tag, 'c' + i, c))); grid.append(tr); };
  line(spec.columns, 'th'); spec.rows.forEach(r => line(r, 'td'));
  card.append(el('small', '', spec.title), grid, el('em', '', spec.more)); if (spec.totals?.[mark]) card.append(el('b', '', spec.totals[mark]));
  // "# table: name mark" tints the column spec.marks[mark] while the total is read out
  const column = spec.marks?.[mark]; if (column != null) grid.querySelectorAll(`td.c${column}`).forEach(td => td.classList.add('marked'));
  return card;
}

function makeChat() {
  const box = el('div', 'chat'), head = el('div', 'chathead'), log = el('div', 'log'), input = el('div', 'input');
  const status = el('span', 'status', 'ready'), who = el('div'); who.append(el('b', '', CONFIG.laptopTitle), status); head.append(el('i'), who);
  const field = el('span', 'field'), run = el('button', 'run', 'SEND ➤'); run.disabled = true; input.append(field, run); box.append(head, log, input);
  const stage = el('div', 'stage'), term = el('div', 'term'), trace = el('div', 'trace'); term.append(el('b', '', 'Behind the scenes'), trace); stage.append(box, term);
  const behind = () => (scenes === 'side' ? trace : log);
  /* two models at work: a window each. The one working is open, the other folds to a line. A click keeps one open */
  const lanes = {}, wins = {}; let gate = null, pinned = null;
  const open = (id) => Object.entries(wins).forEach(([k, w]) => {
    w.classList.toggle('open', k === (pinned || id)); w.classList.toggle('pinned', k === pinned);
    const last = lanes[k].lastElementChild?.querySelector(':scope > span')?.textContent || 'waiting';
    w.querySelector('.peek').textContent = last;
  });
  let working = null;
  const split = () => {
    if (gate) return;
    term.classList.add('split'); gate = el('div', 'gates'); term.append(gate);
  };
  const windowFor = (id) => {
    if (lanes[id]) return lanes[id];
    const a = CONFIG.agents[id], win = el('div', 'win'), head = el('button', 'agent'), list = el('div', 'trace'); win.style.setProperty('--tone', a.color);
    head.append(el('b', '', a.name), el('small', '', a.job), el('i', '', '')); head.onclick = () => { pinned = pinned === id ? null : id; open(working); end(); };
    win.append(head, el('div', 'peek'), list); gate.before(win); lanes[id] = list; wins[id] = win; term.classList.toggle('crowd', Object.keys(wins).length > 3);
    if (trace.isConnected) { list.append(...trace.childNodes); trace.remove(); }   // what came before belongs to the first one
    return list;
  };
  /* the actual words that went in or came out */
  const message = (title, words, from) => { const box = el('div', 'msg'); box.append(el('small', '', title), el('span', '', words)); if (!calm) gsap.from(box, { y: from, opacity: 0, duration: .6, ease: 'power2.out' }); return box; };
  const newTurn = (chat = true) => { term.querySelectorAll('.row:not(.prompt):not(.standing)').forEach(r => r.classList.add('past')); chat && log.querySelectorAll('.row').forEach(r => r.classList.add('past')); };
  // something from outside lands in the chat as a card that says how it got here
  const ARRIVES = CONFIG.arrivals || {};
  const arrive = (label, body) => {
    const from = ARRIVES[label], card = el('div', 'row arrives'), head = el('small'); if (from.color) card.style.setProperty('--tone', from.color);
    const mark = from.face ? el('img') : el('b', '', from.icon || '✉'); if (from.face) { mark.src = faceSrc(from.face); mark.alt = ''; }
    head.append(mark, el('span', '', from.title || label)); card.append(head, el('span', 'said', body)); log.append(card); end(); playSfx(from.sfx || 'blip');
    if (!calm) gsap.from(card, { x: -60, opacity: 0, duration: .45, ease: 'back.out(1.6)', clearProps: 'opacity,transform' });
  };
  const newest = (row) => { if (!term.contains(row)) return; if (row.classList.contains('prompt')) trace.querySelectorAll('.prompt').forEach(r => r !== row && r.classList.add('past')); term.querySelector('.now')?.classList.remove('now'); row.classList.add('now'); };
  const end = () => { log.scrollTop = log.scrollHeight; term.querySelectorAll('.trace').forEach(t => t.scrollTop = t.scrollHeight); };
  const add = (cls, text) => { const row = el('div', 'row ' + cls, text); (/^(prompt|work)/.test(cls) ? behind() : log).append(row); newest(row); end(); return row; };
  /* a look at the sheet itself, with the column that was counted marked */
  const table = (name, mark) => {
    const spec = CONFIG.tables?.[name]; if (!spec) return;
    log.querySelectorAll('.sheetcard').forEach(n => n.remove());
    const card = sheetCard(spec, mark);
    log.append(card); end(); if (!calm) gsap.from(card, { opacity: 0, y: 12, duration: .5, clearProps: 'opacity,transform' });
  };
  const thinking = (on) => {
    log.querySelector('.typing')?.remove(); if (!on) return;
    const dots = el('div', 'typing'); dots.setAttribute('aria-label', `${NAMES.HELPER || 'The helper'} is thinking`); dots.append(el('i'), el('i'), el('i')); log.append(dots); end();
  };
  return { box: stage, field, run, add, end, newTurn, table, thinking, say: (t) => { status.textContent = t; },
    step(text, agent, passed, got, wrote) {
      let label, body, kind; const plain = text.match(/^([A-Z][A-Z ']{2,20}):\s*(.*)$/);
      if (plain) { [, label, body] = plain; kind = /STOPS|NO GOOD/.test(label) ? 'bad' : /LOOKS|DOES|WRITES/.test(label) ? 'tool' : /FINDS|PASSES/.test(label) ? 'result' : /THINKS/.test(label) ? 'think' : 'step'; }
      else { const [re, name, k] = STEPS.find(([r]) => r.test(text)), m = text.match(re); label = name || m[1].toUpperCase(); body = name ? m[1] : m[2]; kind = k; }
      if (label === 'GIVEN' || label === 'SENT ON' || ARRIVES[label]) newTurn(!!ARRIVES[label]); if (ARRIVES[label]) { arrive(label, body); kind = 'in'; } const row = add('work ' + kind, ''); row.append(el('small', '', label), el('span', '', body));
      const wide = matchMedia('(min-width: 900px)').matches, who = CONFIG.agents?.[agent];
      if (agent && wide) split();
      if (got) row.append(message(passed ? `Received · ${passed}` : 'Received', got, CONFIG.agents?.[agent]?.checks ? -26 : 26));
      if (wrote) row.append(message(CONFIG.agents?.[agent]?.checks ? 'Answered' : 'Wrote', wrote, 12));
      if (gate) {
        if (agent === 'code') { row.classList.add('gate'); row.querySelector('small').textContent = `Code · ${label}`; gate.textContent = ''; gate.append(row); }
        else { if (CONFIG.agents?.[agent]) working = agent; if (working) { windowFor(working); while (gate.firstChild) lanes[working].append(gate.firstChild); lanes[working].append(row); } else trace.append(row); }
        newest(row); open(working); end();
      } else if (agent) {   // a narrow screen keeps one panel and names who is speaking
        row.querySelector('small').textContent = `${who?.name || 'Code'} · ${label}`; if (who) row.style.borderColor = who.color;
      } if (/^A new tool/.test(body)) row.classList.add('standing'); /* a tool stays available */ end(); },
    async type(row, text) { const turn = row.turn = (row.turn || 0) + 1; for (let i = 1; i <= text.length && row.turn === turn; i++) { row.textContent = text.slice(0, i); end(); if (!calm) await wait(.022); } } };
}
/* keeps the same chat on the page, with a line of narration under it */
function showLaptop(...under) {
  laptop ||= makeChat();
  if (laptop.box.parentNode !== view) { view.textContent = ''; view.append(el('div', 'place', place), laptop.box); }
  [...view.children].forEach(c => { if (c !== laptop.box && (!c.classList.contains('place') || c.classList.contains('think'))) c.remove(); });
  view.firstChild.textContent = place; view.append(...under); laptop.end();
}

/* ---------- animated diagrams, drawn from config.flows ---------- */
const SVG = 'http://www.w3.org/2000/svg';
const node = (tag, a, parent, text) => { const n = document.createElementNS(SVG, tag); for (const k in a) n.setAttribute(k, a[k]); if (text != null) n.textContent = text; parent.append(n); return n; };
let drawn = null;
function flowChart(name) {
  if (drawn?.name === name && drawn.svg.isConnected) return drawn.svg;
  drawn?.timeline.kill();
  const spec = CONFIG.flows[name]; if (!spec) return null;
  const W = 108, H = 48, at = {}; spec.nodes.forEach(([id, col, row, label]) => at[id] = { x: 62 + col * 118, y: 30 + row * 84, row, col, label });
  const height = Math.max(...Object.values(at).map(n => n.y)) + 34, svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `-30 0 420 ${height}`); svg.setAttribute('class', 'flow'); svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Diagram: ' + spec.nodes.map(n => n[3].replace('|', ' ')).join(', '));
  const head = node('marker', { id: 'tip', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 6, markerHeight: 6, orient: 'auto' }, node('defs', {}, svg));
  node('path', { d: 'M0 0L8 4L0 8z', fill: '#1c1b19' }, head);
  const links = spec.edges.map(e => { const [pair, label] = e.split(':'), [a, b] = pair.split('>'); return { a, b, label }; });
  const edge = (n, tx, ty) => { const dx = tx - n.x, dy = ty - n.y, k = Math.min(W / 2 / Math.abs(dx || 1e-6), H / 2 / Math.abs(dy || 1e-6)); return [n.x + dx * k, n.y + dy * k]; };
  const paths = links.map(({ a, b, label }) => {
    const from = at[a], to = at[b], back = links.some(l => l.a === b && l.b === a) || to.row < from.row;
    const bend = !back ? 0 : from.col === to.col && Math.abs(from.row - to.row) > 1 ? 150 : 46;
    const dx = to.x - from.x, dy = to.y - from.y, len = Math.hypot(dx, dy);
    const cx = (from.x + to.x) / 2 - dy / len * bend, cy = (from.y + to.y) / 2 + dx / len * bend;
    const [x1, y1] = edge(from, cx, cy), [x2, y2] = edge(to, cx, cy);
    const path = node('path', { d: `M${x1} ${y1}Q${cx} ${cy} ${x2} ${y2}`, class: 'link', 'marker-end': 'url(#tip)' }, svg);
    const tag = label ? node('text', { x: (x1 + 2 * cx + x2) / 4, y: (y1 + 2 * cy + y2) / 4 + 4, class: 'tag' }, svg, label) : null;
    return { path, tag };
  });
  const boxes = spec.nodes.map(([id], i) => { const n = at[id], g = node('g', { class: 'box c' + (i % 3) }, svg), lines = n.label.split('|');
    node('rect', { x: n.x - W / 2, y: n.y - H / 2, width: W, height: H, rx: 9 }, g);
    lines.forEach((t, k) => node('text', { x: n.x, y: n.y + 5 + (k - (lines.length - 1) / 2) * 16 }, g, t)); return g; });
  const dot = node('circle', { r: 7, class: 'dot', opacity: 0 }, svg), timeline = gsap.timeline();
  if (!calm) {
    timeline.from(boxes, { opacity: 0, y: 8, duration: .35, stagger: .18 }).from([...paths.map(x => x.path), ...paths.map(x => x.tag).filter(Boolean)], { opacity: 0, duration: .25, stagger: .08 });
    const tour = gsap.timeline({ repeat: -1, repeatDelay: .6 });
    paths.forEach(({ path }) => { const t = { n: 0 }; tour.to(t, { n: 1, duration: .75, ease: 'sine.inOut', onStart: () => dot.setAttribute('opacity', 1),
      onUpdate: () => { if (!path.isConnected) return; const q = path.getPointAtLength(t.n * path.getTotalLength()); dot.setAttribute('cx', q.x); dot.setAttribute('cy', q.y); } }); });
    timeline.add(tour);
  }
  drawn = { name, svg, timeline }; return svg;
}
function speaker(who) {
  const s = CONFIG.speakers[who], box = el('div', 'who ' + who);
  const own = document.getElementById('app').classList.contains('about') ? CONFIG.aboutAs?.[who] : null;   // on the author's own page, the real name
  if (s?.color) box.style.setProperty('--who', s.color);
  if (s?.face) { const i = el('img'); i.alt = ''; i.src = faceSrc(s.face); box.append(i); }
  const t = el('span'); t.append(el('b', '', own?.label || NAMES[who]), el('small', '', own?.role || s?.role || '')); box.append(t); return box;
}
function showRecap(r) {
  const card = el('div', 'recap'), list = (title, items, cls) => { const u = el('ul', cls); items.forEach(t => u.append(el('li', '', t))); card.append(el('h4', '', title), u); };
  card.append(el('h3', '', r.title)); list(r.canTitle || 'It can', r.can, 'can'); list(r.neverTitle || 'It will not', r.never, 'never');
  const row = el('div', 'links');
  [CONFIG.agentMap && [`◈ ${mapLabel().toUpperCase()}`, () => mapBtn.click()], hasCode(r.code) && ['{ } THE CODE', () => { codeKnot = r.code; openCode(); }], ['✎ MY NOTES', openNotes]].filter(Boolean).forEach(([t, f]) => { const b = el('button', '', t); b.onclick = f; row.append(b); });
  card.append(row); show(card);
  return new Promise(res => controls([r.next, () => { controls(); res(); }]));
}
/* messages from someone far away stack up like a phone; a video call frames the picture. Both are config.remote */
let thread = null;
function message(who, text) {
  if (!thread || !thread.isConnected) { thread = el('div', 'sms'); const far = CONFIG.remote || {}; if (far.picture) { const face = el('img'); face.alt = ''; face.src = far.picture; thread.append(face); } thread.append(el('b', '', far.title || '')); show(el('div', 'place', place), thread); }
  [...view.querySelectorAll('.think')].forEach(t => t.remove());
  const row = el('div', 'msg ' + (who === CONFIG.narrator || who === 'TYPE' ? 'mine' : 'theirs'), text); thread.append(row); row.scrollIntoView({ block: 'nearest' });
  gsap.from(row, { opacity: 0, y: 8, duration: calm ? 0 : .3 });
}
function videoCall() {
  const box = el('div', 'call'), pic = painting(); if (pic) box.append(pic);
  box.append(el('span', 'name', CONFIG.remote?.title || ''), el('span', 'me', NAMES[CONFIG.narrator] || '')); return box;
}
/* the painting for this moment, if one exists */
const setMood = (id) => { const m = CONFIG.artMood?.[id]; if (m) document.documentElement.dataset.mood = m; };
// the colour of the page: the picture's mood, or a "# mood:" tag where there is no picture
const setScene = (mood, picture) => { if (mood) document.documentElement.dataset.mood = mood; setMood(picture); };
const artSrc = (id) => `art/${id}.jpg`;
// a picture exists only if config.artMood lists it, so a story with no pictures asks for none
const painting = () => { if (!art || !CONFIG.artMood?.[art]) return null; const i = el('img', 'art'); i.alt = ''; i.src = artSrc(art); i.onerror = () => i.remove(); return i; };
/* ---------- the drawing board: a diagram and a sketch of code that grow as they talk ---------- */
let boardAt = null;
function drawingBoard(name, step) {
  const spec = CONFIG.boards?.[name]; if (!spec) return null;
  const before = boardAt?.name === name ? boardAt.step : 0; boardAt = { name, step };
  const box = el('div', 'board'); box.dataset.name = name; const sheet = el('div', 'sheet'), W = spec.width || 108, H = 46, at = {};
  if (spec.grid) {
    const grid = el('table', 'chart'), row = (cells, tag, fresh) => { const tr = el('tr', fresh ? 'new' : ''); cells.forEach(c => tr.append(el(tag, '', c))); grid.append(tr); return tr; };
    row(spec.grid.columns, 'th');
    const added = spec.grid.rows.filter(([from]) => from <= step).map(([from, ...cells]) => [row(cells, 'td', from === step), from]).filter(([, from]) => from > before).map(([tr]) => tr);
    sheet.classList.add('grid'); sheet.append(grid); box.append(sheet);
    const term = el('div', 'term editor'), lines = el('div', 'trace'); term.append(el('b', '', spec.file), lines, el('small', 'real', spec.real));
    spec.code.filter(([from]) => from <= step).forEach(([from, text]) => lines.append(el('div', 'line' + (from === step ? ' new' : ''), text))); box.append(term);
    requestAnimationFrame(() => { lines.scrollTop = lines.scrollHeight; });
    if (!calm && added.length) gsap.from(added, { opacity: 0, duration: .5, stagger: .2 });
    return box;
  }
  const svg = node('svg', { viewBox: '-4 0 366 320', class: 'flow drawing', role: 'img' }, sheet);
  const tip = node('marker', { id: 'btip', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 6, markerHeight: 6, orient: 'auto' }, node('defs', {}, svg));
  node('path', { d: 'M0 0L8 4L0 8z', fill: '#1c1b19' }, tip);
  const live = ([from, ...rest]) => from <= step, fresh = [];
  const nodes = spec.nodes.filter(n => live(n) && !(n[5] && step > n[5]));
  nodes.forEach(([from, id, col, row, label]) => at[id] = { x: 62 + col * 118, y: 34 + row * 84, label, from });
  spec.edges.filter(e => live(e) && !(e[2] && step > e[2])).forEach(([from, pair]) => {
    const [a, b] = pair.split('>').map(k => at[k]); if (!a || !b) return;
    const edge = (n, t) => { const dx = t.x - n.x, dy = t.y - n.y, k = Math.min(W / 2 / Math.abs(dx || 1e-6), H / 2 / Math.abs(dy || 1e-6)); return [n.x + dx * k, n.y + dy * k]; };
    const [x1, y1] = edge(a, b), [x2, y2] = edge(b, a);
    const path = node('path', { d: `M${x1} ${y1}L${x2} ${y2}`, class: 'link', 'marker-end': 'url(#btip)' }, svg); if (from > before) fresh.push(path);
  });
  Object.values(at).forEach((n, i) => { const g = node('g', { class: 'box c' + (i % 3) }, svg), lines = n.label.split('|');
    node('rect', { x: n.x - W / 2, y: n.y - H / 2, width: W, height: H, rx: 9 }, g);
    lines.forEach((t, k) => node('text', { x: n.x, y: n.y + 5 + (k - (lines.length - 1) / 2) * 16 }, g, t)); if (n.from > before) fresh.push(g); });
  (spec.notes || []).filter(n => n[0] <= step && !(n[4] && step > n[4])).forEach(([from, col, row, text]) => {
    const t = node('text', { x: 62 + col * 118, y: 34 + row * 84 - (row === 1 ? 30 : -38), class: 'tag' }, svg, text); if (from > before) fresh.push(t); });
  box.append(sheet);
  const code = (spec.code || []).filter(live);
  if (code.length) {
    const term = el('div', 'term editor'), lines = el('div', 'trace'); term.append(el('b', '', spec.file), lines, el('small', 'real', spec.real));
    code.forEach(([from, text]) => { const row = el('div', 'line' + (from === step ? ' new' : ''), text); lines.append(row); if (from > before) fresh.push(row); });
    box.append(term);
  }
  requestAnimationFrame(() => { const t = box.querySelector('.trace'); if (t) t.scrollTop = t.scrollHeight; });
  if (!calm && fresh.length) gsap.from(fresh, { opacity: 0, duration: .45, stagger: .14 });
  return box;
}
/* ---------- one test, watched: what was asked, what it did, what it said, and the verdict ---------- */
let testAt = null;
function testCard(id) {
  const spec = CONFIG.tests, run = spec?.runs[id]; if (!run) return null;
  const fresh = testAt !== id; testAt = id;
  const card = el('div', 'testcard'), dots = el('div', 'dots'); card.dataset.id = id;
  if (run.dots) spec.cases.forEach((name, i) => { const d = el('span', `dot ${run.dots[i]}${run.case === i ? ' on' : ''}`); d.append(el('i'), el('em', '', name)); dots.append(d); });
  if (run.dots) card.append(dots);
  if (run.case == null && !run.rows) { card.append(el('p', 'note', run.note)); return card; }
  const rows = (run.rows || [['Asked', run.asked], ['Was given', run.saw], ['Did', run.did], ['Said', run.said]]).map(([k, v]) => { const r = el('div', 'r'); r.append(el('small', '', k), el('span', '', v)); card.append(r); return r; });
  const verdict = el('div', 'verdict ' + (run.tone || run.verdict.toLowerCase())); verdict.append(el('b', '', run.verdict), el('span', '', run.why), el('small', '', `checked by ${run.by}`)); card.append(verdict);
  if (fresh && !calm) gsap.from([...rows, verdict], { opacity: 0, x: -14, duration: .35, stagger: .55 });
  return card;
}
function stay(selector, node, above, below) {
  const old = view.querySelector(':scope > ' + selector);
  if (!old || !node) return show(...[above, node, ...below].filter(Boolean));
  if (old !== node) { old.replaceChildren(...node.childNodes); old.className = node.className; }
  [...view.children].forEach(c => { if (c !== old) c.remove(); });
  old.before(above); old.after(...below);
}
/* ---------- drawn by hand: each new mark is drawn as it is said ---------- */
let sketchAt = null;
function handSketch(name, step) {
  const spec = CONFIG.sketches?.[name]; if (!spec) return null;
  const before = sketchAt?.name === name ? sketchAt.step : 0; sketchAt = { name, step };
  const box = el('div', 'board sketch'); box.dataset.name = name;
  const svg = node('svg', { viewBox: `0 0 ${spec.w} ${spec.h}`, role: 'img', 'aria-label': spec.title }, box), strokes = [], words = [];
  const wob = node('filter', { id: 'wob', x: '-5%', y: '-5%', width: '110%', height: '110%' }, node('defs', {}, svg));
  node('feTurbulence', { type: 'fractalNoise', baseFrequency: '.03', numOctaves: 2, result: 'n' }, wob);
  node('feDisplacementMap', { in: 'SourceGraphic', in2: 'n', scale: 3.5 }, wob);
  const ink = node('g', { filter: 'url(#wob)' }, svg);
  const line = (d, cls, fresh) => { const p = node('path', { d, class: 'ink ' + cls, pathLength: 1 }, ink); if (fresh) strokes.push(p); };
  const write = (x, y, text, cls, fresh, anchor) => { const t = node('text', { x, y, class: 'hand ' + (cls || ''), 'text-anchor': anchor || 'start' }, svg, text); if (fresh) words.push(t); };
  spec.items.filter(([from]) => from <= step).forEach(([from, kind, ...a]) => {
    const fresh = from > before;
    if (kind === 'box') { const [x, y, w, h, label] = a; line(`M${x} ${y + 3}L${x + w} ${y}L${x + w - 2} ${y + h}L${x + 2} ${y + h - 2}Z`, '', fresh); const rows = label.split('|'); rows.forEach((r, i) => write(x + w / 2, y + h / 2 + 7 + (i - (rows.length - 1) / 2) * 20, r, '', fresh, 'middle')); }
    else if (kind === 'arrow') { const [x1, y1, x2, y2] = a, ang = Math.atan2(y2 - y1, x2 - x1), tip = (d) => `L${x2 - 9 * Math.cos(ang + d)} ${y2 - 9 * Math.sin(ang + d)}`; line(`M${x1} ${y1}L${x2} ${y2}M${x2} ${y2}${tip(.5)}M${x2} ${y2}${tip(-.5)}`, '', fresh); }
    else if (kind === 'tick') line(`M${a[0] - 9} ${a[1]}l7 9l15 -19`, 'good', fresh);
    else if (kind === 'cross') line(`M${a[0] - 9} ${a[1] - 9}l18 18M${a[0] + 9} ${a[1] - 9}l-18 18`, 'bad', fresh);
    else if (kind === 'ring') { const [x, y, rx, ry] = a; line(`M${x - rx} ${y}C${x - rx} ${y - ry * 1.3} ${x + rx} ${y - ry * 1.3} ${x + rx} ${y}S${x - rx} ${y + ry * 1.4} ${x - rx + 6} ${y - 6}`, 'bad', fresh); }
    else if (kind === 'bar') { const [x, base, h, label] = a; line(`M${x} ${base}L${x + 1} ${base - h}L${x + 34} ${base - h + 2}L${x + 33} ${base}Z`, 'fill', fresh); write(x + 17, base + 22, label, '', fresh, 'middle'); }
    else { const [x, y, text, cls] = a; write(x, y, text, cls, fresh); }
  });
  if (!calm) { gsap.fromTo(strokes, { strokeDasharray: 1, strokeDashoffset: 1 }, { strokeDashoffset: 0, duration: .7, stagger: .18, ease: 'power1.inOut' }); gsap.from(words, { opacity: 0, duration: .5, stagger: .1, delay: .25 }); }
  return box;
}
/* ---------- a sticky note that stays up: what to measure. The one that failed is marked ---------- */
function pin(name, upTo) {
  document.getElementById('sticky')?.remove(); const spec = CONFIG.pins?.[name]; if (!spec) return;
  const note = el('aside'); note.id = 'sticky'; note.setAttribute('aria-label', spec.title); note.append(el('b', '', spec.title));
  spec.items.slice(0, upTo).forEach(([key, title, hint], i) => { const row = el('div', i + 1 === upTo ? 'new' : ''); row.dataset.key = key; row.append(el('strong', '', `${i + 1} ${title}`), el('span', '', hint)); note.append(row); });
  if (upTo > spec.items.length) note.append(el('em', '', spec.foot));
  document.getElementById('app').append(note);
  if (!calm) gsap.from(upTo > spec.items.length ? note.lastChild : note.querySelector('.new') || note, { opacity: 0, x: -16, duration: .45 });
}
const pinFail = (key) => document.querySelectorAll('#sticky [data-key]').forEach(row => row.classList.toggle('failed', row.dataset.key === key));
const isArt = (n) => n?.matches?.('img.art, .call');
const pictureOf = (n) => (n.matches('.call') ? n.querySelector('img') : n)?.getAttribute('src');
/* a copy of the old picture, left where it was, fades away over the new one */
function ghost(old) {
  if (calm || !old.isConnected) return; const app = document.getElementById('app'), a = app.getBoundingClientRect(), r = old.getBoundingClientRect(), g = old.cloneNode(true);
  g.className += ' ghost'; Object.assign(g.style, { left: r.left - a.left + 'px', top: r.top - a.top + 'px', width: r.width + 'px', height: r.height + 'px' });
  app.append(g); gsap.to(g, { opacity: 0, duration: .7, ease: 'power1.inOut', onComplete: () => g.remove() });
}
const show = (...nodes) => {
  const old = [...view.children].find(isArt), next = nodes.find(isArt), same = old && next && old.tagName === next.tagName && pictureOf(old) === pictureOf(next);
  if (old && !same) ghost(old);
  [...view.children].forEach(c => { if (!(same && c === old)) c.remove(); });
  if (same) {   // never detach it: put the other things around it
    old.classList.toggle('small', next.classList.contains('small'));
    const at = nodes.indexOf(next); old.before(...nodes.slice(0, at)); view.append(...nodes.slice(at + 1));
  } else view.append(...nodes);
  const fresh = nodes.filter(n => !(same && n === next));
  gsap.fromTo(fresh, { opacity: 0, y: (i, n) => (isArt(n) ? 0 : 8) }, { opacity: 1, y: 0, duration: (i, n) => (calm ? 0 : isArt(n) ? .7 : .35), stagger: .05 });
};

/* ---------- fetch and decode every picture before it is needed ---------- */
const ready = new Map();
function preload(src) {
  if (!ready.has(src)) { const i = new Image(); i.src = src; ready.set(src, i.decode().then(() => i, () => null)); }
  return ready.get(src);
}
async function preloadAll(srcs, progress) {
  let done = 0; await Promise.all(srcs.map(s => preload(s).then(() => progress(++done / srcs.length))));
}
const scenePictures = () => Object.keys(CONFIG.artMood || {}).filter(id => id !== 'cover').map(artSrc);
let bookBtn = null;
const controls = (...items) => { bar.textContent = ''; items.forEach(([t, f]) => { const b = el('button', '', t); b.onclick = () => f(b); bar.append(b); });
  const extras = el('span', 'extras'); extras.append(el('i', 'sep')); if (bookBtn) extras.append(bookBtn); bar.append(extras); };   // the book: apart from play controls

/* ---------- sound ---------- */
const howl = (src, extra = {}) => new Howl({ src: [src], ...extra });
const soundSrc = (name) => `s/${name}.${CONFIG.soundType || 'mp3'}`;
const sfx = {};
function startMusic() { if (!music && CONFIG.music) { music = howl(soundSrc(CONFIG.music), { loop: true, volume: 0 }); music.play(); } }
const musicTo = (v) => { if (music) music.fade(music.volume(), soundOn ? v : 0, 900); };
const playSfx = (name) => { const h = sfx[name]; if (!h || !soundOn) return 0; h.play(); effects.push(h); return h.duration(); };
let turn = 0;   // every new line, skip or jump takes a new turn; a clip that loads late has lost its turn
const hush = () => { turn++; effects.forEach(h => h.stop()); effects = []; voice?.stop(); };
/* plays the recording for a line; returns how long it lasts, and a promise for its end */
function speak(key, text) {
  const reading = 1 + text.length * .055, src = VOICES[key];
  if (!src) return Promise.resolve({ seconds: reading, done: () => wait(reading) });
  voice?.stop(); const mine = ++turn;
  return new Promise(resolve => {
    const clip = howl(src, {
      onload: () => {
        if (mine !== turn) { clip.unload(); return resolve({ seconds: 0, done: () => Promise.resolve() }); }
        let finish; const ended = new Promise(r => finish = r); clip.once('end', finish); clip.play(); resolve({ seconds: clip.duration(), done: () => ended });
      },
      onloaderror: () => resolve({ seconds: reading, done: () => wait(reading) }),
    });
    voice = clip;
  });
}
soundBtn.onclick = () => { soundOn = !soundOn; soundBtn.textContent = soundOn ? '♪ ON' : '♪ OFF'; soundBtn.classList.toggle('off', !soundOn); if (!soundOn) effects.forEach(h => h.stop()); musicTo(.7); };

/* ---------- the pencil ---------- */
function notebook(head, text) {
  const pad = el('div'); pad.id = 'pad'; const c = document.createElement('canvas'); c.width = 800; c.height = 720; pad.append(c);
  pad.insertAdjacentHTML('beforeend', '<svg id="pencil" viewBox="0 0 100 100" aria-hidden="true"><path d="M2 98 L12 74 L26 88 Z" fill="#e9cfa0"/><path d="M2 98 L6 88 L12 94 Z" fill="#33302c"/><path d="M12 74 L72 14 L86 28 L26 88 Z" fill="#e2a431"/><path d="M72 14 L78 8 L92 22 L86 28 Z" fill="#b9bec4"/><path d="M78 8 Q86 0 94 8 Q100 16 92 22 Z" fill="#c4432f"/></svg>');
  const g = c.getContext('2d'), pencil = pad.querySelector('#pencil');
  // a long note is written smaller, so the whole of it stays on the page
  let size = 52, line = 72, rows;
  const font = () => { g.font = `500 ${size}px Caveat, cursive`; };
  for (;;) {
    font(); rows = ['']; text.split(' ').forEach(w => { const t = rows.at(-1) ? rows.at(-1) + ' ' + w : w; if (g.measureText(t).width > 620 && rows.at(-1)) rows.push(w); else rows[rows.length - 1] = t; });
    if (rows.length * line <= 540 || size <= 28) break;
    size -= 2; line = Math.round(size * 1.38);
  }
  const total = rows.join('').length;
  const draw = (count) => {
    g.fillStyle = '#f9f5e8'; g.fillRect(0, 0, 800, 720); g.strokeStyle = 'rgba(45,111,115,.25)'; g.lineWidth = 2; for (let y = 180 + 10; y < 710; y += line) { g.beginPath(); g.moveTo(40, y); g.lineTo(760, y); g.stroke(); }
    g.strokeStyle = 'rgba(184,70,47,.45)'; g.beginPath(); g.moveTo(96, 0); g.lineTo(96, 720); g.stroke();
    g.fillStyle = '#b8462f'; g.font = '700 62px Caveat, cursive'; g.fillText(head, 120, 104);
    font(); g.fillStyle = '#22303a'; let left = count, tip = [120, 170];
    rows.forEach((r, i) => { if (left <= 0) return; const part = r.slice(0, left); left -= r.length; const y = 180 + i * line; g.fillText(part, 120, y); tip = [120 + g.measureText(part).width, y]; });
    const k = c.clientWidth / 800; gsap.set(pencil, { x: tip[0] * k - 2, y: tip[1] * k - 106 + (Math.floor(count) % 2 ? 3 : -2) });
  };
  const write = (seconds) => { const at = { n: 0 }; draw(0); return gsap.timeline().to(at, { n: total, duration: calm ? .1 : seconds, ease: 'none', onUpdate: () => draw(at.n) }).to(pencil, { opacity: 0, duration: .4 }); };
  return { pad, write };
}

/* ---------- her notes ---------- */
const heard = new Set(); let allNotes = [], reached = 0;
function mindMap() {
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
  const add = (tag, a, text) => { const n = document.createElementNS(NS, tag); for (const k in a) n.setAttribute(k, a[k]); if (text) n.textContent = text; svg.append(n); return n; };
  let y = 74;
  const knots = [...dial.querySelectorAll('button')].map(b => b.dataset.knot);
  const boxes = (CONFIG.map || []).map(b => ({ ...b, at: knots.indexOf(b.after) })).map((b, i) => { const h = Math.max(48, b.leaves.length * 22 + 8), top = y; y += h + 18; return { ...b, mid: top + h / 2, top, left: i % 2 === 1 }; });
  svg.setAttribute('viewBox', `0 0 400 ${y}`);
  add('path', { d: `M 200 52 C 194 ${y / 3}, 206 ${y / 1.6}, 200 ${y - 30}`, fill: 'none', stroke: '#1c1b19', 'stroke-width': 3, 'stroke-linecap': 'round' });
  add('ellipse', { cx: 200, cy: 30, rx: 112, ry: 26, fill: '#fffaf0', stroke: '#1c1b19', 'stroke-width': 2.5 });
  add('text', { x: 200, y: 38, 'text-anchor': 'middle', class: 'hub' }, CONFIG.mapHub);
  boxes.forEach(b => {
    const known = reached >= b.at, dir = b.left ? -1 : 1, end = b.left ? 'end' : 'start', x = 200 + dir * 34, color = known ? b.color : '#b4ada0';
    add('path', { d: `M 200 ${b.mid - 22} C ${200 + dir * 8} ${b.mid - 4}, ${200 + dir * 14} ${b.mid}, ${x - dir * 4} ${b.mid}`, fill: 'none', stroke: color, 'stroke-width': 3, 'stroke-linecap': 'round' });
    add('text', { x, y: known ? b.top + 14 : b.mid + 6, 'text-anchor': end, class: 'branch', fill: color }, known ? b.title : '?');
    if (known) b.leaves.forEach((l, k) => add('text', { x: x + dir * 10, y: b.top + 36 + k * 21, 'text-anchor': end, class: 'leaf' }, l));
  });
  return svg;
}
const notesBtn = el('button', '', '✎ NOTES'); notesBtn.id = 'notesBtn';
function openNotes() {
  const wasPaused = paused; setPaused(true);
  const sheet = el('div'); sheet.id = 'notes';
  const close = el('button', '', 'BACK TO THE STORY'); close.onclick = () => { sheet.remove(); if (!wasPaused) setPaused(false); };
  sheet.append(el('h3', '', CONFIG.notesTitle), mindMap());
  const shown = allNotes.filter(n => n.part < reached || heard.has(n.text));
  shown.forEach(n => { sheet.append(el('h4', '', n.head), el('p', 'jot', n.text)); });
  if (!shown.length) sheet.append(el('p', 'jot', 'Nothing written yet. Keep listening.'));
  sheet.append(close); document.getElementById('app').append(sheet);
}
notesBtn.onclick = openNotes;

const scenes = 'side';
document.documentElement.dataset.scenes = scenes; document.documentElement.dataset.buttons = 'clay'; document.documentElement.dataset.look = 'clay';

/* ---------- what has been built so far: its parts light up as the story builds them ---------- */
const mapLabel = () => CONFIG.agentMapTitle || 'The agent';
const hasCode = (knot) => typeof CODE !== 'undefined' && !!CODE.parts[knot];
const mapBtn = el('button', '', '◈ THE AGENT'); mapBtn.id = 'mapBtn';
mapBtn.onclick = () => {
  const wasPaused = paused; setPaused(true);
  const sheet = el('div'); sheet.id = 'agentmap'; const knots = [...dial.querySelectorAll('button')].map(b => b.dataset.knot);
  const leave = () => { sheet.remove(); if (!wasPaused) setPaused(false); };
  const all = CONFIG.agentMap.flatMap(g => g[1]), built = all.filter(([k]) => knots.indexOf(k) <= reached && reached > 0).length;
  const close = el('button', 'close', 'BACK TO THE STORY'); close.onclick = leave;
  sheet.append(el('h3', '', `${mapLabel()} so far`), el('p', '', `${built} of ${all.length} pieces built. Tap one to hear why it was needed, or see its code.`));
  CONFIG.agentMap.forEach(([group, items]) => {
    const row = el('section'); row.append(el('h4', '', group)); const chips = el('div', 'chips');
    items.forEach(([knot, label]) => {
      const have = knots.indexOf(knot) <= reached && reached > 0, chip = el('div', 'chip' + (have ? ' have' : '') + (knot === codeKnot ? ' now' : ''));
      const go = el('button', '', label); go.onclick = () => { leave(); play(knot); }; chip.append(go);
      if (typeof CODE !== 'undefined' && CODE.parts[knot]) { const c = el('button', 'src', '{ }'); c.title = 'Code for ' + label; c.onclick = () => { sheet.remove(); codeKnot = knot; openCode(); }; chip.append(c); }
      chips.append(chip);
    });
    row.append(chips); sheet.append(row);
  });
  sheet.append(close); document.getElementById('app').append(sheet);
};

/* ---------- show me the code ---------- */
const tools = el('div'); tools.id = 'tools'; const codeBtn = el('button', '', '{ } CODE'); codeBtn.id = 'codeBtn'; codeBtn.hidden = true; codeBtn.title = 'Show me the code'; const aboutBtn = el('button'); aboutBtn.id = 'aboutBtn'; aboutBtn.setAttribute('aria-label', 'About the author');
const aboutWords = [el('span', 'who-a', 'THE AUTHOR'), el('span', 'who-b', 'THE AUTHOR')]; aboutBtn.append(...aboutWords); aboutBtn.onclick = () => play('about');
tools.append(notesBtn, mapBtn, codeBtn, soundBtn);
const people = el('div'); people.id = 'people'; people.append(aboutBtn);   // top left is about the author, top right is for reading
document.getElementById('app').append(people, tools);
let codeKnot = '';
let shownFile = '';
function showCodeButton(knot) {
  codeKnot = knot; const part = typeof CODE !== 'undefined' && CODE.parts[knot]; codeBtn.hidden = !part;
  if (!part || part.open === shownFile || run === 0) return;
  shownFile = part.open; codeBtn.classList.remove('new'); void codeBtn.offsetWidth; codeBtn.classList.add('new');
  document.getElementById('toast')?.remove();
  const toast = el('button', '', `New code: ${part.open.replace('src/', '')}  ↗`); toast.id = 'toast'; toast.onclick = () => { toast.remove(); openCode(); };
  document.getElementById('app').append(toast); setTimeout(() => toast.remove(), 6000);
}
function openCode() {
  const part = CODE.parts[codeKnot], wasPaused = paused; if (!part) return; setPaused(true);
  const sheet = el('div'); sheet.id = 'code';
  const top = el('div', 'tabs'), tree = el('div', 'tree'), pre = el('pre'), name = el('div', 'path');
  const open = (path) => { pre.textContent = CODE.files.find(f => f.path === path).content; pre.scrollTo(0, 0); name.textContent = path; tree.hidden = true;
    tree.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.path === path)); };
  let folder = '';
  CODE.files.forEach(f => {
    const bits = f.path.replace('src/', '').split('/'), file = bits.pop(), dir = bits.join('/');
    if (dir !== folder) { folder = dir; tree.append(el('div', 'folder', dir + '/')); }
    const b = el('button', '', file); b.dataset.path = f.path; b.onclick = () => open(f.path); tree.append(b);
  });
  const files = el('button', '', '☰ ALL FILES'); files.onclick = () => { tree.hidden = !tree.hidden; };
  const here = el('button', '', 'THIS PART'); here.onclick = () => open(part.open);
  top.append(files, here);
  if (CODE.files.some(f => f.path === CONFIG.codeReadme)) { const whole = el('button', '', 'THE WHOLE PROJECT'); whole.onclick = () => open(CONFIG.codeReadme); top.append(whole); }
  const run = el('a', 'runit', '▶ RUN IT IN BROWSERCODE ↗'); run.href = part.url; run.target = '_blank'; run.rel = 'noopener';
  const close = el('button', '', 'BACK TO THE STORY'); close.onclick = () => { sheet.remove(); if (!wasPaused) setPaused(false); };
  sheet.append(top, name, tree, pre, ...(CONFIG.runInBrowser === false ? [] : [run]), el('p', 'hint', CONFIG.codeHint || 'Runs without a key, using stand-in replies. Add your key in .env for a real model.'), close);
  document.getElementById('app').append(sheet); open(part.open);
}
codeBtn.onclick = openCode;
window.__code = { showCodeButton, openCode };

/* ---------- before we start ---------- */
const startAs = 'popup';
function welcome() {
  document.getElementById('start')?.remove();
  if (startAs === 'page') { leaveCover(); controls(); document.documentElement.dataset.mood = 'arrive'; }
  const t = CONFIG.times, back = el('div'); back.id = 'start'; back.className = startAs; const ready = CONFIG.ready || {};
  const card = el('div', 'recap ready'); card.setAttribute('role', 'dialog'); card.setAttribute('aria-label', 'Before we start');
  const pic = ready.picture ? Object.assign(el('img'), { alt: '', src: ready.picture }) : null; pic && (pic.onerror = () => pic.remove());
  const head = el('div', 'head'), words = el('div'); words.append(el('h3', '', ready.title || 'Coffee and headphones check'), el('p', '', ready.text || 'Headphones on, pour something warm. You listen, and now and then it asks what you would do.')); head.append(...[pic, words].filter(Boolean));
  const test = el('button', 'test', '♪ TEST THE SOUND'); test.onclick = () => { startMusic(); playSfx(ready.testSound || 'phone'); };
  card.append(head, test);
  const go = (knot) => { back.remove(); play(knot || undefined); };
  CONFIG.bookCards.forEach((b, i) => {
    const k = el('button', 'book'), mins = t?.[i]; k.append(el('small', '', b.locked ? `⏳ BOOK ${b.n} · STILL BEING BUILT` : `BOOK ${b.n}${mins ? ` · ABOUT ${mins} MINUTES` : ''}`), el('b', '', b.title), el('em', '', b.tag)); if (!b.locked) k.append(el('span', '', b.builds)); k.disabled = !!b.locked; if (b.locked) k.classList.add('locked'); else k.onclick = () => go(b.start); card.append(k);
  });
  const linked = fromAddress(); const at = linked || store.get('at');
  const was = [...dial.querySelectorAll('button')].find(b => b.dataset.knot === at);
  if (was) { const c = el('button', 'carry', `${linked ? 'OPEN' : 'CARRY ON FROM'} ${was.dataset.n} · ${was.dataset.title}`); c.onclick = () => go(at); card.append(c); }
  card.append(el('p', 'small', 'Stop whenever you like. It remembers where you were.'));
  if (matchMedia('(hover: hover)').matches) card.append(el('p', 'small', 'Space pauses, → skips, ? shows all the keys.'));
  const close = el('button', 'x', '✕'); close.setAttribute('aria-label', 'Close'); close.onclick = () => back.remove(); if (startAs === 'popup') card.append(close);
  back.append(card); back.onclick = (e) => { if (e.target === back && startAs === 'popup') back.remove(); };
  document.getElementById('app').append(back); gsap.from(card, { opacity: 0, y: 24, duration: calm ? 0 : .35 });
}
/* two bands, like a radio: pick a book and the dial shows its chapters. Pick it again to start it. */
function bands() {
  const all = [...dial.querySelectorAll('button')], starts = CONFIG.bookCards.filter(book => !book.locked).map(book => all.findIndex(b => b.dataset.knot === book.first));
  all.forEach((b, i) => { if (b.dataset.knot === 'about') return b.classList.add('extra'); b.dataset.book = Math.max(0, starts.filter(s => s <= i).length - 1); });
  // one button for all the books: it shows the one you are in, and opens a list
  const k = el('button'), menu = el('div'), app = document.getElementById('app'); k.id = 'bookBtn'; menu.id = 'bookMenu'; menu.hidden = true;
  k.append(el('span', '', 'BOOK '), el('b', '', '1'), el('span', '', ' ▾')); k.setAttribute('aria-haspopup', 'true');
  const open = (v) => { menu.hidden = !v; if (v) { const r = k.getBoundingClientRect(), base = app.getBoundingClientRect();   // open above the button, on screen
    menu.style.left = Math.max(8, Math.min(r.left - base.left + r.width / 2 - menu.offsetWidth / 2, base.width - menu.offsetWidth - 8)) + 'px'; menu.style.bottom = base.bottom - r.top + 12 + 'px'; } k.setAttribute('aria-expanded', v); tip.hidden = true; };
  CONFIG.bookCards.forEach((book, i) => {
    const item = el('button'); item.append(el('small', '', book.locked ? `⏳ BOOK ${i + 1} · STILL BEING BUILT` : `BOOK ${i + 1} · ${book.tag}`), el('b', '', book.title));
    item.disabled = !!book.locked; if (!book.locked) item.onclick = () => { open(false); tune(i); play(book.start || undefined); }; menu.append(item);
  });
  k.onclick = () => open(menu.hidden);
  document.addEventListener('pointerdown', e => { if (!menu.contains(e.target) && !k.contains(e.target)) open(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') open(false); });
  bookBtn = k; app.append(menu); tune(0); bar.querySelector('.extras')?.append(k);
}
function tune(i) {
  dial.querySelectorAll('button').forEach(b => b.classList.toggle('other', b.dataset.book !== String(i))); const k = document.getElementById('bookBtn');
  if (k) { k.querySelector('b').textContent = i + 1; k.setAttribute('aria-label', `Book ${i + 1}: ${CONFIG.bookCards[i].title}. Choose a book`); document.querySelectorAll('#bookMenu button').forEach((b, n) => b.classList.toggle('on', n === i)); }
  centreDial();
}
const markBook = () => { const on = dial.querySelector('button.on'); if (on && !on.classList.contains('extra')) tune(+on.dataset.book); };

/* ways to reach the author, from config.links. A link with no address yet says so instead of going nowhere. */
const ICONS = {
  github: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 .5C5.37.5 0 5.78 0 12.29c0 5.2 3.44 9.6 8.2 11.16.6.11.82-.25.82-.56v-2.17c-3.34.71-4.04-1.4-4.04-1.4-.55-1.36-1.33-1.72-1.33-1.72-1.09-.73.08-.72.08-.72 1.2.08 1.84 1.21 1.84 1.21 1.07 1.8 2.8 1.28 3.49.98.11-.76.42-1.28.76-1.58-2.67-.3-5.47-1.31-5.47-5.83 0-1.29.47-2.34 1.23-3.17-.12-.3-.53-1.5.12-3.13 0 0 1-.32 3.3 1.21a11.6 11.6 0 0 1 6 0c2.3-1.53 3.3-1.21 3.3-1.21.65 1.63.24 2.83.12 3.13.77.83 1.23 1.88 1.23 3.17 0 4.53-2.81 5.53-5.49 5.82.43.37.82 1.1.82 2.22v3.29c0 .32.21.69.83.56A12.01 12.01 0 0 0 24 12.29C24 5.78 18.63.5 12 .5z"/></svg>',
};
function contactRow() {
  const app = document.getElementById('app'), links = Object.entries(CONFIG.links || {}); if (document.getElementById('contact') || !links.length) return;
  const row = el('div'); row.id = 'contact';
  links.forEach(([key, { url, label }]) => {
    const link = el(url ? 'a' : 'button', 'link ' + key); link.title = label; link.setAttribute('aria-label', label);
    if (ICONS[key]) { link.innerHTML = ICONS[key]; link.classList.add('round'); } else link.textContent = label;
    if (url) { link.href = url; link.target = '_blank'; link.rel = 'noopener'; }
    else link.onclick = () => { const r = link.getBoundingClientRect(), base = app.getBoundingClientRect(); bubble(Math.max(70, r.left - base.left + r.width / 2), r.top - base.top, 'Coming soon'); };
    row.append(link);
  });
  app.append(row);
}
/* the last page: a thank you, then the author's pictures (config.slides) and links */
function aboutLinks() {
  const mine = run, app = document.getElementById('app'), thanks = el('h1', 'thanks', CONFIG.about?.thanks || 'Thanks for visiting');
  const pop = () => { contactRow(); if (!calm && document.getElementById('contact')) gsap.from('#contact .link', { scale: 0, duration: .6, ease: 'back.out(2)' }); };
  controls(['START THE STORY', welcome]); show(thanks);
  if (!CONFIG.slides?.length) return pop();
  gsap.to(thanks, { opacity: 0, y: -16, delay: 2.4, duration: calm ? 0 : .8, onComplete: () => { if (mine !== run || !thanks.isConnected) return; app.classList.add('ended'); slideshow(mine); gsap.delayedCall(1.2, () => { if (mine === run) pop(); }); } });
}
function slideshow(mine) {
  const box = el('figure', 'slides'), frame = el('div', 'frame'), caption = el('figcaption');
  const slides = CONFIG.slides.map(([src, words]) => {
    const img = el('img'); img.src = src; img.alt = words;
    frame.append(img); return { img, words };
  });
  box.append(frame, caption); show(box);
  let at = -1;
  const next = () => {
    if (mine !== run || !box.isConnected) return;
    at = (at + 1) % slides.length; const { img, words } = slides[at]; caption.textContent = words;
    slides.forEach(s => gsap.to(s.img, { opacity: s.img === img ? 1 : 0, duration: calm ? 0 : 1 }));
    if (!calm) gsap.fromTo(img, { scale: 1 }, { scale: 1.07, duration: 5, ease: 'none' });
    gsap.delayedCall(4, next);
  };
  next();
}

/* ---------- the address says where you are: #book2-lost-thread ---------- */
function bookOf(knot) {   // which book a chapter falls in, by where it sits in the script
  const at = (k) => script.search(new RegExp(`^=== ${k} ===`, 'm')), here = at(knot);
  return CONFIG.bookCards.reduce((found, book, i) => (book.start && here >= at(book.start) ? i : found), 0);
}
const addressOf = (knot) => (knot === 'about' ? 'about' : `book${bookOf(knot) + 1}-${knot.replace(/_/g, '-')}`);
function fromAddress() {
  const knot = location.hash.slice(1).replace(/^book\d-/, '').replace(/-/g, '_');
  return knot && [...dial.querySelectorAll('button')].some(b => b.dataset.knot === knot) ? knot : null;
}
function setAddress(knot) { try { history.replaceState(null, '', '#' + addressOf(knot)); } catch {} }
addEventListener('hashchange', () => { const knot = fromAddress(); if (knot) play(knot); });

/* ---------- playing the script ---------- */
const mark = (name) => [...dial.querySelectorAll('button')].forEach(b => b.classList.toggle('on', b.dataset.knot === name));
let paused = false;
function setPaused(v, b) { paused = v; if (b) b.textContent = v ? 'GO ON' : 'PAUSE'; if (v) { gsap.globalTimeline.pause(); Howler.ctx?.suspend(); } else { Howler.ctx?.resume(); gsap.globalTimeline.resume(); } }

let script = '';
function sceneAt(knot) {   // the last picture and place named before this chapter in the script
  const at = knot ? script.search(new RegExp(`^=== ${knot} ===`, 'm')) : 0, before = script.slice(0, Math.max(at, 0));
  const last = (re) => [...before.matchAll(re)].pop()?.[1].trim() || null;
  return { art: last(/# art: (\w+)/g), mood: last(/# mood: (\w+)/g), place: last(/# place: ([^#\n]+)/g) || '' };
}
async function play(knot) {
  document.getElementById('app').classList.toggle('about', knot === 'about'); document.getElementById('app').classList.remove('ended'); document.getElementById('contact')?.remove();
  const mine = ++run; setPaused(false); hush(); startMusic(); leaveCover();
  if (knot !== 'about') tune(knot ? bookOf(knot) : 0);   // the book button follows at once, not only at the next heading
  const opening = knot && CONFIG.bookCards.find(b => b.start === knot); if (opening) setAddress(opening.first);
  const scene = sceneAt(knot); ({ art, place } = scene); setScene(scene.mood || 'cover', art); laptop = null; onScreen = false; drawn = null; boardAt = null; testAt = null; sketchAt = null; document.getElementById('sticky')?.remove(); codeBtn.hidden = true; story.ResetState(); if (knot) story.ChoosePathString(knot);
  while (true) {
    while (story.canContinue) {
      const raw = story.Continue().trim(), tags = story.currentTags || [];
      const tag = (name) => tags.find(t => t.startsWith(name + ':'))?.slice(name.length + 1).trim();
      const part = tag('part');
      if (part) { document.getElementById('sticky')?.remove(); laptop = null; onScreen = false; const [, title, sub] = part.split('/').map(s => s.trim()); mark(tag('knot') || story.state.currentPathString?.split('.')[0]); markByTitle(title); controls(); musicTo(.7); show(el('h1', '', title), el('h2', '', sub)); await wait(2); if (mine !== run) return; }
      const card = tag('card');
      if (card) { const [title, sub] = card.split('/').map(s => s.trim()); controls(); musicTo(.9); show(el('h2', '', title), el('h1', '', sub)); await wait(3); if (mine !== run) return; }
      const flow = tag('flow'), via = tag('via'); if (!via) thread = null;
      place = tag('place') || place;
      art = tag('art') || art; setScene(tag('mood'), tag('art') || art);
      if (tags.includes('screen')) onScreen = true; if (tag('screen') === 'off') onScreen = false;
      const m = raw.match(new RegExp(`^(${[...Object.keys(CONFIG.speakers).filter(k => k !== 'NOTE'), 'PROMPT', 'SET'].join('|')}|NOTE [^:]+):\\s*(.+)$`));
      if (!m) continue;
      const [, who, text] = m, note = who.startsWith('NOTE');
      if (who !== 'SET') laptop?.thinking(false);   // the dots go once someone speaks
      let skip; const skipped = new Promise(r => skip = r);
      if (onScreen && !flow && ['TYPE', 'PROMPT', 'SET', 'HELPER'].includes(who)) {
        controls(['PAUSE', (b) => setPaused(!paused, b)], ['SKIP', () => { setPaused(false); hush(); skip(); }]);
        musicTo(tags.includes('quiet') ? 0 : .7); showLaptop();
        if (who === 'SET') { const seen = tag('table')?.split(' '); if (seen) laptop.table(seen[0], seen[1]); laptop.say('working…'); laptop.step(text, tag('agent'), tag('pass'), tag('got'), tag('wrote')); laptop.thinking(true); await Promise.race([wait(1 + (text.length + (tag('got') || '').length + (tag('wrote') || '').length) * .04), skipped]); }
        else if (who === 'PROMPT') { playSfx('keys'); laptop.say('reading its instructions'); const row = laptop.add('prompt', ''); await Promise.race([laptop.type(row, text), skipped]); row.turn++; row.textContent = text; await Promise.race([wait(.5), skipped]); }
        else if (who === 'TYPE') {
          playSfx('keys'); await Promise.race([laptop.type(laptop.field, text), skipped]); if (mine !== run) return; laptop.field.turn++; laptop.field.textContent = text;
          laptop.say('a message is waiting'); showLaptop(el('div', 'who', 'PRESS SEND')); laptop.run.disabled = false;
          await new Promise(r => { laptop.run.onclick = r; skip = r; }); if (mine !== run) return;
          const after = new Promise(r => skip = r);
          laptop.run.disabled = true; laptop.field.textContent = ''; laptop.newTurn(); laptop.add('them', text); laptop.say('reading…'); showLaptop(); laptop.thinking(true);
          const said = await speak(`${who}: ${text}`, text); await Promise.race([said.done(), after]); if (mine !== run) return; await Promise.race([wait(.4), after]); if (mine !== run) return; continue;
        } else {
          const said = await speak(`${who}: ${text}`, text); if (mine !== run) return;
          laptop.say('replying'); const row = laptop.add('bot' + (tags.includes('draft') ? ' draft' : ''), ''); laptop.type(row, text); await Promise.race([said.done(), skipped]); row.turn++; row.textContent = text;
        }
        if (mine !== run) return; await Promise.race([wait(.4), skipped]); if (mine !== run) return; continue;
      }
      // a quoted saying goes on its own line, in quotation marks
      const shown = tags.includes('quote') ? text.replace(/^(.*?[.!?])\s+(.*)$/, '$1\n“$2”') : text;
      const style = [who, who === 'HELPER' && 'machine', who === CONFIG.narrator && 'narrator', shown !== text && 'quoted'].filter(Boolean).join(' ');
      const words = () => [speaker(who), el('p', style, shown)];
      const boardTag = tag('board')?.split(' ');
      const sheet = tag('table')?.split(' '); if (sheet && onScreen) { laptop ||= makeChat(); showLaptop(); laptop.table(sheet[0], sheet[1]); }   // a spoken line can show it too
      const pinned = tag('pin')?.split(' '); if (pinned) pin(pinned[0], +pinned[1]);
      if (tag('test')) { const tests = CONFIG.tests, dim = tests?.runs[tag('test')]?.dim; if (!document.getElementById('sticky') && dim && tests.pin) pin(tests.pin, CONFIG.pins[tests.pin].items.length + 1); pinFail(dim); }
      const testTag = tag('test'), sketchTag = tag('sketch')?.split(' ');
      const line = () => sketchTag && !note ? stay(`.board[data-name="${sketchTag[0]}"]`, handSketch(sketchTag[0], +sketchTag[1]), el('div', 'place', place), words())
        : testTag && !note ? (view.querySelector(`:scope > .testcard[data-id="${testTag}"]`) ? stay('.testcard', view.querySelector(':scope > .testcard'), el('div', 'place', place), words()) : show(el('div', 'place', place), ...[testCard(testTag)].filter(Boolean), ...words()))
        : boardTag && !note ? stay(`.board[data-name="${boardTag[0]}"]`, drawingBoard(boardTag[0], +boardTag[1]), el('div', 'place', place), words())
        : via === 'text' && !note ? message(who, text)
        : via === 'video' && !flow && !note ? show(videoCall(), el('div', 'place', place), ...words())
        : flow && !note ? (drawn?.name === flow && drawn.svg.isConnected ? [...view.children].slice(1).forEach(c => c.remove()) || view.append(...words()) : show(...[flowChart(flow)].filter(Boolean), ...words()))
        : sheet && CONFIG.tables?.[sheet[0]] && !onScreen && !note ? (view.querySelector(`:scope > .solo[data-name="${sheet[0]}"]`) || show(el('div', 'place', place), Object.assign(sheetCard(CONFIG.tables[sheet[0]], sheet[1]), { className: 'sheetcard solo' }), ...words()), view.querySelector(':scope > .solo') && (view.querySelector(':scope > .solo').dataset.name = sheet[0]))
        : onScreen && !note ? showLaptop(...words())
        : show(...[painting()].filter(Boolean), el('div', 'place', place), ...words());
      controls(['PAUSE', (b) => setPaused(!paused, b)], ['SKIP', () => { setPaused(false); hush(); skip(); }]);
      musicTo(tags.includes('quiet') ? 0 : note ? 1 : .7);
      // "# sfx: door" plays, then the line. "# sfx: rain overlap" plays under the line
      const [effect, how] = tag('sfx')?.split(' ') || [], lead = effect && how !== 'overlap' ? playSfx(effect) : 0;
      if (how === 'overlap') playSfx(effect);
      let pad;
      if (note) { heard.add(text); pad = notebook(who.slice(5), text); show(el('div', 'place', place), pad.pad); }
      else if (!lead) line();
      if (lead) { await Promise.race([wait(lead), skipped]); if (mine !== run) return; if (!note) line(); }
      const said = await speak(`${who}: ${text}`, text); if (mine !== run) return;
      if (note) { playSfx('pencil'); pad.write(said.seconds); }
      await Promise.race([said.done(), skipped]); if (mine !== run) return;
      await Promise.race([wait(note ? 1.6 : .4), skipped]); if (mine !== run) return;
      const recap = tag('recap');
      if (recap && CONFIG.recaps?.[recap]) { await showRecap(CONFIG.recaps[recap]); if (mine !== run) return; }
      if (tags.includes('think')) {   // the listener's turn: nothing moves until they tap
        view.append(el('div', 'place think', 'YOUR TURN · WHAT WOULD YOU SAY?'));
        await new Promise(r => controls(["I'VE HAD A THINK", r])); if (mine !== run) return; controls();
      }
    }
    if (!story.currentChoices.length) break;
    controls(); musicTo(.7);
    const picked = await new Promise(resolve => {
      const buttons = story.currentChoices.map((c, i) => { const b = el('button', 'choice', c.text); b.onclick = () => { view.querySelectorAll('.choice, .place').forEach(n => n.remove()); resolve(i); }; return b; });
      const scene = painting(); scene?.classList.add('small');
      show(...[scene].filter(Boolean), el('div', 'place', 'WHAT WOULD YOU TRY?'), ...buttons);
    });
    if (mine !== run) return; story.ChooseChoiceIndex(picked);
  }
  if (knot === 'about') return aboutLinks();
  show(el('div', 'place', CONFIG.ending[0]), el('p', CONFIG.narrator, CONFIG.ending[1]));
  controls(['HEAR IT AGAIN', () => play()], ...(hasAbout() ? [['MEET THE AUTHOR', () => play('about')]] : []));
}
const markByTitle = (title) => (setTimeout(markBook), [...dial.querySelectorAll('button')]).forEach((b, i) => { b.classList.toggle('on', b.dataset.title === title); if (b.dataset.title === title) { if (b.dataset.knot !== 'about') { reached = Math.max(reached, i); if (run && i) store.set('at', b.dataset.knot); } showCodeButton(b.dataset.knot); centreDial(true); if (run) setAddress(b.dataset.knot); } });


const tip = el('div'); tip.id = 'tip'; tip.hidden = true; document.getElementById('app').append(tip);
function showTip(b) {
  const r = b.getBoundingClientRect(), base = document.getElementById('app').getBoundingClientRect();
  tip.textContent = ''; tip.append(el('small', '', `${b.dataset.n} · ${b.dataset.title.toLowerCase()}`), el('b', '', CONFIG.builds?.[b.dataset.knot] || ''));
  tip.style.top = r.top - base.top + r.height / 2 + 'px'; tip.hidden = false;
}
/* ticks near the pointer reach out, like a tuning scale */
function swell(y) { dial.querySelectorAll('button').forEach(b => { const r = b.getBoundingClientRect(), d = y == null ? 99 : Math.abs(r.top + r.height / 2 - y) / 20; b.style.setProperty('--w', 9 + Math.max(0, 16 - d * 6) + 'px'); }); }
function centreDial(smooth) { const on = dial.querySelector('.on'); if (on) dial.scrollTo({ top: on.offsetTop - dial.clientHeight / 2 + on.offsetHeight / 2, behavior: smooth && !calm ? 'smooth' : 'auto' }); }
function wireDial() {
  dial.classList.add('radio');
  dial.addEventListener('pointermove', e => { swell(e.clientY); const b = document.elementFromPoint(e.clientX, e.clientY)?.closest('#dial button'); b ? showTip(b) : tip.hidden = true; });
  dial.addEventListener('pointerleave', () => { swell(null); tip.hidden = true; setTimeout(() => centreDial(true), 600); });
  ['wheel', 'touchmove'].forEach(n => dial.addEventListener(n, () => tip.hidden = true, { passive: true }));
  dial.addEventListener('focusin', e => { const b = e.target.closest('button'); if (b) showTip(b); });
  document.addEventListener('pointerdown', e => { if (!dial.contains(e.target)) tip.hidden = true; });
}

/* ---------- the cover: optional pictures (config.covers), with things to find on them ---------- */
let say = null;
function bubble(x, y, text) {
  say?.remove(); say = el('div', 'bubble', text); say.style.left = x + 'px'; say.style.top = y + 'px'; document.getElementById('app').append(say);
  gsap.fromTo(say, { scale: .6, opacity: 0 }, { scale: 1, opacity: 1, duration: calm ? 0 : .25 }); const mine = say; setTimeout(() => mine.remove(), 2200);
}
function chosenCover() {   // any cover but the one seen last time, or none
  const covers = CONFIG.covers || [], last = store.get('cover'), rest = covers.length > 1 ? covers.filter(c => c.id !== last) : covers;
  const pick = rest[Math.floor(Math.random() * rest.length)]; if (pick) store.set('cover', pick.id); return pick;
}
function cover(wide, chosen) {
  const app = document.getElementById('app'), layer = el('div'); layer.id = 'things'; app.append(layer);
  const place = () => {
    layer.textContent = ''; const box = wide.getBoundingClientRect(), base = app.getBoundingClientRect(), s = box.width / wide.naturalWidth;
    const w = wide.naturalWidth * s, ht = wide.naturalHeight * s, left = box.left - base.left, top = box.top - base.top;
    (chosen.spots || []).forEach(([fx, fy, fr, sound, text]) => {
      const r = fr * w, cx = fx * w, cy = fy * ht, spot = el('button', 'spot'); spot.setAttribute('aria-label', text);
      Object.assign(spot.style, { left: left + cx - r + 'px', top: top + cy - r + 'px', width: 2 * r + 'px', height: 2 * r + 'px', backgroundImage: `url(${wide.src})`, backgroundSize: `${w}px ${ht}px`, backgroundPosition: `${r - cx}px ${r - cy}px` });
      let busy = false;
      spot.onpointerenter = spot.onclick = () => { if (busy) return; busy = true; if (sfx[sound]) { sfx[sound].stop(); playSfx(sound); } bubble(left + cx, top + cy - r, text);
        gsap.timeline({ onComplete: () => busy = false }).set(spot, { opacity: 1 }).to(spot, { scale: 1.16, rotation: -5, duration: .14 }).to(spot, { rotation: 5, duration: .14 }).to(spot, { scale: 1, rotation: 0, duration: .3, ease: 'back.out(3)' }).set(spot, { opacity: 0 }, '+=.05'); };
      layer.append(spot);
    });
  };
  place(); addEventListener('resize', () => { if (app.classList.contains('covered')) place(); });
  app.onpointermove = (e) => { if (calm || !app.classList.contains('covered')) return; const x = e.clientX / innerWidth - .5, y = e.clientY / innerHeight - .5; const peek = document.getElementById('peek'); if (peek) gsap.to(peek, { x: x * 14, y: y * 8, rotation: 3 + x * 7, duration: .6 }); };
  if (!chosen.peek || !CONFIG.peek) return;
  const peek = el('button'); peek.id = 'peek'; peek.setAttribute('aria-label', CONFIG.peek.label || 'Peeking in'); const face = el('img'); face.alt = ''; face.src = CONFIG.peek.picture; peek.append(face); app.append(peek);
  gsap.from(face, { yPercent: 100, duration: calm ? 0 : 1.1, delay: .8, ease: 'back.out(1.6)' });
  peek.onpointerenter = peek.onclick = () => { playSfx('blip'); const b = peek.getBoundingClientRect(), base = app.getBoundingClientRect(); bubble(b.left - base.left + b.width * .7, b.top - base.top, CONFIG.peek.line);
    gsap.fromTo(face, { y: 0 }, { y: -14, yoyo: true, repeat: 1, duration: .18 }); };
}
function leaveCover() { document.getElementById('start')?.remove(); document.getElementById('app').classList.remove('covered'); ['wide', 'things', 'peek'].forEach(id => document.getElementById(id)?.remove()); say?.remove(); }

const hasAbout = () => /^===\s*about\s*===/m.test(script);
/* everything on the page that differs from story to story */
function applyConfig() {
  const root = document.documentElement.style, label = (name, words) => words && root.setProperty(name, JSON.stringify(words));
  document.title = CONFIG.pageTitle || CONFIG.title;
  label('--them-label', CONFIG.chat?.them); label('--bot-label', CONFIG.chat?.bot || NAMES.HELPER); label('--draft-label', CONFIG.chat?.draft);
  const helper = CONFIG.speakers.HELPER; if (helper?.face) root.setProperty('--helper-face', `url("${new URL(faceSrc(helper.face), location.href)}")`);
  if (CONFIG.about?.face) root.setProperty('--author-face', `url("${new URL(faceSrc(CONFIG.about.face), location.href)}")`);
  aboutWords[0].textContent = CONFIG.about?.label || 'THE AUTHOR'; aboutWords[1].textContent = CONFIG.about?.hover || aboutWords[0].textContent;
  mapBtn.textContent = `◈ ${mapLabel().toUpperCase()}`; mapBtn.hidden = !CONFIG.agentMap;
  if (CONFIG.festive) festive();
}
// a small local server can drop one of the many first requests, so ask again before giving up
async function get(url) {
  for (let tries = 1; ; tries++) {
    try { const reply = await fetch(url); if (!reply.ok) throw new Error(`${url}: ${reply.status}`); return reply; }
    catch (e) { if (tries === 4) throw e; await new Promise((r) => setTimeout(r, 300 * tries)); }
  }
}
async function boot() {
  const loading = document.getElementById('loading'), meter = (part) => loading?.style.setProperty('--done', Math.round(part * 100) + '%');
  try {
    CONFIG = await (await get('story.config.json')).json();
    for (const [k, v] of Object.entries(CONFIG.speakers)) NAMES[k] = v.label;
    (CONFIG.sounds || []).forEach(n => sfx[n] = howl(soundSrc(n)));
    applyConfig();
    const text = script = await (await get(CONFIG.script || 'story.txt')).text();
    const errors = [];
    try { story = new inkjs.Compiler(text, { errorHandler: (m) => errors.push(m) }).Compile(); } catch (e) { throw new Error(errors[0] || e.message); }
    /* the dial is built from the "# part:" lines in the script */
    [...text.matchAll(/^===\s*(\w+)\s*===\s*\n\s*# part:\s*(.+)$/gm)].forEach(([, knot, part], i) => {
      const [n, title, sub] = part.split('/').map(s => s.trim()); if (i) dial.append(document.createElement('i')); if (i && CONFIG.books?.[knot]) dial.lastChild.className = 'book';
      const b = el('button'); b.type = 'button'; Object.assign(b.dataset, { n, title, knot }); b.setAttribute('aria-label', title + ', ' + sub);
      const label = el('span'); label.append(el('b', '', sub.toLowerCase()), el('small', '', CONFIG.builds?.[knot] || '')); b.append(el('em', '', n), label);
      b.onclick = () => {   // on a touch screen the first tap names the tick, the second tunes in
        const touch = matchMedia('(hover: none)').matches;
        if (touch && dial.dataset.named !== knot) { dial.dataset.named = knot; return showTip(b); }
        tip.hidden = true; play(knot); }; dial.append(b);
    });
    people.hidden = !hasAbout();
    wireDial(); bands();
    let at = -1;
    text.split('\n').forEach(l => { if (/^# part:/.test(l)) at++; const m = l.match(/^NOTE ([^:]+):\s*(.+?)\s*(?:#.*)?$/); if (m) allNotes.push({ part: at, head: m[1], text: m[2] }); });
  } catch (e) { loading?.remove(); show(el('p', '', 'The script has a mistake in it:'), el('p', 'HELPER', String(e.message || e))); return; }
  const chosen = chosenCover();
  const first = chosen && (matchMedia('(min-aspect-ratio: 1/1)').matches ? chosen.wide : chosen.tall || chosen.wide);
  // a slow line never locks the door: after 20 seconds, open and let the rest arrive
  await Promise.race([preloadAll([first, CONFIG.peek?.picture, CONFIG.ready?.picture, ...Object.values(CONFIG.speakers).filter(s => s.face).map(s => faceSrc(s.face)), ...scenePictures()].filter(Boolean), meter), new Promise(r => setTimeout(r, 20000))]);
  if (loading) gsap.to(loading, { opacity: 0, duration: calm ? 0 : .6, onComplete: () => loading.remove() }); setMood('cover');
  let front = null;
  if (chosen) { front = el('img', 'art cover'); front.alt = CONFIG.coverAlt || ''; front.src = chosen.tall || chosen.wide; front.onerror = () => front.remove(); }
  show(...[front].filter(Boolean), el('h1', '', CONFIG.title), el('div', 'place', CONFIG.subtitle), el('p', CONFIG.narrator, CONFIG.coverLine || 'Turn your sound on.'));
  if (chosen) {
    const wide = el('img'); wide.id = 'wide'; wide.alt = ''; wide.src = chosen.wide; document.getElementById('app').classList.toggle('peeking', !!chosen.peek); wide.onload = () => { if (run === 0 && wide.isConnected) { document.getElementById('app').classList.add('covered'); cover(wide, chosen); } };
    wide.onerror = () => wide.remove(); if (matchMedia('(min-aspect-ratio: 1/1)').matches) document.getElementById('app').prepend(wide);
  }
  controls(['BEGIN', welcome], ...(hasCode(CONFIG.peekCode) ? [['{ } PEEK AT THE CODE', () => { codeKnot = CONFIG.peekCode; openCode(); }]] : []));
  if (fromAddress()) welcome();   // a link to a chapter: offer it straight away (sound needs a click first)
}
/* ---------- keys ---------- */
const KEYS = [['Space', 'pause, or carry on'], ['→', 'skip this line'], ['←', 'back to the start of this chapter, twice for the one before'], ['↑ ↓', 'chapter before or after'],
  ['1 2 3', 'pick an answer'], ['Enter', 'press Send, or the main button'], ['N', 'notes'], ['A', 'what is built so far'], ['C', 'show me the code'], ['M', 'sound on or off'], ['Esc', 'close'], ['?', 'this list']];
function keyHelp() {
  if (document.getElementById('keys')) return document.getElementById('keys').remove();
  const sheet = el('div'); sheet.id = 'keys'; const card = el('div', 'recap'); card.setAttribute('role', 'dialog'); card.append(el('h3', '', 'Keys'));
  const list = el('dl'); KEYS.forEach(([k, what]) => list.append(el('dt', '', k), el('dd', '', what))); card.append(list); sheet.append(card); sheet.onclick = () => sheet.remove(); document.getElementById('app').append(sheet);
}
const button = (re) => [...bar.querySelectorAll('button')].find(b => re.test(b.textContent));
let backAt = 0;
function chapter(step) {
  const all = [...dial.querySelectorAll('button:not(.extra)')], on = all.findIndex(b => b.classList.contains('on'));
  const to = all[Math.min(all.length - 1, Math.max(0, on + step))]; if (to) play(to.dataset.knot);
}
addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || !story) return;
  if (e.key === 'Escape') { document.getElementById('keys')?.remove(); document.getElementById('start')?.remove(); ['#notes button:last-child', '#code > button:last-child', '#agentmap .close'].forEach(s => document.querySelector(s)?.click()); return; }
  if (e.key === '?') return keyHelp();
  // a button reached with Tab keeps its own Space and Enter
  if ((e.key === ' ' || e.key === 'Enter') && e.target.matches?.('button:focus-visible, a:focus-visible')) return;
  if (document.querySelector('#notes, #code, #agentmap, #start, #keys')) return;
  const main = () => bar.querySelector(':scope > button'), k = e.key.toLowerCase();
  if (k === ' ') { e.preventDefault(); (button(/^(PAUSE|GO ON)$/) || button(/THINK/) || main())?.click(); }
  else if (k === 'enter') { e.preventDefault(); (document.querySelector('.run:not(:disabled)') || button(/THINK/) || (button(/^(PAUSE|GO ON)$/) ? null : main()))?.click(); }
  else if (k === 'arrowright') { e.preventDefault(); (button(/^SKIP$/) || button(/THINK/))?.click(); }
  else if (k === 'arrowleft' && run) { e.preventDefault(); const twice = Date.now() - backAt < 2000; backAt = Date.now(); chapter(twice ? -1 : 0); }
  else if (k === 'arrowup' || k === 'arrowdown') { e.preventDefault(); chapter(k === 'arrowup' ? -1 : 1); }
  else if (/^[1-9]$/.test(k)) document.querySelectorAll('.choice')[k - 1]?.click();
  else if (k === 'n') openNotes();
  else if (k === 'a' && CONFIG.agentMap) mapBtn.click();
  else if (k === 'c' && !codeBtn.hidden) openCode();
  else if (k === 'm') soundBtn.click();
});

window.__ink = { openNotes, play, state: () => view.innerText };
boot();

/* ---------- the season, if config.festive: lights, a little snow and a drift, 11 December to 4 January ---------- */
function festive() {
  const now = new Date(), month = now.getMonth() + 1, day = now.getDate();
  if (!((month === 12 && day >= 11) || (month === 1 && day <= 4))) return;
  const app = document.getElementById('app'), layer = (cls) => { const d = el('div', cls); d.setAttribute('aria-hidden', 'true'); app.append(d); return d; };
  const lights = layer('lights'); for (let i = 0; i < 40; i++) { const b = el('i'); b.style.animationDelay = `${(i % 7) * -.45}s`; lights.append(b); }
  layer('drift');
  if (calm) return;   // no falling snow for people who ask for less motion
  const snow = layer('snow');
  for (let i = 0; i < 28; i++) {
    const f = el('i'), size = 3 + Math.random() * 5;
    Object.assign(f.style, { left: `${Math.random() * 100}%`, width: `${size}px`, height: `${size}px`, opacity: .45 + Math.random() * .45, animationDuration: `${11 + Math.random() * 12}s`, animationDelay: `${-Math.random() * 22}s` });
    snow.append(f);
  }
}
