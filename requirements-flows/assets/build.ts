// Usage: bun build.ts "<title>" [folder]. Builds flows.html from every *.json flow file in the folder. Mermaid renders natively in artifacts.
// Optional env: ISSUES_URL (e.g. https://github.com/org/repo/issues/) turns a case's issue number into a link;
// JOURNEYS_URL (the journeys page's link) turns each journey step id into a link to that step (#J3-4).
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Case = { step: number; case: string; now: string; status: string; ref?: string; test?: string; fix?: string;
  issue?: number; severity?: 'high' | 'medium' | 'low' };
type Flow = {
  id: string; group: string; title: string; who?: string; trigger?: string; journeys?: string[]; summary?: string;
  sequence?: string; flow?: string; steps?: { n: number; text: string; ref?: string }[]; cases?: Case[];
};

const dir = process.argv[3] ?? process.cwd();
const TITLE = process.argv[2] ?? 'Flows';
const ISSUES_URL = process.env.ISSUES_URL ?? '';
const JOURNEYS_URL = process.env.JOURNEYS_URL ?? '';
const order: string[] = []; // file order: alphabetical unless listed here
const files = readdirSync(dir).filter(f => f.endsWith('.json'))
  .sort((a, b) => (order.indexOf(a.replace('.json', '')) + 99) % 100 - (order.indexOf(b.replace('.json', '')) + 99) % 100);
const flows: Flow[] = files.flatMap(f => JSON.parse(readFileSync(join(dir, f), 'utf8')) as Flow[]);

const esc = (s = '') => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const groups: string[] = [];
for (const f of flows) if (!groups.includes(f.group)) groups.push(f.group);

const count = (st: string, fs: Flow[] = flows) => fs.reduce((n, f) => n + (f.cases ?? []).filter(c => c.status === st).length, 0);
const statusLabel: Record<string, string> = { handled: 'Handled', gap: 'Gap', question: 'Question' };

function nav(): string {
  return groups.map(g => {
    const fs = flows.filter(f => f.group === g);
    return `<div class="ng"><div class="ngt">${esc(g)}</div>${fs.map(f => {
      const gaps = count('gap', [f]), qs = count('question', [f]);
      return `<a href="#${f.id}" data-id="${f.id}"><span>${esc(f.title)}</span>${gaps ? `<b class="n gap">${gaps}</b>` : ''}${qs ? `<b class="n question">${qs}</b>` : ''}</a>`;
    }).join('')}</div>`;
  }).join('');
}

function issueRef(c: Case): string {
  if (!c.issue && !c.severity) return '';
  const num = c.issue ? (ISSUES_URL ? `<a href="${esc(ISSUES_URL)}${c.issue}" target="_blank" rel="noopener">#${c.issue}</a>` : `#${c.issue}`) : '';
  return `<div class="ref">${[num, c.severity ? esc(c.severity) : ''].filter(Boolean).join(' · ')}</div>`;
}

function caseRow(f: Flow, c: Case, i: number): string {
  const cid = `${f.id}--${i + 1}`;
  return `<tr id="${cid}" class="case" data-status="${esc(c.status)}">
<td class="num">${c.step ?? ''}</td>
<td><div class="cname">${esc(c.case)}</div>${c.fix ? `<div class="fix"><span>${c.status === 'question' ? 'Decide' : 'Fix'}:</span> ${esc(c.fix)}</div>` : ''}</td>
<td>${esc(c.now)}${c.ref ? `<div class="ref">${esc(c.ref)}</div>` : ''}${c.test ? `<div class="ref">test: ${esc(c.test)}</div>` : ''}${issueRef(c)}</td>
<td><span class="pill ${esc(c.status)}">${statusLabel[c.status] ?? esc(c.status)}</span></td>
<td class="rv" data-case="${cid}"></td>
</tr>`;
}

function flowSection(f: Flow): string {
  const cases = f.cases ?? [];
  return `<section class="flow" id="${f.id}">
<div class="fh"><div class="grp">${esc(f.group)}</div><h2>${esc(f.title)}</h2>
<dl class="meta">${f.who ? `<div><dt>Who</dt><dd>${esc(f.who)}</dd></div>` : ''}${f.trigger ? `<div><dt>Starts when</dt><dd>${esc(f.trigger)}</dd></div>` : ''}${f.journeys?.length ? `<div><dt>Journey steps</dt><dd class="mono">${f.journeys.map(j => JOURNEYS_URL ? `<a href="${esc(JOURNEYS_URL)}#${esc(j.replace('.', '-'))}" target="_blank" rel="noopener">${esc(j)}</a>` : esc(j)).join(', ')}</dd></div>` : ''}</dl>
${f.summary ? `<p class="sum">${esc(f.summary)}</p>` : ''}
<div class="tally"><span class="pill gap">${count('gap', [f])} gaps</span><span class="pill question">${count('question', [f])} questions</span><span class="pill handled">${count('handled', [f])} handled</span></div></div>
${f.sequence ? `<h3>Sequence</h3><div class="dia"><pre class="mermaid">${esc(f.sequence)}</pre></div>` : ''}
${f.flow ? `<details class="fd"><summary>Decision flow</summary><div class="dia"><pre class="mermaid">${esc(f.flow)}</pre></div></details>` : ''}
${f.steps?.length ? `<details class="fd"><summary>Steps and code (${f.steps.length})</summary><ol class="steps">${f.steps.map(s => `<li value="${s.n}">${esc(s.text)}${s.ref ? ` <span class="ref">${esc(s.ref)}</span>` : ''}</li>`).join('')}</ol></details>` : ''}
<h3>What can go wrong</h3>
<div class="tw"><table><thead><tr><th>Step</th><th>Case</th><th>What happens now</th><th>Status</th><th>Your review</th></tr></thead>
<tbody>${cases.map((c, i) => caseRow(f, c, i)).join('')}</tbody></table></div>
</section>`;
}

const html = `<title>${esc(TITLE)}</title>
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,700&family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@500&display=swap">
<style>
:root{--bg:#f6f5f1;--panel:#fff;--ink:#1d1f22;--muted:#646a72;--line:#e2e0d9;--accent:#2a5bd7;--chip:#eeece6;
--ok:#1f7a4d;--ok-bg:#e3f3ea;--gap:#b3261e;--gap-bg:#fbe4e2;--q:#8a5a00;--q-bg:#fdf0d2;
--display:"Bricolage Grotesque","Avenir Next",system-ui,sans-serif;--body:"IBM Plex Sans",system-ui,sans-serif;--mono:"IBM Plex Mono",ui-monospace,Menlo,monospace}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#15171a;--panel:#1d2024;--ink:#e9e7e2;--muted:#9aa0a8;--line:#2e3238;--accent:#7ea2ff;--chip:#272b31;--ok:#6fd3a0;--ok-bg:#18362a;--gap:#ff8f86;--gap-bg:#3d1d1b;--q:#f1c25b;--q-bg:#3a2f14;color-scheme:dark}}
:root[data-theme="dark"]{--bg:#15171a;--panel:#1d2024;--ink:#e9e7e2;--muted:#9aa0a8;--line:#2e3238;--accent:#7ea2ff;--chip:#272b31;--ok:#6fd3a0;--ok-bg:#18362a;--gap:#ff8f86;--gap-bg:#3d1d1b;--q:#f1c25b;--q-bg:#3a2f14;color-scheme:dark}
*{box-sizing:border-box}
body{background:var(--bg);color:var(--ink);font:14px/1.5 var(--body)}
body::before{content:"";position:fixed;inset:0 0 auto;height:env(safe-area-inset-top,0px);z-index:10;background:var(--bg)}
.layout{display:grid;grid-template-columns:280px minmax(0,1fr);max-width:1400px;margin:0 auto}
aside{position:sticky;top:env(safe-area-inset-top,0px);height:100vh;overflow:auto;border-right:1px solid var(--line);padding:20px 12px 40px max(16px,env(safe-area-inset-left,0px))}
aside h1{font:700 22px/1.1 var(--display);margin:0 0 4px}
aside .tot{font-size:12px;color:var(--muted);margin-bottom:10px}
aside input,aside select{width:100%;font:inherit;font-size:13px;padding:6px 8px;border:1px solid var(--line);border-radius:7px;background:var(--panel);color:var(--ink);margin-bottom:6px}
.ng{margin-top:14px}.ngt{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);font-weight:600;margin-bottom:4px}
aside a{display:flex;gap:6px;align-items:baseline;padding:4px 8px;border-radius:6px;color:var(--ink);text-decoration:none;font-size:13px}
aside a span{flex:1;min-width:0}aside a:hover{background:var(--chip)}aside a.on{background:var(--panel);box-shadow:inset 3px 0 0 var(--accent)}
.n{font:600 11px var(--mono);padding:0 6px;border-radius:9px}.n.gap{color:var(--gap);background:var(--gap-bg)}.n.question{color:var(--q);background:var(--q-bg)}
main{min-width:0;padding-block:24px 80px;padding-left:max(24px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px))}
.intro{max-width:75ch;color:var(--muted)}.intro h2{font:700 30px/1.1 var(--display);color:var(--ink);margin:0 0 8px}
.legend{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0 0}
.flow{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:18px 18px 8px;margin-top:22px;scroll-margin-top:12px}
.grp{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);font-weight:600}
.flow h2{font:700 22px/1.2 var(--display);margin:2px 0 6px;text-wrap:balance}
.flow h3{font:600 14px var(--body);margin:18px 0 8px}
.meta{display:flex;flex-wrap:wrap;gap:4px 22px;margin:0;font-size:13px}.meta dt{color:var(--muted);display:inline}.meta dt::after{content:": "}.meta dd{display:inline;margin:0}
.mono,.ref,.num{font-family:var(--mono);font-size:12px}.ref{color:var(--muted);margin-top:3px;word-break:break-all}
.sum{max-width:80ch;margin:8px 0}
.tally{display:flex;gap:6px;flex-wrap:wrap}
.pill{display:inline-block;font-size:12px;font-weight:600;padding:1px 9px;border-radius:999px;white-space:nowrap}
.pill.handled{color:var(--ok);background:var(--ok-bg)}.pill.gap{color:var(--gap);background:var(--gap-bg)}.pill.question{color:var(--q);background:var(--q-bg)}
.dia{overflow-x:auto;background:var(--bg);border-radius:8px;padding:10px}.dia pre{margin:0}
details.fd{margin-top:10px}details.fd summary{cursor:pointer;font-weight:600}
ol.steps{margin:8px 0;padding-left:28px}ol.steps li{margin:3px 0}
.tw{overflow-x:auto;margin-bottom:10px}
table{border-collapse:collapse;width:100%;min-width:760px;font-size:13px}
th{text-align:left;font-size:11px;letter-spacing:.05em;text-transform:uppercase;color:var(--muted);font-weight:600;padding:6px 8px;border-bottom:1px solid var(--line)}
td{vertical-align:top;padding:8px;border-bottom:1px solid var(--line)}
tr.case[data-status="gap"]{box-shadow:inset 3px 0 0 var(--gap)}tr.case[data-status="question"]{box-shadow:inset 3px 0 0 var(--q)}
td.num{width:44px;color:var(--muted)}td:nth-child(2){width:28%}td:nth-child(4){width:90px}td.rv{width:200px}
.cname{font-weight:600}.fix{margin-top:4px;font-size:12px}.fix span{font-weight:600}
.rv .btns{display:flex;flex-wrap:wrap;gap:4px}.rv button{font:500 12px var(--body);padding:3px 8px;border-radius:6px;border:1px solid var(--line);background:var(--panel);color:var(--ink);cursor:pointer}
.rv button[aria-pressed="true"]{border-color:var(--accent);color:var(--accent);background:var(--chip)}
.rv textarea{width:100%;min-height:40px;margin-top:4px;font:inherit;font-size:12px;padding:5px 6px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--ink);resize:vertical}
.rv .by{font-size:11px;color:var(--muted)}
#status{font-size:12px;color:var(--muted);margin-top:8px}
.hide{display:none}
@media (max-width:860px){.layout{grid-template-columns:1fr}aside{position:static;height:auto;border-right:0;border-bottom:1px solid var(--line);padding-right:max(16px,env(safe-area-inset-right,0px))}main{padding-left:max(16px,env(safe-area-inset-left,0px))}}
</style>
<div class="layout">
<aside>
<h1>${esc(TITLE)}</h1>
<div class="tot">${flows.length} flows · <b style="color:var(--gap)">${count('gap')} gaps</b> · <b style="color:var(--q)">${count('question')} questions</b> · ${count('handled')} handled</div>
<input id="q" type="search" placeholder="Search cases, e.g. webhook" aria-label="Search">
<select id="fs" aria-label="Show"><option value="">All cases</option><option value="gap">Gaps only</option><option value="question">Questions only</option><option value="open">Gaps and questions</option><option value="unreviewed">Not reviewed by you</option></select>
${nav()}
</aside>
<main>
<div class="intro"><h2>${esc(TITLE)}: every flow, and what can go wrong</h2>
<p>Each flow has a sequence diagram with numbered arrows and a table of the cases that can go wrong at each step: what the code does today (with the file and line), and whether it is handled, a gap, or a question for you. Mark each case <b>Agree</b>, <b>Wrong</b> or <b>Ask</b>, add a note, or comment anywhere on the page. Marks are shared; Claude reads them and turns gaps into issues. Built from the code on main, ${new Date().toISOString().slice(0, 10)}.</p>
<div class="legend"><span class="pill gap">Gap: nothing handles it</span><span class="pill question">Question: needs your decision or wasn't verified</span><span class="pill handled">Handled: code and test cited</span></div>
<div id="status">Connecting to shared review marks…</div></div>
${flows.map(flowSection).join('\n')}
</main></div>
<script>
const $=(s,e=document)=>e.querySelector(s), $$=(s,e=document)=>[...e.querySelectorAll(s)];
const marks={}; let db=null,user=null,canWrite=false,me=null;
function paint(cell){const id=cell.dataset.case,m=marks[id]||{};cell.textContent='';
 const b=document.createElement('div');b.className='btns';
 for(const [v,l] of [['agree','Agree'],['wrong','Wrong'],['ask','Ask']]){const x=document.createElement('button');x.textContent=l;x.setAttribute('aria-pressed',m.verdict===v?'true':'false');x.disabled=!canWrite;x.onclick=()=>save(id,{verdict:m.verdict===v?'':v});b.append(x)}
 const t=document.createElement('textarea');t.placeholder=canWrite?'Note':'';t.value=m.note||'';t.disabled=!canWrite;let tm;t.oninput=()=>{clearTimeout(tm);tm=setTimeout(()=>save(id,{note:t.value},true),700)};
 cell.append(b,t);}
async function save(id,patch,quiet){if(!db||!canWrite)return;const next={...(marks[id]||{}),...patch,at:new Date().toISOString(),by:me};marks[id]=next;
 if(!quiet)paint($('[data-case="'+CSS.escape(id)+'"]'));
 try{await db.collection('marks').doc(id).set({caseId:id,verdict:next.verdict||'',note:next.note||'',at:next.at,by:next.by||''})}catch(e){$('#status').textContent="Couldn't save "+id+". Try again."}}
$$('td.rv').forEach(paint);
function filter(){const q=$('#q').value.trim().toLowerCase(),f=$('#fs').value;
 for(const sec of $$('section.flow')){let any=false;
  for(const tr of $$('tr.case',sec)){const st=tr.dataset.status,m=marks[tr.id]||{};
   let ok=(!f)||(f===st)||(f==='open'&&st!=='handled')||(f==='unreviewed'&&!m.verdict);
   if(ok&&q)ok=(sec.textContent.toLowerCase().includes(q)&&tr.textContent.toLowerCase().includes(q))||(sec.querySelector('h2').textContent.toLowerCase().includes(q));
   tr.classList.toggle('hide',!ok);if(ok)any=true}
  sec.classList.toggle('hide',!any&&!!(q||f));
  const a=$('aside a[data-id="'+sec.id+'"]');if(a)a.classList.toggle('hide',!any&&!!(q||f))}}
$('#q').oninput=filter;$('#fs').onchange=filter;
const io=new IntersectionObserver(es=>{for(const e of es)if(e.isIntersecting){$$('aside a.on').forEach(a=>a.classList.remove('on'));const a=$('aside a[data-id="'+e.target.id+'"]');if(a)a.classList.add('on')}},{rootMargin:'0px 0px -70% 0px'});
$$('section.flow').forEach(s=>io.observe(s));
(async()=>{const to=setTimeout(()=>{$('#status').textContent='Shared marks are not available here. Comments on the page still work.'},10000);
 try{[db,user]=await Promise.all([claude.use('db'),claude.use('user')])}catch{db=null}
 if(!db){clearTimeout(to);$('#status').textContent='Sign in to claude.ai to mark cases. Comments on the page still work.';return}
 me=user?await user.id().catch(()=>null):null;const w=user?await user.can('data.write'):null;canWrite=w!==false;
 db.collection('marks').onSnapshot(snap=>{clearTimeout(to);for(const d of snap.docs){const v=d.data()||{};if(v.caseId)marks[v.caseId]=v}
  $('#status').textContent=canWrite?'Your marks save for everyone as you click.':'You can read marks but not change them.';
  if(!(document.activeElement&&document.activeElement.tagName==='TEXTAREA'))$$('td.rv').forEach(paint)},
  e=>{clearTimeout(to);$('#status').textContent="Couldn't load marks."})})();
</script>`;

writeFileSync(join(dir, 'flows.html'), html);
console.log(`${flows.length} flows, ${count('gap')} gaps, ${count('question')} questions, ${count('handled')} handled`);
