import * as M from './model.js';
import { openStore } from './store.js';
import * as AI from './ai.js';
import { CONFIG } from './config.js';
import { runAgent } from './agents.js';
import { SAMPLE_DEVELOPMENTS } from './samples.js';

// ---------- safe templating: every value is escaped unless it is already html`` ----------
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const put = v => v instanceof Raw ? v.s : Array.isArray(v) ? v.map(put).join('') : v === false || v == null ? '' : esc(v);
const html = (s, ...v) => new Raw(s.reduce((a, x, i) => a + put(v[i - 1]) + x));
const $ = (q, el = document) => el.querySelector(q), $$ = (q, el = document) => [...el.querySelectorAll(q)];

const COLLS = ['developments', 'opportunities', 'proposals', 'reviews', 'briefs'];
const S = { rows: Object.fromEntries(COLLS.map(c => [c, []])), loaded: new Set(), me: { id: '', name: '', canWrite: false, isAdmin: false }, names: {}, dev: { sort: 'newest' }, opp: {}, board: true, week: M.weekStart(M.today()), shown: 60, drawer: null, narrative: '', store: null, downloads: null, ingest: {} };
const agentResults = {}, agentSignatures = {}, agentCompleted = {}, agentErrors = {}, agentPending = {}, agentRunning = {};
let rowsSignature = JSON.stringify(S.rows);
const agentRows = () => CONFIG.agents && agentCompleted[view()] === rowsSignature ? agentResults[view()]?.rows : null;
const devs = () => (agentRows() || S.rows).developments, opps = () => (agentRows() || S.rows).opportunities, find = (l, id) => l.find(x => x.id === id);
const pendingProps = () => (agentRows() || S.rows).proposals.filter(p => p.status === 'pending');
let agentTimer, sourceList = null, sourceLoading = false;

// ---------- small helpers ----------
let toastT; const TOAST = $('#toast'); const toast = m => { const t = TOAST; t.textContent = m; t.hidden = false; ($('#drawer').open ? $('#drawer') : document.body).append(t); clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 5000); };
const failText = e => CONFIG.agents && e?.message ? e.message : ({ invalid_argument: 'You can view this but not change it. Ask the owner for Contributor access.', forbidden: 'You can view this but not change it.', quota_exceeded: 'Storage is full, so this was not saved.', resource_exhausted: 'Too many changes at once. Wait a moment and try again.', revoked: 'Your access changed. Reopen the app.' })[e?.code] || 'Not saved: the data store could not be reached. Your entries are still here, so try again.';
const who = id => id === 'initial-research' ? 'Initial research' : id === 'scheduled-research' ? 'Scheduled research' : S.names[id] || (id && id === S.me.id ? S.me.name || 'You' : 'A team member');
const stampDay = s => { const d = new Date(s); return `${M.fmtDay(M.iso(d))}, ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`; };
const money = (n, c) => new Intl.NumberFormat('en-US', { style: 'currency', currency: M.CURRENCIES.includes(c) ? c : 'USD', currencyDisplay: 'code', maximumFractionDigits: 0 }).format(n);
const totals = t => Object.keys(t).length ? Object.entries(t).map(([c, n]) => money(n, c)).join(' + ') : 'None entered';
const chip = e => html`<span class="chip ${e === 'Potential lead' ? 'lead' : e === 'Unverified information' ? 'unv' : ''}">${e === 'Confirmed development' ? 'Confirmed' : e === 'Unverified information' ? 'Unverified' : e}</span>`;
const srcLinks = l => (l || []).map(s => M.safeUrl(s.url) ? html`<a href="${s.url}" target="_blank" rel="noopener noreferrer">${s.title || s.url}</a>${s.published ? html` <span class="hint">${M.fmtDay(s.published)}</span>` : ''}<br>` : '');
const openBtn = (kind, id, text) => html`<button class="link" data-open="${kind}:${id}">${text}</button>`;
const opts = (list, v, blank) => [blank != null && html`<option value="">${blank}</option>`, ...list.map(o => html`<option ${o === v ? new Raw('selected') : ''}>${o}</option>`)];
const place = d => [d.region, d.country].filter(Boolean).join(', ');
const labelCells = root => $$('.stack', root).forEach(t => { const h = $$('thead th', t).map(x => x.textContent); $$('tbody tr', t).forEach(r => [...r.cells].forEach((c, i) => c.dataset.l = h[i])); });
const writable = () => S.me.canWrite;

async function download(name, data) {
  if (S.downloads) { try { await S.downloads.save({ filename: name, data }); toast(`${name} is ready.`); } catch (e) { toast(e?.code === 'declined' ? 'Download cancelled.' : 'The download did not complete.'); } return; }
  if (CONFIG.backend !== 'claude') { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data])); a.download = name; a.click(); return; }
  copy(data);
}
const copy = async t => { try { await navigator.clipboard.writeText(t); toast('Copied to the clipboard.'); } catch { toast('Copying is blocked in this view.'); } };

// ---------- writes: every change carries its own history entry ----------
async function createRec(coll, data, note) {
  const id = `${M.slug(data.institution || data.title)}-${M.rid()}`, now = new Date();
  await S.store.create(coll, id, { ...data, createdAt: now.toISOString(), createdBy: S.me.id, updatedAt: now.toISOString(), history: M.historyEntry('created', S.me.id, null, null, note, now) });
  return id;
}
async function changeRec(coll, rec, changes, { action = 'updated', note = '', manual = true } = {}) {
  if (!Object.keys(changes).length && !note) return false;
  const now = new Date(), extra = {};
  if (coll === 'developments' && manual) extra.manual = Object.fromEntries(Object.keys(changes).map(k => [k, true]));
  await S.store.patch(coll, rec.id, { ...changes, ...extra, updatedAt: now.toISOString(), history: M.historyEntry(action, S.me.id, changes, rec, note, now) });
  return true;
}
const guard = async (btn, fn) => { if (btn) btn.disabled = true; try { await fn(); } catch (e) { console.error(e); toast(failText(e)); } finally { if (btn?.isConnected) btn.disabled = false; } };

// ---------- views: shell() draws once, update() refreshes results without touching a focused field ----------
const VIEWS = {
  dashboard: { label: 'Dashboard', shell: () => html`<div class="head"><div><h1>Executive dashboard</h1><p id="d-sub"></p>${agentStatusShell()}</div></div><div id="d-out"></div>`, update: dash },
  tracker: { label: 'Market tracker', shell: trackerShell, update: tracker },
  opportunities: { label: 'Opportunities', shell: oppShell, update: oppList },
  weekly: { label: 'Weekly review', shell: weekShell, update: week },
  brief: { label: 'Intelligence brief', shell: () => html`<div class="head"><div><h1>Intelligence brief</h1><p>Built from the current records each time you open it.</p>${agentStatusShell()}</div><div class="acts" id="b-acts"></div></div><div id="b-out" class="brief"></div>`, update: briefView },
  intake: { label: 'AI intake and review', shell: intakeShell, update: intake },
  governance: { label: 'Governance', shell: governanceShell, update: governanceView },
  guide: { label: 'Guide and data', shell: guide, update() { } },
};
const view = () => VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : 'dashboard';
function agentStatusShell() { return CONFIG.agents ? html`<p id="agent-status" class="hint" role="status"></p><button data-act="agent-refresh">Refresh agent</button>` : ''; }
function updateAgentStatus(v) {
  const el = $('#agent-status'); if (!el) return;
  const r = agentResults[v], e = agentErrors[v];
  if (agentRunning[v]) { el.textContent = 'Agent is reading the local database…'; return; }
  if (e) { el.textContent = `Agent failed: ${e}`; return; }
  if (!r) { el.textContent = 'Agent is reading the local database…'; return; }
  el.textContent = v === 'dashboard' ? `Dashboard agent: ${r.developments} developments, ${r.openOpportunities} open opportunities, ${r.pendingReview} pending findings. ${r.lastResearch ? `Last source check ${new Date(r.lastResearch.checkedAt).toLocaleString()} (${r.lastResearch.status}); findings require review.` : 'No online source has been checked yet.'}`
    : v === 'tracker' ? `Market tracker agent: ${r.developments} active developments loaded from the local database.`
    : v === 'intake' ? `Intake agent: ${r.pending} findings waiting for review.`
    : v === 'weekly' ? 'Weekly review agent: five weeks loaded from the local database.'
    : `Brief agent: ${r.confirmed} confirmed developments, ${r.leads} leads, ${r.opportunities} open opportunities, ${r.snapshots} snapshots.`;
}
function scheduleAgent(v, force = false) {
  if (!CONFIG.agents || !['dashboard', 'tracker', 'weekly', 'brief', 'intake'].includes(v)) return;
  if (force) agentPending[v] = true;
  updateAgentStatus(v);
  const signature = rowsSignature;
  if (agentRunning[v]) { if (agentSignatures[v] !== signature) agentPending[v] = true; return; }
  if (!agentPending[v] && agentSignatures[v] === signature) return;
  clearTimeout(agentTimer);
  agentTimer = setTimeout(async () => {
    if (view() !== v) return;
    const current = rowsSignature;
    agentPending[v] = false; agentSignatures[v] = current; agentRunning[v] = true;
    updateAgentStatus(v);
    try { const result = await runAgent(v, v === 'tracker' || v === 'intake' ? { mode: 'view' } : {}); agentResults[v] = result; agentCompleted[v] = current; delete agentErrors[v]; }
    catch (e) { console.error(e); agentErrors[v] = e.message; }
    finally { agentRunning[v] = false; if (view() === v) render(); }
  }, 250);
}
let drawn = '';
function nav() {
  const v = view(), n = pendingProps().length, late = M.followUps(opps(), M.today()).overdue.length;
  $('#nav').innerHTML = put(Object.entries(VIEWS).map(([k, x]) => html`<a href="#${k}" ${k === v ? new Raw('aria-current="page"') : ''}><span>${x.label}</span>${k === 'intake' && n ? html`<b title="${n} to review">${n}</b>` : k === 'weekly' && late ? html`<b title="${late} overdue">${late}</b>` : ''}</a>`));
}
function render(force) {
  const v = view();
  const entered = drawn !== v;
  if (entered) clearTimeout(agentTimer);
  if (force || entered) { drawn = v; $('#main').innerHTML = put(VIEWS[v].shell()); }
  nav();
  if (!S.loaded.has('developments') || !S.loaded.has('opportunities')) return;
  VIEWS[v].update(); labelCells($('#main'));
  if (v !== 'governance') { clearTimeout(governanceTimer); governanceTimer = null; }
  scheduleAgent(v, entered);
  if (v === 'tracker' && CONFIG.agents) {
    loadSources();
    if (!crawlFetching && (entered || force || !crawlTimer)) loadCrawlStatus();
  }
}
const bars = (rows, attr) => { const max = Math.max(...rows.map(r => r.n), 1); return rows.length ? rows.map(r => html`<button class="bar" data-${new Raw(attr)}="${r.key}" title="${r.key}: ${r.n}. Select to see the records."><span>${r.key}</span><i style="width:${r.n / max * 100}%"></i><em>${r.n}</em></button>`) : html`<p class="empty">Nothing recorded yet.</p>`; };

function dash() {
  const L = M.live(devs()), O = M.live(opps()), day = M.today(), p = M.pipeline(opps()), f = M.followUps(opps(), day), at = M.attention(opps(), day), dl = M.deadlines(devs(), day, 550);
  const n = e => L.filter(d => d.evidence === e).length, inst = new Set(L.map(d => M.normName(d.institution))).size;
  const wip = L.filter(d => d.evidence === 'Confirmed development' && ['Selected, planning', 'Implementation in progress'].includes(d.stage)).length;
  $('#d-sub').textContent = L.length ? `${wip} confirmed migrations have been announced or are under way and are not reported live.` : 'No records yet. Add the first one in the market tracker.';
  const rfp = dl.filter(m => m.kind === 'RFP deadline'), ms = dl.filter(m => m.kind !== 'RFP deadline');
  const fu = (l, late) => l.slice(0, 6).map(o => html`<li>${openBtn('opp', o.id, o.institution)}<small class="${late ? 'late' : ''}">${late ? 'Overdue since' : 'Due'} ${M.fmtDay(o.followUp)}. ${o.nextAction}</small></li>`);
  $('#d-out').innerHTML = put(html`
  <div class="kpis">
    <button data-go="tracker"><strong>${inst}</strong><span>Institutions and organizations tracked</span></button>
    <button data-ev="Confirmed development"><strong>${n('Confirmed development')}</strong><span>Confirmed developments</span></button>
    <button data-ev="Potential lead"><strong>${n('Potential lead')}</strong><span>Potential leads</span></button>
    <button data-go="opportunities"><strong>${p.open}</strong><span>Open opportunities</span></button>
    <button data-go="weekly"><strong>${f.overdue.length}</strong><span>Overdue follow-ups</span></button>
    <button data-go="intake"><strong>${pendingProps().length}</strong><span>AI findings to review</span></button>
  </div>
  <div class="grid">
    <section class="s4"><h2>Market activity by country</h2>${bars(M.countBy(L, d => d.country, M.COUNTRIES), 'country')}<h2 style="margin-top:22px">By product</h2>${bars(M.countBy(L, d => d.product, M.PRODUCTS), 'product')}</section>
    <section class="s4"><h2>By implementation stage</h2>${bars(M.countBy(L, d => d.stage, M.STAGES), 'stage')}</section>
    <section class="s4"><h2>Pipeline value</h2><dl class="facts" style="grid-template-columns:1fr;margin-top:0">
      <div><dt>Estimated, all open opportunities</dt><dd><b>${totals(p.estimated)}</b></dd></div>
      <div><dt>Estimated, qualified opportunities only</dt><dd><b>${totals(p.qualified)}</b></dd></div>
      <div><dt>Confirmed bookings</dt><dd><b>${totals(p.booked)}</b></dd></div></dl>
      <p class="hint">Estimates and bookings are never combined, and currencies are not converted. ${p.noValue ? `${p.noValue} open ${p.noValue === 1 ? 'opportunity has' : 'opportunities have'} no estimate yet.` : ''}</p></section>
    <section class="s4"><h2>Opportunities by lifecycle stage</h2>${bars(M.countBy(O, o => o.stage, M.OPP_STAGES), 'ostage')}</section>
    <section class="s4"><h2>Opportunities by product</h2>${bars(M.countBy(O.filter(M.isOpen), o => o.product, M.PRODUCTS), 'oproduct')}</section>
    <section class="s4"><h2>Opportunities by institution stage</h2>${bars(M.countBy(O.filter(M.isOpen), o => find(devs(), o.devId)?.stage || 'No linked development', M.STAGES), 'none')}</section>
    <section class="s6"><h2>RFP deadlines</h2>${rfp.length ? html`<ul class="list">${rfp.map(m => html`<li>${openBtn('dev', m.dev.id, m.dev.institution)}<small>${M.fmtDay(m.date)}: ${m.label}</small></li>`)}</ul>` : html`<p class="empty">No open RFP deadlines are recorded.</p>`}
      <h2 style="margin-top:22px;border-top:1px solid var(--rule);padding-top:12px">Implementation milestones</h2>${ms.length ? html`<ul class="list">${ms.slice(0, 8).map(m => html`<li>${openBtn('dev', m.dev.id, m.dev.institution)}<small>${M.fmtDay(m.date)}: ${m.label}</small></li>`)}</ul>` : html`<p class="empty">No upcoming milestones are recorded.</p>`}</section>
    <section class="s6"><h2>Needs leadership attention</h2>${at.length ? html`<ul class="list">${at.map(({ o, why }) => html`<li>${openBtn('opp', o.id, o.title)}<small>${why.join('. ')}.</small></li>`)}</ul>` : html`<p class="empty">Nothing is flagged.</p>`}
      <h2 style="margin-top:22px;border-top:1px solid var(--rule);padding-top:12px">Follow-ups</h2>${f.overdue.length + f.upcoming.length ? html`<ul class="list">${fu(f.overdue, true)}${fu(f.upcoming)}</ul>` : html`<p class="empty">No follow-up dates are set. ${O.filter(M.isOpen).length} open opportunities need one.</p>`}</section>
  </div>`);
}

// ---------- tracker ----------
const sel = (id, label, list, v, all = 'All') => html`<div><label for="${id}">${label}</label><select id="${id}" data-f="${id.split('-')[1]}">${opts(list, v, all)}</select></div>`;
function trackerShell() {
  const f = S.dev;
  return html`<div class="head"><div><h1>Market tracker</h1><p>What public sources say about each institution. A confirmed migration here is not an Academian opportunity until someone creates one.</p>${agentStatusShell()}</div><div class="acts"><button data-act="csv-dev">Export CSV</button><button class="pri" data-act="new-dev" data-w>Add development</button></div></div>
  <section data-w><h2>Try a sample institution</h2><p class="hint">Fictional examples only, including their sources and dates. Select one to populate an editable form; nothing is saved until you choose Save.</p><div class="acts">${SAMPLE_DEVELOPMENTS.map((s, i) => html`<button data-sample="${i}">${s.institution}</button>`)}</div></section>
  ${CONFIG.agents ? html`<section><h2>Internet research</h2><p class="hint">Scheduled every two hours while the backend is running. Scrapy discovers links from public sources and local search results; findings require review before entering the tracker.</p><button data-act="crawl-now" data-w>Run research now</button><p id="crawl-status" class="hint" role="status">Loading research status…</p><h3>Research a linked source</h3><p class="hint">Fetch one linked source and send its public text to the local Ollama model.</p><label for="research-source">Source</label><select id="research-source"><option value="">Loading sources…</option></select><button data-act="research" data-w>Research source</button><p id="research-status" class="hint" role="status"></p></section>` : ''}
  <div class="filters" data-set="dev"><div><label for="t-q">Search</label><input id="t-q" data-f="q" type="search" value="${f.q || ''}" placeholder="Institution, state, technology…"></div>
  ${sel('t-country', 'Country', M.COUNTRIES, f.country)}${sel('t-product', 'Product', M.PRODUCTS, f.product)}${sel('t-area', 'Functional area', M.AREAS, f.area)}${sel('t-evidence', 'Evidence', M.EVIDENCE, f.evidence)}${sel('t-stage', 'Stage', M.STAGES, f.stage)}
  ${sel('t-category', 'Category', M.CATEGORIES, f.category)}${sel('t-type', 'Institution type', M.TYPES, f.type)}<div><label for="t-sort">Sort by</label><select id="t-sort" data-f="sort">${[['newest', 'Newest announcement'], ['updated', 'Recently updated'], ['institution', 'Institution name'], ['verified', 'Oldest verification']].map(([v, l]) => html`<option value="${v}" ${f.sort === v ? new Raw('selected') : ''}>${l}</option>`)}</select></div>
  <div><span class="lab">&nbsp;</span><label class="check"><input id="t-archived" type="checkbox" data-f="archived" ${f.archived ? new Raw('checked') : ''}>Show archived</label></div></div><div id="t-out"></div>`;
}
function tracker() {
  const l = M.filterDevs(devs(), S.dev), linked = id => M.live(opps()).filter(o => o.devId === id).length;
  const active = ['q', 'country', 'product', 'area', 'evidence', 'stage', 'category', 'type', 'archived'].some(k => S.dev[k]);
  $('#t-out').innerHTML = put(html`<div class="count"><span>${l.length} of ${devs().filter(d => !!d.archived === !!S.dev.archived).length} records</span>${active && html`<button class="link" data-act="clear-dev">Clear filters</button>`}</div>
  ${l.length ? html`<div class="scroll"><table class="stack"><thead><tr><th>Institution</th><th>Product</th><th>Category</th><th>Evidence</th><th>Stage</th><th>Announced</th><th>Timeline</th><th>Source</th><th>Verified</th></tr></thead><tbody>
  ${l.slice(0, S.shown).map(d => html`<tr><td>${openBtn('dev', d.id, d.institution)}<span class="sub">${place(d)}${linked(d.id) ? html`<br>Linked opportunity` : ''}</span></td><td>${d.product}<span class="sub">${(d.areas || []).join(', ')}</span></td><td>${d.category}</td><td>${chip(d.evidence)}</td><td>${d.stage}</td><td>${M.fmtDay(d.announced)}</td><td>${d.timeline || 'Not stated'}</td><td>${srcLinks((d.sources || []).slice(0, 1))}${(d.sources || []).length > 1 ? html`<span class="sub">and ${d.sources.length - 1} more</span>` : ''}</td><td>${M.fmtDay(d.verified)}</td></tr>`)}</tbody></table></div>${l.length > S.shown ? html`<p><button data-act="more">Show more</button></p>` : ''}` : html`<p class="empty">No records match. ${active ? 'Clear a filter to see more.' : 'Add the first development.'}</p>`}`);
}
async function loadSources() {
  const select = $('#research-source'); if (!select) return;
  if (sourceList) {
    if (select.dataset.loaded) return;
    select.innerHTML = put(opts(sourceList, '', 'Choose a source…')); select.dataset.loaded = '1'; return;
  }
  if (sourceLoading) return;
  sourceLoading = true;
  try { const result = await runAgent('sources'); sourceList = result.sources; loadSources(); }
  catch (e) { console.error(e); if ($('#research-status')) $('#research-status').textContent = `Could not load sources: ${e.message}`; }
  finally { sourceLoading = false; }
}
async function queueCandidates(candidates, origin) {
  let added = 0, duplicates = 0;
  for (const c of candidates) {
    const p = M.toProposal(c, devs(), origin);
    if (p.kind === 'duplicate' || pendingProps().some(x => x.institution === p.institution && x.kind === p.kind && x.targetId === p.targetId && JSON.stringify(x.fields) === JSON.stringify(p.fields))) { duplicates++; continue; }
    await S.store.create('proposals', `${M.slug(c.institution)}-${M.rid()}`, { ...p, createdAt: new Date().toISOString(), createdBy: S.me.id }); added++;
  }
  return { added, duplicates };
}
async function research(btn) {
  const url = $('#research-source').value, status = $('#research-status');
  if (!url) { status.textContent = 'Choose a source first.'; return; }
  btn.disabled = true; status.textContent = 'Fetching and analyzing the source. This may take several minutes…';
  try {
    const result = await runAgent('tracker', { url });
    const candidates = result.findings.map(c => AI.cleanCandidate(c, result.text, result.url, '', M.today())).filter(Boolean);
    const { added, duplicates } = await queueCandidates(candidates, 'market-tracker-agent');
    status.textContent = `Checked ${new Date().toLocaleString()}: ${added} findings queued; ${duplicates} duplicates skipped. Review findings in AI intake and review.`;
  } catch (e) { console.error(e); status.textContent = `Research failed: ${e.message}`; }
  finally { delete agentSignatures.dashboard; if (btn.isConnected) btn.disabled = false; }
}
let crawlTimer = null, crawlFetching = false;
async function loadCrawlStatus() {
  if (!$('#crawl-status') || view() !== 'tracker' || crawlFetching) return;
  crawlFetching = true;
  try {
    const response = await fetch(`${CONFIG.apiBase}/crawler`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
    const run = data.lastRun;
    const status = $('#crawl-status');
    if (status) status.textContent = run ? `${run.status}: ${run.pages} pages checked, ${run.queued} findings queued. Started ${new Date(run.started_at).toLocaleString()}.${run.errors.length ? ` Issues: ${run.errors.join('; ')}` : ''}` : 'No research runs yet.';
  } catch (e) {
    console.error(e); const status = $('#crawl-status');
    if (status) status.textContent = `Research status unavailable: ${e.message}`;
  } finally {
    crawlFetching = false;
    clearTimeout(crawlTimer);
    crawlTimer = view() === 'tracker' ? setTimeout(loadCrawlStatus, 10000) : null;
  }
}
async function crawlNow(btn) {
  btn.disabled = true;
  try {
    const response = await fetch(`${CONFIG.apiBase}/crawler`, { method: 'POST' });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
    await loadCrawlStatus();
  } catch (e) { console.error(e); const status = $('#crawl-status'); if (status) status.textContent = `Could not start research: ${e.message}`; }
  finally { if (btn.isConnected) btn.disabled = false; }
}

// ---------- opportunities ----------
function oppShell() {
  const f = S.opp;
  return html`<div class="head"><div><h1>Opportunities</h1><p>Academian’s own view of where services could fit. “Identified” means an internal idea that nobody has tested with the institution yet.</p></div><div class="acts"><button data-act="board" id="o-board">${S.board ? 'Show as table' : 'Show as board'}</button><button data-act="csv-opp">Export CSV</button><button class="pri" data-act="new-opp" data-w>Add opportunity</button></div></div>
  <div class="filters" data-set="opp"><div><label for="o-q">Search</label><input id="o-q" data-f="q" type="search" value="${f.q || ''}" placeholder="Institution, owner, action…"></div>${sel('o-country', 'Country', M.COUNTRIES, f.country)}${sel('o-product', 'Product', M.PRODUCTS, f.product)}${sel('o-service', 'Service', M.SERVICES, f.service)}${sel('o-stage', 'Lifecycle stage', M.OPP_STAGES, f.stage)}<div><span class="lab">&nbsp;</span><label class="check"><input id="o-archived" type="checkbox" data-f="archived" ${f.archived ? new Raw('checked') : ''}>Show archived</label></div></div><div id="o-out"></div>`;
}
const stageSel = o => html`<label class="hint" for="st-${o.id}">Lifecycle stage</label><select id="st-${o.id}" data-ostage-id="${o.id}" ${writable() ? '' : new Raw('disabled')}>${opts(M.OPP_STAGES, o.stage)}</select>`;
function oppList() {
  if (document.activeElement?.dataset?.ostageId) return; // do not redraw under an open menu
  const l = M.filterOpps(opps(), S.opp), day = M.today();
  const due = o => o.followUp ? html`<span class="${o.followUp < day && M.isOpen(o) ? 'late' : ''}">${o.followUp < day && M.isOpen(o) ? 'Overdue: ' : ''}${M.fmtDay(o.followUp)}</span>` : 'Not set';
  $('#o-out').innerHTML = put(html`<div class="count"><span>${l.length} of ${opps().filter(o => !!o.archived === !!S.opp.archived).length} opportunities</span></div>${!l.length ? html`<p class="empty">No opportunities match.</p>` : S.board ? html`<div class="board">${M.OPP_STAGES.map(s => { const c = l.filter(o => o.stage === s); return html`<div class="col"><h2><span>${s}</span><span>${c.length}</span></h2>${c.map(o => html`<div class="card">${openBtn('opp', o.id, o.institution)}<p class="sub">${o.title}</p><div>${o.value != null ? money(o.value, o.currency) + ' estimated' : 'No estimate'}</div><div>Owner: ${o.owner || 'none'}</div><div>Follow-up: ${due(o)}</div>${stageSel(o)}</div>`)}</div>`; })}</div>`
    : html`<div class="scroll"><table class="stack"><thead><tr><th>Opportunity</th><th>Services</th><th>Stage</th><th>Owner</th><th class="num">Estimated value</th><th class="num">Probability</th><th>Next action</th><th>Follow-up</th></tr></thead><tbody>${l.map(o => html`<tr><td>${openBtn('opp', o.id, o.institution)}<span class="sub">${o.title}</span></td><td>${(o.services || []).join(', ')}</td><td>${o.stage}</td><td>${o.owner || 'None'}</td><td class="num">${o.value != null ? money(o.value, o.currency) : 'Not entered'}</td><td class="num">${o.probability != null ? o.probability + '%' : 'Not entered'}</td><td>${o.nextAction}</td><td>${due(o)}</td></tr>`)}</tbody></table></div>`}`);
}

// ---------- weekly review ----------
function weekShell() {
  return html`<div class="head"><div><h1>Weekly review</h1><p id="w-range"></p>${agentStatusShell()}</div><div class="acts"><button data-act="week-prev">Previous week</button><button data-act="week-now">This week</button><button data-act="week-next">Next week</button></div></div><nav id="w-weeks" class="acts" aria-label="Recent and upcoming review weeks"></nav><div id="w-out"></div>
  <section style="margin-top:32px"><h2>Meeting notes and decisions</h2><label for="w-notes" class="hint">Saved for this week and visible to everyone with access.</label><textarea id="w-notes" rows="6"></textarea><p><button class="pri" data-act="save-week" data-w>Save notes</button> <span class="hint" id="w-saved"></span></p></section>`;
}
let notesFor = '', notesBase = '';
function week() {
  const w = M.weekly(devs(), opps(), S.week), n = s => html`<span class="hint">${s}</span>`;
  $('#w-range').textContent = `${M.fmtDay(w.start)} to ${M.fmtDay(w.end)}. Deadlines, qualification and overdue items show the position today.`;
  const weeks = CONFIG.agents && agentResults.weekly?.weeks?.length === 5 ? agentResults.weekly.weeks.map(x => x.start) : M.reviewWeeks(M.today());
  $('#w-weeks').innerHTML = put(weeks.map((start, i) => html`<button data-week="${start}" ${start === S.week ? new Raw('aria-current="date"') : ''}>${['3 weeks ago', '2 weeks ago', 'Last week', 'This week', 'Next week'][i]} (${M.fmtDay(start)})</button>`));
  const dl = (l, empty) => l.length ? html`<ul class="list">${l.slice(0, 12).map(d => html`<li>${openBtn('dev', d.id, d.institution)}<small>${d.stage}. ${d.announced ? 'Announced ' + M.fmtDay(d.announced) + '.' : ''}</small></li>`)}</ul>${l.length > 12 ? n(`and ${l.length - 12} more in the tracker, sorted by recently updated.`) : ''}` : html`<p class="empty">${empty}</p>`;
  const ol = (l, sub, empty) => l.length ? html`<ul class="list">${l.map(o => html`<li>${openBtn('opp', o.id, o.institution)}<small>${sub(o)}</small></li>`)}</ul>` : html`<p class="empty">${empty}</p>`;
  $('#w-out').innerHTML = put(html`<div class="grid">
  <section class="s12"><h2>Recommended priorities</h2>${w.priorities.length ? html`<ul class="list">${w.priorities.slice(0, 8).map(p => html`<li>${openBtn(p.kind, p.id, p.title)}<small>${p.why}</small></li>`)}</ul>` : html`<p class="empty">Nothing needs action.</p>`}</section>
  <section class="s6"><h2>Newly added developments (${w.created.length})</h2>${dl(w.created, 'No developments were added this week.')}</section>
  <section class="s6"><h2>Changes to existing records (${w.changed.length})</h2>${w.changed.length ? html`<ul class="list">${w.changed.map(({ d, entries }) => html`<li>${openBtn('dev', d.id, d.institution)}<small>${entries.map(e => Object.keys(e.changes || {}).map(k => M.DEV_LABELS[k] || k).join(', ') || e.note).join('; ')}</small></li>`)}</ul>` : html`<p class="empty">No existing records changed this week.</p>`}</section>
  <section class="s6"><h2>New RFPs and upcoming deadlines</h2>${w.rfps.length || w.upcoming.length ? html`<ul class="list">${w.rfps.map(d => html`<li>${openBtn('dev', d.id, d.institution)}<small>New RFP or RFI</small></li>`)}${w.upcoming.map(m => html`<li>${openBtn('dev', m.dev.id, m.dev.institution)}<small>${M.fmtDay(m.date)}: ${m.label}</small></li>`)}</ul>` : html`<p class="empty">No new RFPs, and no deadlines in the next 60 days.</p>`}</section>
  <section class="s6"><h2>New implementation and staffing signals (${w.signals.length})</h2>${dl(w.signals, 'No new signals this week.')}</section>
  <section class="s6"><h2>Opportunities to qualify (${w.qualify.length})</h2>${ol(w.qualify, o => o.nextAction || 'No next action recorded.', 'Nothing is waiting for qualification.')}</section>
  <section class="s6"><h2>Overdue actions (${w.overdue.length})</h2>${ol(w.overdue, o => `Due ${M.fmtDay(o.followUp)}. ${o.nextAction || ''}`, 'Nothing is overdue.')}</section></div>`);
  const r = find(S.rows.reviews, S.week), saved = r?.notes || '', t = $('#w-notes');
  if (notesFor !== S.week || t.value === notesBase) { t.value = saved; notesFor = S.week; notesBase = saved; }
  $('#w-saved').textContent = r?.updatedAt ? `Last saved ${stampDay(r.updatedAt)} by ${who(r.updatedBy)}.` : '';
}

// ---------- brief ----------
function briefView() {
  const b = M.buildBrief(devs(), opps());
  if (!$('#b-acts').children.length) $('#b-acts').innerHTML = put(html`${AI.narrationReady() ? html`<button data-act="narrate">Write AI summary</button>` : ''}<button data-act="copy-brief">Copy</button><button data-act="save-md">Export</button><button class="pri" data-act="snap" data-w>Save a snapshot</button>`);
  const snaps = [...(agentRows() || S.rows).briefs].sort((a, c) => c.createdAt.localeCompare(a.createdAt));
  $('#b-out').innerHTML = put(html`<p class="sub">${M.fmtDay(b.date)}</p><div id="b-ai">${S.narrative ? html`<div class="note"><p style="white-space:pre-line">${S.narrative}</p><p class="hint">Drafted by AI from the brief below. Check it before you share it.</p></div>` : ''}</div>
  <ul>${b.headline.map(x => html`<li>${x}</li>`)}</ul>
  ${b.sections.map(s => html`<section><h2>${s.title}</h2><p class="hint">${s.note}</p>${s.items.length ? html`<ul class="list">${s.items.map(i => html`<li>${openBtn(i.kind, i.id, i.head)}<div>${i.text}</div><small>${i.meta}</small>${i.sources.length ? html`<small>${srcLinks(i.sources)}</small>` : ''}</li>`)}</ul>` : html`<p class="empty">Nothing recorded.</p>`}</section>`)}
  <section><h2>Saved snapshots</h2>${snaps.length ? html`<ul class="list">${snaps.map(x => html`<li><button class="link" data-snap="${x.id}">Brief of ${M.fmtDay(x.date)}</button><small>Saved ${stampDay(x.createdAt)} by ${who(x.createdBy)}</small></li>`)}</ul>` : html`<p class="empty">No snapshots yet. Save one to keep this week’s version.</p>`}</section>`);
}

// ---------- local AI governance ----------
let governanceData = null, governanceError = '', governanceTimer = null, governanceFetching = false;
function governanceShell() {
  return html`<div class="head"><div><h1>AI governance dashboard</h1><p>Local services, model usage and agent activity for this application.</p></div>${CONFIG.agents ? html`<button data-act="governance-refresh">Refresh</button>` : ''}</div><div id="gov-out" role="status"></div>`;
}
function governanceView() {
  const out = $('#gov-out');
  if (!CONFIG.agents) { out.innerHTML = put(html`<p class="note">Governance monitoring is not configured for this environment.</p>`); return; }
  if (governanceError) out.innerHTML = put(html`<p class="err">Governance data is unavailable: ${governanceError}</p>`);
  else if (!governanceData) out.innerHTML = put(html`<p class="empty">Loading governance data…</p>`);
  else {
    const { service, agents, usage } = governanceData, running = agents.filter(a => a.running > 0).length;
    const names = { dashboard: 'Dashboard', tracker: 'Market tracker', weekly: 'Weekly review', brief: 'Intelligence brief', intake: 'AI intake and review' };
    out.innerHTML = put(html`<div class="grid">
      <section class="s6"><h2>AI service and model</h2><dl class="facts">
        <div><dt>Service</dt><dd>${service.name} (local)</dd></div><div><dt>Service status</dt><dd>${service.available ? 'Available' : 'Unavailable'}</dd></div>
        <div><dt>Configured model and version tag</dt><dd>${service.model}</dd></div><div><dt>Model installed</dt><dd>${service.available ? (service.installed ? 'Yes' : 'No') : 'Unknown'}</dd></div>
        <div><dt>Model digest</dt><dd>${service.digest || 'Unavailable'}</dd></div><div><dt>Ollama runtime version</dt><dd>${service.runtimeVersion || 'Unavailable'}</dd></div>
        <div><dt>Model cost</dt><dd>Unavailable</dd></div>
      </dl>${service.error ? html`<p class="err">${service.error}</p>` : ''}</section>
      <section class="s6"><h2>Usage and cost</h2><dl class="facts">
        <div><dt>Tracked model calls</dt><dd>${usage.calls}</dd></div><div><dt>Input / output tokens</dt><dd>${usage.inputTokens} / ${usage.outputTokens}</dd></div>
        <div><dt>Total cost to date</dt><dd>Unavailable</dd></div><div><dt>First measured call</dt><dd>${usage.since ? stampDay(usage.since) : 'No measured calls yet'}</dd></div>
      </dl><p class="hint">Ollama runs locally; compute, energy and infrastructure costs are not measured. No billing integration is configured, so a total cannot be calculated. Usage before monitoring was enabled is not included.${usage.unmeteredRuns ? ` ${usage.unmeteredRuns} failed or unmetered agent runs are excluded from token totals.` : ''}</p>
      ${usage.models.length ? html`<h3>Tracked models</h3><ul class="list">${usage.models.map(m => html`<li>${m.model}<small>${m.calls} calls · ${m.inputTokens} input / ${m.outputTokens} output tokens · Cost unavailable</small></li>`)}</ul>` : ''}</section>
      <section class="s12"><h2>Agents (${agents.length} configured, ${running} running)</h2><p class="hint">Page agents run when their page loads or refreshes. Internet research runs every two hours while the backend is running; its status appears in the market tracker. Idle means no request is currently executing; it does not indicate service health.</p>
      <div class="scroll"><table class="stack"><thead><tr><th>Agent</th><th>Current state</th><th>Last run</th><th>Last outcome</th></tr></thead><tbody>${agents.map(a => html`<tr><td>${names[a.name]}</td><td>${a.running ? `Running (${a.running})` : 'Idle'}</td><td>${a.lastRun ? stampDay(a.lastRun.started_at) : 'Not run yet'}</td><td>${a.lastRun ? `${a.lastRun.status} (${a.lastRun.mode === 'view' ? 'page refresh' : a.lastRun.mode})` : 'Not run yet'}</td></tr>`)}</tbody></table></div></section>
    </div>`);
    labelCells(out);
  }
  if (!governanceFetching && !governanceTimer) loadGovernance();
}
async function loadGovernance() {
  if (governanceFetching) return;
  governanceFetching = true;
  try {
    const response = await fetch(`${CONFIG.apiBase}/governance`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
    governanceData = data; governanceError = '';
  } catch (e) { console.error(e); governanceError = e.message; }
  finally {
    governanceFetching = false;
    if (view() === 'governance') {
      governanceTimer = setTimeout(() => { governanceTimer = null; loadGovernance(); }, 10000);
      governanceView();
    }
  }
}

// ---------- AI intake ----------
function intakeShell() {
  const i = S.ingest;
  return html`<div class="head"><div><h1>AI intake and review</h1><p>Give ${CONFIG.agents ? 'the local agent' : 'Claude'} the text of a public page. It suggests records, checks for duplicates and puts them in the queue. Nothing reaches the tracker until a person accepts it.</p>${agentStatusShell()}</div></div>
  <div class="grid"><section class="s6"><h2>Read a source</h2><div id="i-off" class="note" hidden></div><form id="intake"><div class="f"><label for="i-url">Link to the source</label><input id="i-url" type="url" value="${i.url || ''}" placeholder="https://…"></div><div class="f"><label for="i-date">Publication date, if shown</label><input id="i-date" value="${i.date || ''}" placeholder="YYYY-MM-DD"></div><div class="f"><label for="i-text">Text of the page</label><textarea id="i-text" rows="10">${i.text || ''}</textarea><p class="hint">${CONFIG.agents ? 'Use public text only. It is sent to the local Ollama model.' : 'Use public text only. It is sent to Claude under your account.'}</p></div><p class="err" id="i-err" hidden></p><div class="acts"><button class="pri" id="i-go">Find developments</button><button type="button" id="i-stop" data-act="stop-ai" hidden>Stop</button></div></form></section><section class="s6"><h2>Waiting for review</h2><div id="i-out"></div></section></div>`;
}
function intake() {
  const off = $('#i-off'); off.hidden = AI.aiReady() && writable(); if (!off.hidden) off.textContent = writable() ? 'Claude is not available in this view, so automatic reading is off. You can still add records by hand and review the queue.' : 'You have view access, so you cannot add findings.';
  if (!busy) $('#i-go').disabled = !AI.aiReady() || !writable();
  const l = pendingProps().sort((a, b) => b.createdAt.localeCompare(a.createdAt)), done = S.rows.proposals.filter(p => p.status !== 'pending').length;
  $('#i-out').innerHTML = put(html`${l.length ? html`<ul class="list">${l.map(p => html`<li>${openBtn('prop', p.id, p.institution)}<small>${p.kind === 'new' ? 'New record' : p.kind === 'change' ? 'Change to an existing record' : 'Looks like a duplicate'}. ${p.fields.summary || p.rationale || ''}</small>${p.quoteFound ? '' : html`<small class="late">The supporting quote was not found in the source text.</small>`}</li>`)}</ul>` : html`<p class="empty">The queue is empty.</p>`}${done ? html`<p class="hint">${done} findings already reviewed.</p>` : ''}`);
}
let busy = null;
async function runIntake() {
  const err = m => { $('#i-err').textContent = m; $('#i-err').hidden = !m; }, url = $('#i-url').value.trim(), text = $('#i-text').value.trim(), published = $('#i-date').value.trim();
  if (!M.safeUrl(url)) return err('Enter the source link, starting with https://.');
  if (published && !M.validDay(published)) return err('Use YYYY-MM-DD or YYYY-MM for the date.');
  if (text.length < 80) return err('Paste the text of the page.');
  err(''); const go = $('#i-go'); busy = new AbortController(); go.disabled = true; go.textContent = 'Reading…'; $('#i-stop').hidden = false;
  try {
    const found = await AI.extract({ text, url, published }, busy.signal);
    const { added: n, duplicates: dup } = await queueCandidates(found, 'ai-intake');
    S.ingest = {}; ['i-url', 'i-date', 'i-text'].forEach(i => $('#' + i) && ($('#' + i).value = ''));
    toast(n ? `${n} finding${n > 1 ? 's' : ''} added to the queue.${dup ? ` ${dup} already in the tracker or queue.` : ''}` : dup ? 'Everything in this text is already in the tracker or queue.' : 'No relevant developments were found in this text.');
  } catch (e) { if ($('#i-err')) err(e.name === 'AbortError' ? 'Stopped.' : CONFIG.agents ? e.message : e?.code && AI.aiError(e) || failText(e)); }
  busy = null; if ($('#i-go')) { $('#i-go').disabled = false; $('#i-go').textContent = 'Find developments'; $('#i-stop').hidden = true; }
}

// ---------- guide ----------
function guide() {
  return html`<div class="doc"><div class="head"><div><h1>Guide and data</h1></div></div>
  <div class="note"><p>Signed in as <b>${S.me.name || 'a viewer'}</b> with ${S.me.isAdmin ? 'administrator' : S.me.canWrite ? 'contributor' : 'viewer'} access. Data: ${S.store?.label || 'not connected'}.</p></div>
  <h2>How records are classified</h2><ul><li><b>Evidence</b> describes how well a market development is supported: confirmed, potential lead or unverified. A confirmed development must have a source link.</li><li><b>Lifecycle stage</b> describes Academian’s own opportunity. The two are set separately, and changing one never changes the other.</li><li>Only a person can create an opportunity, enter a value, set a probability or record a booking.</li></ul>
  <h2>What updates itself</h2><ul><li>The dashboard, weekly review, recommended priorities and brief recalculate from saved records.</li><li>Recommended priorities follow fixed rules and always show the reason.</li><li>Internet research runs every two hours while the backend is running. Findings enter the review queue; AI intake also accepts pasted text.</li><li>AI suggestions never touch owners, values, notes or any other opportunity field. If you edited a tracker field by hand, a later suggestion for it is left unticked.</li></ul>
  <h2>Access</h2><ul><li>The app is private to its owner until shared from the Share menu.</li><li>Viewers can read everything, including pipeline values. Contributors can add and edit. Editors and the owner can also restore a backup and publish changes to the app.</li></ul>
  <h2>Backup and transfer</h2><p>The backup holds every record with its full history, in the format the AWS version reads.</p><div class="acts"><button data-act="backup">Download backup (JSON)</button>${S.me.isAdmin ? html`<label class="btn" style="display:inline-flex;align-items:center;margin:0" for="g-file">Restore missing records<input id="g-file" type="file" accept="application/json,.json" style="position:absolute;opacity:0;width:1px;height:1px;min-height:0"></label>` : ''}${CONFIG.agents && S.me.isAdmin ? html`<button data-act="import-browser">Import previous browser data</button>` : ''}</div><p class="hint">Restoring adds records that are not here already. It never overwrites one.</p></div>`;
}
async function restore(file) {
  let data; try { data = JSON.parse(await file.text()); } catch { return toast('That file is not a valid backup.'); }
  if (CONFIG.agents) { const { added } = await S.store.importMissing(data); return toast(added ? `${added} records restored.` : 'Nothing was missing.'); }
  let n = 0;
  for (const c of COLLS) for (const r of Array.isArray(data[c]) ? data[c] : []) if (r && typeof r.id === 'string' && /^[\w.~-]{1,120}$/.test(r.id) && !find(S.rows[c], r.id)) { const { id, ...d } = r; await S.store.create(c, id, d); n++; }
  toast(n ? `${n} records restored.` : 'Nothing was missing.');
}

// ---------- drawer ----------
const D = $('#drawer');
const show = (title, sub, body, foot) => { D.innerHTML = put(html`<div class="dhead"><div><h2 tabindex="-1" id="dt">${title}</h2>${sub ? html`<p class="sub">${sub}</p>` : ''}</div><button data-act="close" aria-label="Close">Close</button></div>${body}${foot ? html`<div class="dfoot">${foot}</div>` : ''}`); if (!TOAST.isConnected) D.append(TOAST); if (!D.open) D.showModal(); if (!writable()) $$('[data-w]', D).forEach(b => b.hidden = true); };
const facts = (rec, keys, L) => html`<dl class="facts">${keys.map(k => html`<div><dt>${L[k]}</dt><dd>${['announced', 'verified', 'followUp'].includes(k) ? M.fmtDay(rec[k]) || 'Not stated' : Array.isArray(rec[k]) ? rec[k].join(', ') || 'Not stated' : rec[k] === true ? 'Yes' : rec[k] || 'Not stated'}</dd></div>`)}</dl>`;
const history = (rec, L) => html`<section><h2>History</h2><ul class="list">${M.historyList(rec).slice(0, 60).map(h => html`<li><b>${h.action === 'created' ? 'Created' : h.action === 'interaction' ? 'Interaction' : h.action === 'ai-accepted' ? 'AI suggestion accepted' : 'Updated'}</b> by ${who(h.by)}<small>${stampDay(h.at)}</small>${h.note ? html`<div>${h.note}</div>` : ''}${Object.entries(h.changes || {}).map(([k, c]) => html`<small>${L[k] || k}: ${c.from} → ${c.to}</small>`)}</li>`)}</ul></section>`;

function openRec(kind, id) { S.drawer = { kind, id, mode: 'view' }; drawDrawer(); D.scrollTop = 0; $('#dt')?.focus(); }
function drawDrawer() {
  const { kind, id } = S.drawer || {}; if (!kind || S.drawer.mode !== 'view') return;
  const r = find({ dev: devs(), opp: opps(), prop: S.rows.proposals }[kind], id); if (!r) { closeDrawer(); return; }
  ({ dev: devView, opp: oppView, prop: propView })[kind](r);
}
function devView(d) {
  const linked = M.live(opps()).filter(o => o.devId === d.id), other = M.live(devs()).filter(x => x.id !== d.id && M.normName(x.institution) === M.normName(d.institution));
  show(d.institution, [place(d), d.type].filter(Boolean).join(' · '), html`<div class="dbody">${d.archived ? html`<div class="note">This record is archived.</div>` : ''}
  <label for="ev">Evidence classification</label><select id="ev" data-evidence="${d.id}" ${writable() ? '' : new Raw('disabled')}>${opts(M.EVIDENCE, d.evidence)}</select><p class="err" id="ev-err" hidden></p>
  <section><h2>Evidence summary</h2><p>${d.summary || 'No summary recorded.'}</p><p>${srcLinks(d.sources)}</p></section>
  ${facts(d, ['product', 'areas', 'category', 'stage', 'currentEnv', 'targetEnv', 'announced', 'timeline', 'partner', 'verified', 'serviceFit', 'notes'], M.DEV_LABELS)}
  ${(d.milestones || []).length ? html`<section><h2>Milestones and deadlines</h2><ul class="list">${[...d.milestones].sort((a, b) => a.date.localeCompare(b.date)).map(m => html`<li><b>${M.fmtDay(m.date)}</b> ${m.label}<small>${m.kind}</small></li>`)}</ul></section>` : ''}
  <section><h2>Academian opportunities</h2>${linked.length ? html`<ul class="list">${linked.map(o => html`<li>${openBtn('opp', o.id, o.title)}<small>${o.stage}</small></li>`)}</ul>` : html`<p class="empty">None. This development has not been judged an opportunity.</p>`}</section>
  ${other.length ? html`<section><h2>Other records for this institution</h2><ul class="list">${other.map(x => html`<li>${openBtn('dev', x.id, x.category)}<small>${x.stage}</small></li>`)}</ul></section>` : ''}
  ${history(d, M.DEV_LABELS)}</div>`, html`<button class="pri" data-act="edit" data-w>Edit</button><button data-act="opp-from" data-w>Create opportunity</button><button data-act="verify" data-w>Mark verified today</button><button data-act="archive" data-w>${d.archived ? 'Restore' : 'Archive'}</button>`);
}
function oppView(o) {
  const d = find(devs(), o.devId);
  show(o.title, [o.institution, o.country].filter(Boolean).join(' · '), html`<div class="dbody">${o.archived ? html`<div class="note">This record is archived.</div>` : ''}${stageSel(o)}
  ${o.stage === 'Identified' ? html`<div class="note" style="margin-top:14px">This is an internal idea. The institution has not confirmed a need for outside services.</div>` : ''}
  <dl class="facts"><div><dt>Estimated value</dt><dd>${o.value != null ? money(o.value, o.currency) : 'Not entered'}</dd></div><div><dt>Probability of conversion</dt><dd>${o.probability != null ? o.probability + '%' : 'Not entered'}</dd></div><div><dt>Confirmed booking</dt><dd>${o.booking != null ? money(o.booking, o.currency) : 'None'}</dd></div><div><dt>Follow-up date</dt><dd class="${o.followUp && o.followUp < M.today() && M.isOpen(o) ? 'late' : ''}">${M.fmtDay(o.followUp) || 'Not set'}</dd></div></dl>
  ${facts(o, ['nextAction', 'owner', 'relOwner', 'stakeholders', 'services', 'product', 'requirements', 'staffing', 'notes', 'leadership'], { ...M.OPP_LABELS })}
  <section><h2>Linked development</h2>${d ? html`<p>${openBtn('dev', d.id, d.institution)} ${chip(d.evidence)}</p><p class="sub">${d.stage}</p>` : html`<p class="empty">None.</p>`}</section>
  <section data-w><h2>Log an interaction</h2><form id="ix"><div class="two"><div class="f"><label for="ix-type">Type</label><select id="ix-type">${opts(['Call', 'Email', 'Meeting', 'Event', 'Internal update'], 'Call')}</select></div><div class="f"><label for="ix-date">Date</label><input id="ix-date" type="date" value="${M.today()}"></div></div><div class="f"><label for="ix-text">What happened</label><textarea id="ix-text"></textarea></div><button>Add to history</button></form></section>
  ${history(o, M.OPP_LABELS)}</div>`, html`<button class="pri" data-act="edit" data-w>Edit</button><button data-act="archive" data-w>${o.archived ? 'Restore' : 'Archive'}</button>`);
}
function propView(p) {
  const d = p.targetId && find(devs(), p.targetId), picks = M.defaultPicks(p, d);
  show(p.institution, p.kind === 'new' ? 'Suggested new record' : 'Suggested change to an existing record', html`<div class="dbody"><form id="prop">
  ${p.quote ? html`<p>Supporting quote${p.quoteFound ? ', found in the source text:' : ':'}</p><blockquote>${p.quote}</blockquote>` : ''}${p.quoteFound ? '' : html`<p class="late">The quote was not found in the source text, so check the source yourself.</p>`}
  ${p.rationale ? html`<p><b>Why it matters:</b> ${p.rationale}</p>` : ''}${p.serviceFit?.length ? html`<p><b>Possible services (AI suggestion):</b> ${p.serviceFit.join(', ')}</p>` : ''}${p.nextStep ? html`<p><b>Suggested next step:</b> ${p.nextStep}</p>` : ''}
  <fieldset><legend>Fields to accept</legend>${Object.keys(p.fields).map(k => html`<label class="check" style="align-items:start;padding:8px 0"><input type="checkbox" name="pick" value="${k}" ${picks.includes(k) ? new Raw('checked') : ''} ${p.kind === 'new' && ['institution', 'country'].includes(k) ? new Raw('disabled') : ''}><span><b>${M.DEV_LABELS[k] || k}</b><br>${d ? html`<span class="sub">Now: ${M.brief(d[k])}</span>` : ''}${k === 'sources' ? srcLinks(p.fields.sources) : M.brief(p.fields[k])}${d?.manual?.[k] ? html`<span class="hint">Edited by a person, so this is not ticked for you.</span>` : ''}</span></label>`)}</fieldset>
  ${p.kind === 'new' ? html`<div class="two"><div class="f"><label for="p-country">Country</label><select id="p-country">${opts(M.COUNTRIES, p.fields.country, 'Choose…')}</select></div><div class="f"><label for="p-ev">Evidence classification</label><select id="p-ev">${opts(M.EVIDENCE, p.fields.evidence)}</select></div></div>` : ''}<p class="err" id="p-err" hidden></p></form></div>`,
    html`<button class="pri" data-act="accept" data-w>${p.kind === 'new' ? 'Add to tracker' : 'Apply ticked fields'}</button><button data-act="reject" data-w>Reject</button>`);
}

// ---------- forms ----------
const FD = [['institution', 'text'], ['country', M.COUNTRIES], ['region', 'text'], ['type', M.TYPES], ['product', M.PRODUCTS], ['category', M.CATEGORIES], ['evidence', M.EVIDENCE], ['stage', M.STAGES], ['announced', 'text', 'YYYY-MM-DD or YYYY-MM'], ['verified', 'date'], ['partner', 'text'], ['timeline', 'text'], ['currentEnv', 'area'], ['targetEnv', 'area'], ['summary', 'area'], ['areas', 'checks', M.AREAS], ['sources', 'rows'], ['milestones', 'rows'], ['serviceFit', 'checks', M.SERVICES], ['notes', 'area']];
const FO = [['title', 'text'], ['institution', 'text'], ['country', M.COUNTRIES], ['product', M.PRODUCTS], ['stage', M.OPP_STAGES], ['devId', 'dev'], ['owner', 'person'], ['relOwner', 'person'], ['value', 'num'], ['currency', M.CURRENCIES], ['probability', 'num'], ['booking', 'num', 'Only once the stage is Won. Kept apart from the estimate.'], ['nextAction', 'text'], ['followUp', 'date'], ['services', 'checks', M.SERVICES], ['requirements', 'area'], ['staffing', 'area'], ['stakeholders', 'area'], ['notes', 'area'], ['leadership', 'bool']];
const SHORT = t => Array.isArray(t) || ['text', 'date', 'num', 'dev', 'person'].includes(t);
const rowHtml = (k, r = {}) => k === 'sources' ? html`<div class="row" data-row="sources"><input data-k="url" aria-label="Source link" placeholder="https://…" value="${r.url || ''}"><input data-k="title" aria-label="Source title" placeholder="Title" value="${r.title || ''}"><input data-k="published" aria-label="Publication date" placeholder="YYYY-MM-DD" value="${r.published || ''}"><button type="button" data-act="row-del">Remove</button></div>`
  : html`<div class="row ms" data-row="milestones"><input data-k="date" aria-label="Milestone date" placeholder="YYYY-MM-DD" value="${r.date || ''}"><input data-k="label" aria-label="Milestone" placeholder="What happens" value="${r.label || ''}"><select data-k="kind" aria-label="Milestone type">${opts(['Milestone', 'Go-live', 'RFP deadline'], r.kind || 'Milestone')}</select><button type="button" data-act="row-del">Remove</button></div>`;
function field([k, t, x], v, L) {
  const id = 'f-' + k, lab = html`<label for="${id}">${L[k]}</label>`, err = html`<p class="err" data-err="${k}" hidden></p>`, hint = typeof x === 'string' ? html`<p class="hint">${x}</p>` : '';
  if (Array.isArray(t)) return html`<div class="f">${lab}<select id="${id}" name="${k}">${opts(t, v, 'Choose…')}</select>${err}</div>`;
  if (t === 'area') return html`<div class="f">${lab}<textarea id="${id}" name="${k}">${v || ''}</textarea>${err}</div>`;
  if (t === 'checks') return html`<fieldset><legend>${L[k]}</legend><div class="checks">${x.map(o => html`<label class="check"><input type="checkbox" name="${k}" value="${o}" ${(v || []).includes(o) ? new Raw('checked') : ''}>${o}</label>`)}</div></fieldset>`;
  if (t === 'bool') return html`<label class="check"><input type="checkbox" id="${id}" name="${k}" ${v ? new Raw('checked') : ''}>${L[k]}</label>`;
  if (t === 'rows') return html`<fieldset id="rows-${k}"><legend>${L[k]}</legend>${(v || []).map(r => rowHtml(k, r))}<button type="button" data-act="row-add" data-rows="${k}">Add ${k === 'sources' ? 'source' : 'milestone'}</button>${err}</fieldset>`;
  if (t === 'dev') return html`<div class="f">${lab}<select id="${id}" name="${k}"><option value="">None</option>${M.live(devs()).sort((a, b) => a.institution.localeCompare(b.institution)).map(d => html`<option value="${d.id}" ${d.id === v ? new Raw('selected') : ''}>${d.institution}: ${d.category}</option>`)}</select></div>`;
  return html`<div class="f">${lab}<input id="${id}" name="${k}" ${t === 'person' ? new Raw('list="people" autocomplete="off"') : ''} type="${t === 'date' ? 'date' : 'text'}" ${t === 'num' ? new Raw('inputmode="decimal"') : ''} value="${v ?? ''}">${hint}${err}</div>`;
}
function openForm(kind, rec, id = '') {
  S.drawer = { kind, id, mode: 'edit', base: rec };
  const F = kind === 'dev' ? FD : FO, L = kind === 'dev' ? M.DEV_LABELS : M.OPP_LABELS;
  const people = [...new Set(opps().flatMap(o => [o.owner, o.relOwner]).filter(Boolean))];
  show(id ? `Edit ${rec.institution}` : kind === 'dev' ? 'Add development' : 'Add opportunity', '', html`<form id="rec" class="dbody" novalidate><div class="two">${F.filter(f => SHORT(f[1])).map(f => field(f, rec[f[0]], L))}</div>${F.filter(f => !SHORT(f[1])).map(f => field(f, rec[f[0]], L))}<datalist id="people">${people.map(p => html`<option value="${p}">`)}</datalist></form>`, html`<button class="pri" data-act="save">Save</button><button data-act="cancel">Cancel</button>`);
  D.scrollTop = 0; $('#rec input')?.focus();
}
function readForm() {
  const F = S.drawer.kind === 'dev' ? FD : FO, el = $('#rec'), o = {};
  for (const [k, t] of F) {
    if (t === 'checks') o[k] = $$(`[name="${k}"]:checked`, el).map(x => x.value);
    else if (t === 'bool') o[k] = el.elements[k].checked;
    else if (t === 'rows') o[k] = $$(`[data-row="${k}"]`, el).map(r => Object.fromEntries($$('[data-k]', r).map(i => [i.dataset.k, i.value.trim()]))).filter(r => r.url || r.title || r.date || r.label);
    else if (t === 'num') { const v = el.elements[k].value.replace(/[,\s$]/g, ''); o[k] = v === '' ? null : Number(v); }
    else o[k] = el.elements[k].value.trim();
  }
  return o;
}
async function saveForm(btn) {
  const { kind, id, base } = S.drawer, coll = kind === 'dev' ? 'developments' : 'opportunities', vals = readForm(), errs = (kind === 'dev' ? M.validateDev : M.validateOpp)(vals);
  $$('[data-err]', D).forEach(e => { e.textContent = errs[e.dataset.err] || ''; e.hidden = !errs[e.dataset.err]; });
  if (Object.keys(errs).length) { const f = $(`[name="${Object.keys(errs)[0]}"]`, D) || $(`#rows-${Object.keys(errs)[0]} input`, D); f?.focus(); toast('Check the marked fields.'); return; }
  await guard(btn, async () => {
    if (id) { const ok = await changeRec(coll, base, M.diff(base, vals, Object.keys(vals))); toast(ok ? 'Saved.' : 'No changes to save.'); openRec(kind, id); }
    else {
      if (kind === 'dev' && !S.drawer.dupOk) { const m = M.matchDev(vals, devs()); if (m.dev) { S.drawer.dupOk = true; toast(`${m.dev.institution} is already tracked. Select Save again to add a second record.`); return; } }
      const nid = await createRec(coll, vals); toast('Saved.'); find(S.rows[coll], nid) ? openRec(kind, nid) : closeDrawer();
    }
  });
}
function closeDrawer() { S.drawer = null; document.body.append(TOAST); if (D.open) D.close(); }
const dirty = () => S.drawer?.mode === 'edit' && $('#rec') && Object.keys(M.diff(S.drawer.base, readForm(), Object.keys(readForm()))).length > 0;
function tryClose() { if (dirty() && !S.drawer.warned) { S.drawer.warned = true; toast('You have unsaved changes. Close again to discard them.'); return; } closeDrawer(); }

// ---------- actions ----------
const cur = () => find(S.drawer.kind === 'dev' ? devs() : S.drawer.kind === 'opp' ? opps() : S.rows.proposals, S.drawer.id), curColl = () => S.drawer.kind === 'dev' ? 'developments' : 'opportunities';
const oppCols = Object.fromEntries(Object.entries(M.OPP_LABELS).filter(([k]) => !['devId', 'archived'].includes(k)));
const devCols = Object.fromEntries(Object.entries(M.DEV_LABELS).filter(([k]) => k !== 'archived'));
const ACT = {
  close: tryClose, cancel: () => S.drawer.id ? (dirty() && !S.drawer.warned ? tryClose() : openRec(S.drawer.kind, S.drawer.id)) : tryClose(), save: b => saveForm(b),
  'agent-refresh': () => scheduleAgent(view(), true),
  'governance-refresh': () => { clearTimeout(governanceTimer); governanceTimer = null; loadGovernance(); },
  research,
  'crawl-now': crawlNow,
  'import-browser': b => guard(b, async () => {
    const raw = localStorage.getItem('radar');
    if (!raw) { toast('No previous browser data was found for this address.'); return; }
    let data;
    try { data = JSON.parse(raw); } catch { toast('The previous browser data is not valid JSON.'); return; }
    if (!data || typeof data !== 'object' || Array.isArray(data)) { toast('The previous browser data is not valid.'); return; }
    const backup = Object.fromEntries(COLLS.map(c => [c, Object.entries(data[c] || {}).map(([id, record]) => ({ ...record, id }))]));
    await restore(new Blob([JSON.stringify(backup)]));
  }),
  'new-dev': () => openForm('dev', { country: '', evidence: 'Unverified information', stage: 'Status not stated', verified: M.today(), sources: [{}] }),
  'new-opp': () => openForm('opp', { stage: 'Identified' }),
  edit: () => openForm(S.drawer.kind, cur(), S.drawer.id),
  'opp-from': () => { const d = cur(); openForm('opp', { stage: 'Identified', devId: d.id, institution: d.institution, country: d.country, product: d.product, currency: d.country === 'Canada' ? 'CAD' : 'USD', services: d.serviceFit || [] }); },
  verify: b => guard(b, async () => { await changeRec('developments', cur(), { verified: M.today() }, { note: 'Sources checked again', manual: false }); toast('Marked as verified today.'); }),
  archive: b => guard(b, async () => { const r = cur(); await changeRec(curColl(), r, { archived: !r.archived }, { manual: false }); toast(r.archived ? 'Restored.' : 'Archived. Tick “Show archived” to find it again.'); closeDrawer(); }),
  accept: b => guard(b, async () => {
    const p = cur(), picks = $$('[name=pick]:checked', D).map(x => x.value), f = Object.fromEntries(picks.map(k => [k, p.fields[k]])), done = { status: 'accepted', reviewedBy: S.me.id, reviewedAt: new Date().toISOString() };
    if (p.kind === 'new') {
      const rec = { type: 'Other', product: 'Other or not stated', category: 'Market development', stage: 'Status not stated', ...f, institution: p.institution, country: $('#p-country').value, evidence: $('#p-ev').value, serviceFit: p.serviceFit || [] }, e = Object.values(M.validateDev(rec))[0];
      if (e) { $('#p-err').textContent = e; $('#p-err').hidden = false; return; }
      const m = M.matchDev(rec, devs()); if (m.dev && !S.drawer.dupOk) { S.drawer.dupOk = true; $('#p-err').textContent = `${m.dev.institution} is already tracked. Select Add to tracker again to keep both.`; $('#p-err').hidden = false; return; }
      done.targetId = await createRec('developments', rec, 'Accepted from the AI review queue');
    } else { const d = find(devs(), p.targetId); if (!d) return toast('The original record no longer exists.'); const next = { ...d, ...f }, e = Object.values(M.validateDev(next))[0]; if (e) { $('#p-err').textContent = e; $('#p-err').hidden = false; return; } await changeRec('developments', d, f, { action: 'ai-accepted', manual: false }); }
    await S.store.patch('proposals', p.id, done); toast('Added to the tracker.'); closeDrawer();
  }),
  reject: b => guard(b, async () => { await S.store.patch('proposals', cur().id, { status: 'rejected', reviewedBy: S.me.id, reviewedAt: new Date().toISOString() }); toast('Rejected.'); closeDrawer(); }),
  'row-add': b => { const t = document.createElement('div'); t.innerHTML = put(rowHtml(b.dataset.rows)); b.before(t.firstElementChild); b.previousElementSibling.querySelector('input').focus(); },
  'row-del': b => b.closest('.row').remove(),
  'csv-dev': () => download(`ellucian-developments-${M.today()}.csv`, M.toCsv(M.filterDevs(devs(), S.dev), devCols)),
  'csv-opp': () => download(`academian-opportunities-${M.today()}.csv`, M.toCsv(M.filterOpps(opps(), S.opp), oppCols)),
  backup: () => download(`migration-radar-backup-${M.today()}.json`, JSON.stringify({ exportedAt: new Date().toISOString(), schema: 1, ...S.rows }, null, 1)),
  'clear-dev': () => { S.dev = { sort: S.dev.sort }; render(true); }, more: () => { S.shown += 60; render(); },
  board: () => { S.board = !S.board; $('#o-board').textContent = S.board ? 'Show as table' : 'Show as board'; render(); },
  'week-prev': () => goWeek(M.addDays(S.week, -7)), 'week-next': () => goWeek(M.addDays(S.week, 7)), 'week-now': () => goWeek(M.weekStart(M.today())),
  'save-week': b => guard(b, async () => { const notes = $('#w-notes').value, d = { notes, updatedAt: new Date().toISOString(), updatedBy: S.me.id }; await (find(S.rows.reviews, S.week) ? S.store.patch('reviews', S.week, d) : S.store.create('reviews', S.week, d)); notesBase = notes; toast('Notes saved.'); }),
  'copy-brief': () => copy(M.briefMarkdown(M.buildBrief(devs(), opps()), S.narrative)), 'save-md': () => download(`ellucian-brief-${M.today()}.md`, M.briefMarkdown(M.buildBrief(devs(), opps()), S.narrative)),
  snap: b => guard(b, async () => { const now = new Date().toISOString(); await S.store.create('briefs', `${M.today()}-${M.rid()}`, { date: M.today(), markdown: M.briefMarkdown(M.buildBrief(devs(), opps()), S.narrative), createdAt: now, createdBy: S.me.id }); toast('Snapshot saved.'); }),
  narrate: b => guard(b, async () => { b.textContent = 'Writing…'; try { S.narrative = await AI.narrate(M.buildBrief(devs(), opps()), t => { S.narrative = t; if (view() === 'brief') render(); }); } catch (e) { S.narrative = ''; toast(AI.aiError(e)); } b.textContent = 'Write AI summary'; render(); }),
  'stop-ai': () => busy?.abort(),
};
function goWeek(w) { const t = $('#w-notes'); if (t.value !== notesBase && !goWeek.warned) { goWeek.warned = true; return toast('These notes are not saved. Select the week again to discard them.'); } goWeek.warned = false; S.week = w; render(); }

document.addEventListener('click', e => {
  const t = e.target.closest('[data-act],[data-open],[data-go],[data-ev],[data-snap],[data-week],[data-sample],.bar'); if (!t) return; const s = t.dataset;
  if (s.sample != null) { if (S.drawer?.mode === 'edit' && dirty()) return tryClose(); return openForm('dev', structuredClone(SAMPLE_DEVELOPMENTS[Number(s.sample)])); }
  if (s.week) return goWeek(s.week);
  if (s.act) { ACT[s.act](t); return; }
  if (s.open) { const i = s.open.indexOf(':'); if (S.drawer?.mode === 'edit' && dirty()) return tryClose(); return openRec(s.open.slice(0, i), s.open.slice(i + 1)); }
  if (s.snap) { const b = find(S.rows.briefs, s.snap); S.drawer = { kind: 'snap', mode: 'snap' }; return show(`Brief of ${M.fmtDay(b.date)}`, '', html`<div class="dbody"><pre style="white-space:pre-wrap;font:15px/1.55 Inter,system-ui,sans-serif">${b.markdown}</pre></div>`); }
  const go = (v, set, f) => { if (set) S[set] = { ...(set === 'dev' && { sort: 'newest' }), ...f }; if (view() === v) render(true); else location.hash = v; };
  if (s.go) return go(s.go); if (s.ev) return go('tracker', 'dev', { evidence: s.ev });
  for (const k of ['country', 'product', 'stage']) if (s[k]) return go('tracker', 'dev', { [k]: s[k] });
  if (s.ostage) return go('opportunities', 'opp', { stage: s.ostage }); if (s.oproduct) return go('opportunities', 'opp', { product: s.oproduct }); if (s.none) return go('opportunities', 'opp', {});
});
const onFilter = e => { const f = e.target.dataset?.f; if (!f) return false; const set = e.target.closest('[data-set]').dataset.set; S[set][f] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; S.shown = 60; render(); return true; };
document.addEventListener('input', e => { if (e.target.type === 'search') onFilter(e); if (e.target.form?.id === 'intake') S.ingest = { url: $('#i-url').value, date: $('#i-date').value, text: $('#i-text').value }; });
document.addEventListener('change', async e => {
  const t = e.target, s = t.dataset;
  if (s.f && t.type !== 'search') return onFilter(e);
  if (s.ostageId) { const o = find(opps(), s.ostageId), v = t.value; if (o.booking != null && v !== 'Won') { t.value = o.stage; return toast('This opportunity has a confirmed booking. Clear the booking before you move it out of Won.'); } t.blur(); try { await changeRec('opportunities', o, { stage: v }); toast(`Moved to ${v}.`); } catch (x) { t.value = o.stage; toast(failText(x)); } return render(); }
  if (s.evidence) { const d = find(devs(), s.evidence), er = M.validateDev({ ...d, evidence: t.value }).evidence; $('#ev-err').textContent = er || ''; $('#ev-err').hidden = !er; if (er) { t.value = d.evidence; return; } try { await changeRec('developments', d, { evidence: t.value }); toast('Classification saved.'); } catch (x) { t.value = d.evidence; toast(failText(x)); } return; }
  if (t.id === 'g-file' && t.files[0]) { const f = t.files[0]; t.value = ''; guard(null, () => restore(f)); }
});
document.addEventListener('submit', e => {
  e.preventDefault(); const f = e.target;
  if (f.id === 'intake') runIntake();
  if (f.id === 'rec') saveForm($('[data-act=save]', D));
  if (f.id === 'ix') { const text = $('#ix-text').value.trim(); if (!text) return toast('Write what happened first.'); guard($('button', f), async () => { const o = cur(); await S.store.patch('opportunities', o.id, { updatedAt: new Date().toISOString(), history: M.historyEntry('interaction', S.me.id, null, null, `${$('#ix-type').value}, ${M.fmtDay($('#ix-date').value)}: ${text}`) }); $('#ix-text') && ($('#ix-text').value = ''); drawDrawer(); toast('Added to history.'); }); }
});
D.addEventListener('cancel', e => { e.preventDefault(); tryClose(); });
addEventListener('hashchange', () => { render(); $('#main').scrollTop = 0; });
addEventListener('beforeunload', e => { if (dirty()) e.preventDefault(); });

// ---------- start ----------
async function start(saved = {}) {
  if (saved.dev) Object.assign(S, { dev: saved.dev, opp: saved.opp, board: saved.board, week: saved.week, ingest: saved.ingest || {} });
  render(true);
  const status = $('#status'), slow = setTimeout(() => status.textContent = 'Saved data is taking longer than usual to load…', 10000);
  try {
    S.store = await openStore();
    if (S.store) S.me = await S.store.me();
  } catch (e) {
    clearTimeout(slow);
    status.textContent = 'Saved data is unavailable. Check the API connection and reload.';
    console.error('Could not connect to saved data:', e);
    return;
  }
  if (!S.store) { clearTimeout(slow); status.textContent = 'Saved data is unavailable.'; $('#main').innerHTML = put(html`<h1>Sign in to continue</h1><p>This app keeps its records in private storage, which this view cannot reach. Open it on claude.ai while signed in.</p>`); drawn = 'x'; return; }
  render(true);
  if (CONFIG.backend === 'claude') { window.claude.use('downloads').then(d => S.downloads = d); }
  AI.initAi().then(() => view() === 'brief' || view() === 'intake' ? render(true) : 0);
  const roles = () => document.body.classList.toggle('ro', !writable()); roles();
  const learn = async () => { const ids = [...new Set(COLLS.flatMap(c => S.rows[c].flatMap(r => [r.createdBy, r.updatedBy, ...Object.values(r.history || {}).map(h => h.by)])).filter(i => i && !i.endsWith('-research')))]; if (ids.length) S.names = await S.store.names(ids); };
  for (const c of COLLS) S.store.subscribe(c, async (rows, cached) => {
    if (c === 'developments' && !cached && CONFIG.agents) agentPending[view()] = true;
    if (c === 'developments' && JSON.stringify(S.rows[c]) !== JSON.stringify(rows)) { sourceList = null; if ($('#research-source')) delete $('#research-source').dataset.loaded; }
    S.rows[c] = rows; rowsSignature = JSON.stringify(S.rows); if (!cached || rows.length) S.loaded.add(c);
    if (!cached) { clearTimeout(slow); status.textContent = writable() ? 'Saved data is up to date.' : 'View only. Saved data is up to date.'; }
    await learn(); render();
    const typing = $('#ix-text')?.value; if (S.drawer?.mode === 'view' && !typing && S.drawer.kind !== 'prop' && !D.contains(document.activeElement?.closest?.('select'))) { const y = D.scrollTop; drawDrawer(); D.scrollTop = y; }
    if (saved.form && S.loaded.has('developments') && S.loaded.has('opportunities')) { const f = saved.form; saved.form = null; openForm(f.kind, { ...f.base, ...f.values }, f.id); S.drawer.base = f.base; }
  }, e => { clearTimeout(slow); status.textContent = 'The connection to saved data ended. Reopen the app to continue.'; console.error(c, e); });
}
const hot = window.claude?.hot;
hot?.snapshot?.(() => ({ dev: S.dev, opp: S.opp, board: S.board, week: S.week, ingest: S.ingest, form: S.drawer?.mode === 'edit' && $('#rec') ? { kind: S.drawer.kind, id: S.drawer.id, base: S.drawer.base, values: readForm() } : null }));
hot?.ready ? hot.ready(start) : start(hot?.data ?? {});
