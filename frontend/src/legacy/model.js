// Domain model and pure functions. No browser or backend dependencies, so the
// same file runs in the page, in Node tests and in the AWS API.

export const EVIDENCE = ['Confirmed development', 'Potential lead', 'Unverified information'];
export const OPP_STAGES = ['Identified', 'Qualification in progress', 'Qualified opportunity', 'Relationship development', 'Proposal or RFP stage', 'Won', 'Lost', 'On hold'];
export const QUALIFIED_STAGES = ['Qualified opportunity', 'Relationship development', 'Proposal or RFP stage'];
export const CLOSED_STAGES = ['Won', 'Lost'];
export const PRODUCTS = ['Banner', 'Colleague', 'Banner and Colleague', 'Ellucian Student (base not stated)', 'Anthology SIS/ERP', 'Other or not stated'];
export const AREAS = ['Student', 'HCM', 'Finance', 'Financial aid', 'Analytics', 'Platform and portal', 'Integration'];
export const CATEGORIES = ['SaaS migration', 'New platform selection', 'Go-live', 'On-premises modernization', 'RFP or RFI', 'Readiness assessment', 'Board decision', 'Job posting or staffing', 'Partnership or consortium', 'Market development'];
export const STAGES = ['Exploring or assessing', 'RFP or procurement', 'Selected, planning', 'Implementation in progress', 'Live', 'Status not stated'];
export const TYPES = ['4-year public', '4-year private', '2-year public', '2-year private', 'System or consortium', 'Vendor or partner', 'Other'];
export const SERVICES = ['SaaS readiness assessment', 'Implementation support', 'Data migration', 'Integration services', 'Testing', 'Change management and training', 'Reporting and analytics', 'Post-implementation support', 'Managed services', 'Specialized staffing'];
export const CURRENCIES = ['USD', 'CAD'];
export const COUNTRIES = ['United States', 'Canada', 'Not country-specific'];

// Fields the refresh workflow may propose. Everything else on a development, and
// every field on an opportunity, is only ever written by a person.
export const AUTO_FIELDS = ['product', 'areas', 'category', 'evidence', 'currentEnv', 'targetEnv', 'stage', 'announced', 'timeline', 'partner', 'summary', 'sources', 'milestones', 'verified'];

export const DEV_LABELS = { institution: 'Institution', country: 'Country', region: 'State or province', type: 'Institution type', product: 'Ellucian product', areas: 'Functional area', category: 'Development category', evidence: 'Evidence classification', currentEnv: 'Current technology environment', targetEnv: 'Target SaaS environment', stage: 'Migration and implementation stage', announced: 'Announcement date', timeline: 'Implementation and go-live timeline', partner: 'Implementation partner', sources: 'Sources', milestones: 'Milestones and deadlines', verified: 'Last verified', summary: 'Evidence summary', serviceFit: 'Possible Academian services', notes: 'Internal notes', archived: 'Archived' };
export const OPP_LABELS = { title: 'Opportunity', devId: 'Linked development', institution: 'Institution', country: 'Country', product: 'Ellucian product', services: 'Academian service offerings', requirements: 'Implementation requirements', staffing: 'Staffing requirements', owner: 'Opportunity owner', relOwner: 'Relationship owner', stakeholders: 'Key stakeholders', stage: 'Lifecycle stage', value: 'Estimated value', currency: 'Currency', probability: 'Probability of conversion (%)', booking: 'Confirmed booking value', nextAction: 'Next action', followUp: 'Follow-up date', notes: 'Qualification notes', leadership: 'Needs leadership attention', archived: 'Archived' };

// ---------- dates (all local, never via UTC) ----------
const p2 = n => String(n).padStart(2, '0');
export const iso = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
export const today = () => iso(new Date());
export const parseDay = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
export const addDays = (s, n) => { const d = parseDay(s); d.setDate(d.getDate() + n); return iso(d); };
export const weekStart = s => { const d = parseDay(s); return addDays(s, -((d.getDay() + 6) % 7)); };
export const reviewWeeks = day => [-3, -2, -1, 0, 1].map(n => addDays(weekStart(day), n * 7));
export const validDay = s => /^\d{4}-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?$/.test(s) && (s.length === 7 || iso(parseDay(s)) === s);
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const fmtDay = s => { if (!s) return ''; const [y, m, d] = String(s).slice(0, 10).split('-'); return d ? `${+d} ${MON[m - 1]} ${y}` : `${MON[m - 1]} ${y}`; };
export const localDay = stamp => stamp ? iso(new Date(stamp)) : '';
// A month-only date ("2028-01") is due at the end of that month.
export const dueDay = s => s.length === 7 ? iso(new Date(+s.slice(0, 4), +s.slice(5, 7), 0)) : s;

export const safeUrl = u => /^https:\/\/[^\s"'<>]+$/i.test(u || '') ? u : '';
export const slug = s => (s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'record';
export const rid = () => Math.random().toString(36).slice(2, 8);
export const live = list => list.filter(x => !x.archived);
export const isOpen = o => !CLOSED_STAGES.includes(o.stage) && !o.archived;

// ---------- validation ----------
export function validateDev(d) {
  const e = {};
  if (!d.institution?.trim()) e.institution = 'Enter the institution name.';
  if (!COUNTRIES.includes(d.country)) e.country = 'Choose a country.';
  if (!EVIDENCE.includes(d.evidence)) e.evidence = 'Choose an evidence classification.';
  if (d.announced && !validDay(d.announced)) e.announced = 'Use YYYY-MM-DD or YYYY-MM.';
  if (d.verified && !validDay(d.verified)) e.verified = 'Use YYYY-MM-DD.';
  for (const s of d.sources || []) if (!safeUrl(s.url)) e.sources = 'Each source needs a link that starts with https://.';
  for (const s of d.sources || []) if (s.published && !validDay(s.published)) e.sources = 'Source dates use YYYY-MM-DD or YYYY-MM.';
  for (const m of d.milestones || []) if (!validDay(m.date || '') || !m.label) e.milestones = 'Each milestone needs a label and a date (YYYY-MM-DD or YYYY-MM).';
  if (d.evidence === 'Confirmed development' && !(d.sources || []).length) e.evidence = 'A confirmed development needs at least one source link.';
  return e;
}
export function validateOpp(o) {
  const e = {};
  if (!o.title?.trim()) e.title = 'Enter a name for the opportunity.';
  if (!o.institution?.trim()) e.institution = 'Enter the institution.';
  if (!OPP_STAGES.includes(o.stage)) e.stage = 'Choose a lifecycle stage.';
  for (const k of ['value', 'booking']) if (o[k] != null && !(typeof o[k] === 'number' && o[k] >= 0)) e[k] = 'Enter a number of zero or more, or leave it blank.';
  if ((o.value != null || o.booking != null) && !CURRENCIES.includes(o.currency)) e.currency = 'Choose a currency for the value.';
  if (o.probability != null && !(o.probability >= 0 && o.probability <= 100)) e.probability = 'Enter 0 to 100, or leave it blank.';
  if (o.booking != null && o.stage !== 'Won') e.booking = 'A booking can only be recorded once the stage is Won.';
  if (o.followUp && !(validDay(o.followUp) && o.followUp.length === 10)) e.followUp = 'Use a full date.';
  return e;
}

// ---------- change history ----------
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null) || ((a == null || a === '' || a === false || a?.length === 0) && (b == null || b === '' || b === false || b?.length === 0));
export function diff(before, after, keys) {
  const out = {};
  for (const k of keys) if (!same(before?.[k], after[k])) out[k] = after[k] ?? null;
  return out;
}
export const brief = v => v == null || v === '' ? 'blank' : Array.isArray(v) ? (v.length ? v.map(x => typeof x === 'object' ? (x.title || x.label || x.url || '') : x).join('; ') : 'blank') : v === true ? 'yes' : v === false ? 'no' : String(v);
// History is a map keyed by time, so two people saving at once never erase each other's entry.
export function historyEntry(action, by, changes = null, before = null, note = '', at = new Date()) {
  const e = { at: at.toISOString(), by: by || '', action };
  if (note) e.note = note;
  if (changes) e.changes = Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, { from: brief(before?.[k]).slice(0, 240), to: brief(v).slice(0, 240) }]));
  return { [`${at.getTime()}-${rid()}`]: e };
}
export const historyList = rec => Object.entries(rec.history || {}).map(([key, e]) => ({ key, ...e })).sort((a, b) => b.at.localeCompare(a.at));

// ---------- filtering ----------
export function filterDevs(devs, f = {}) {
  const q = (f.q || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const out = devs.filter(d => (f.archived ? d.archived : !d.archived)
    && ['country', 'product', 'evidence', 'stage', 'category', 'type'].every(k => !f[k] || d[k] === f[k])
    && (!f.area || (d.areas || []).includes(f.area))
    && (!q.length || (t => q.every(w => t.includes(w)))([d.institution, d.region, d.country, d.type, d.product, d.category, d.stage, d.summary, d.currentEnv, d.targetEnv, d.timeline, d.partner, (d.areas || []).join(' ')].join(' ').toLowerCase())));
  const by = { newest: (a, b) => (b.announced || '').localeCompare(a.announced || ''), institution: (a, b) => a.institution.localeCompare(b.institution), verified: (a, b) => (a.verified || '').localeCompare(b.verified || ''), updated: (a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '') };
  return out.sort(by[f.sort] || by.newest);
}
export function filterOpps(opps, f = {}) {
  const q = (f.q || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  return opps.filter(o => (f.archived ? o.archived : !o.archived)
    && ['country', 'product', 'stage', 'owner'].every(k => !f[k] || o[k] === f[k])
    && (!f.service || (o.services || []).includes(f.service))
    && (!q.length || (t => q.every(w => t.includes(w)))([o.title, o.institution, o.owner, o.relOwner, o.nextAction, o.notes, o.requirements, o.staffing, (o.services || []).join(' ')].join(' ').toLowerCase())))
    .sort((a, b) => (a.followUp || '9').localeCompare(b.followUp || '9') || a.institution.localeCompare(b.institution));
}

// ---------- metrics ----------
export const countBy = (list, get, order) => {
  const m = new Map((order || []).map(k => [k, 0]));
  for (const x of list) { const k = get(x) || 'Not stated'; m.set(k, (m.get(k) || 0) + 1); }
  return [...m].filter(([, n]) => n).map(([key, n]) => ({ key, n }));
};
const sumBy = (list, field) => {
  const t = {};
  for (const o of list) if (typeof o[field] === 'number') { t[o.currency] = (t[o.currency] || 0) + o[field]; }
  return t;
};
// Estimates, qualified estimates and bookings are three separate totals, per currency. Never converted or added together.
export function pipeline(opps) {
  const open = live(opps).filter(isOpen);
  const q = open.filter(o => QUALIFIED_STAGES.includes(o.stage));
  const won = live(opps).filter(o => o.stage === 'Won');
  return { open: open.length, estimated: sumBy(open, 'value'), qualified: sumBy(q, 'value'), booked: sumBy(won, 'booking'), qualifiedCount: q.length, wonCount: won.length, noValue: open.filter(o => o.value == null).length };
}
export function deadlines(devs, from, days) {
  const to = addDays(from, days);
  return live(devs).flatMap(d => (d.milestones || []).map(m => ({ ...m, dev: d })))
    .filter(m => validDay(m.date || '') && dueDay(m.date) >= from && m.date <= to).sort((a, b) => dueDay(a.date).localeCompare(dueDay(b.date)));
}
export const followUps = (opps, day) => {
  const l = opps.filter(isOpen).filter(o => o.followUp).sort((a, b) => a.followUp.localeCompare(b.followUp));
  return { overdue: l.filter(o => o.followUp < day), upcoming: l.filter(o => o.followUp >= day) };
};
export function attention(opps, day) {
  return opps.filter(isOpen).map(o => {
    const why = [];
    if (o.leadership) why.push('Flagged for leadership');
    if (o.followUp && o.followUp < addDays(day, -14)) why.push('Follow-up more than two weeks overdue');
    if (o.stage === 'Proposal or RFP stage') why.push('In proposal or RFP stage');
    if (QUALIFIED_STAGES.includes(o.stage) && !o.owner) why.push('Qualified but has no owner');
    return { o, why };
  }).filter(x => x.why.length);
}

// ---------- recommended priorities: transparent rules, each with its reason ----------
export function priorities(devs, opps, day) {
  const out = [];
  const { overdue } = followUps(opps, day);
  for (const o of overdue) out.push({ rank: 0, kind: 'opp', id: o.id, title: `${o.institution}: complete the overdue follow-up`, why: `Due ${fmtDay(o.followUp)}. ${o.nextAction || 'No next action is recorded.'}` });
  for (const m of deadlines(devs, day, 45).filter(m => m.kind === 'RFP deadline')) out.push({ rank: 1, kind: 'dev', id: m.dev.id, title: `${m.dev.institution}: decide whether to respond`, why: `${m.label}, due ${fmtDay(m.date)}.` });
  for (const o of opps.filter(isOpen)) {
    if (o.stage === 'Identified') {
      const missing = [!o.owner && 'an owner', !o.followUp && 'a follow-up date'].filter(Boolean);
      const d = devs.find(x => x.id === o.devId);
      out.push({ rank: d?.stage === 'Implementation in progress' ? 2 : 3, kind: 'opp', id: o.id, title: `${o.institution}: qualify or close`, why: `${o.nextAction || 'No next action is recorded.'}${missing.length ? ` Needs ${missing.join(' and ')}.` : ''}` });
    }
  }
  const linked = new Set(opps.filter(o => !o.archived).map(o => o.devId));
  for (const d of live(devs)) {
    if (!linked.has(d.id) && ['Selected, planning', 'Implementation in progress', 'RFP or procurement'].includes(d.stage) && d.announced >= addDays(day, -270))
      out.push({ rank: 4, kind: 'dev', id: d.id, title: `${d.institution}: assess for an opportunity`, why: `${d.stage}, announced ${fmtDay(d.announced)}, with no linked opportunity.` });
    if (d.verified && d.verified < addDays(day, -90)) out.push({ rank: 5, kind: 'dev', id: d.id, title: `${d.institution}: re-verify the sources`, why: `Last verified ${fmtDay(d.verified)}.` });
  }
  return out.sort((a, b) => a.rank - b.rank);
}

// ---------- weekly review ----------
export function weekly(devs, opps, start, day = today()) {
  const end = addDays(start, 6), inWeek = s => { const d = localDay(s); return d >= start && d <= end; };
  const L = live(devs);
  const created = L.filter(d => inWeek(d.createdAt));
  const changed = L.map(d => ({ d, entries: historyList(d).filter(h => h.action !== 'created' && inWeek(h.at)) })).filter(x => x.entries.length);
  return {
    start, end, created, changed,
    rfps: created.filter(d => d.category === 'RFP or RFI'),
    upcoming: deadlines(devs, day > start ? day : start, 60),
    signals: created.filter(d => ['Job posting or staffing', 'Readiness assessment'].includes(d.category) || ['Selected, planning', 'Implementation in progress'].includes(d.stage)),
    qualify: opps.filter(o => isOpen(o) && ['Identified', 'Qualification in progress'].includes(o.stage)),
    overdue: followUps(opps, day).overdue,
    priorities: priorities(devs, opps, day),
  };
}

// ---------- intelligence brief ----------
export function buildBrief(devs, opps, day = today(), windowDays = 180) {
  const since = addDays(day, -windowDays), L = live(devs).sort((a, b) => (b.announced || '').localeCompare(a.announced || ''));
  const conf = L.filter(d => d.evidence === 'Confirmed development'), open = opps.filter(isOpen);
  const devOf = o => devs.find(d => d.id === o.devId);
  const line = d => ({ id: d.id, kind: 'dev', head: d.institution, text: d.summary, meta: [d.product, d.stage, d.announced && `Announced ${fmtDay(d.announced)}`].filter(Boolean).join(' · '), sources: d.sources || [] });
  const oline = (o, text) => ({ id: o.id, kind: 'opp', head: o.institution, text, meta: `${o.stage} · ${o.owner ? 'Owner: ' + o.owner : 'No owner yet'}`, sources: devOf(o)?.sources || [] });
  const p = pipeline(opps), ca = L.filter(d => d.country === 'Canada').length, us = L.filter(d => d.country === 'United States').length, ww = L.length - ca - us;
  return {
    date: day, since,
    headline: [
      `${L.length} records are tracked: ${us} in the United States, ${ca} in Canada${ww ? ` and ${ww} not specific to one country` : ''}. ${conf.length} are confirmed by a source, ${L.filter(d => d.evidence === 'Potential lead').length} are potential leads and ${L.filter(d => d.evidence === 'Unverified information').length} are unverified.`,
      `${conf.filter(d => ['Selected, planning', 'Implementation in progress'].includes(d.stage)).length} confirmed institutions have selected or are implementing an Ellucian platform and are not reported live.`,
      `${p.open} opportunities are open and ${p.qualifiedCount} of them are qualified. ${p.noValue ? `${p.noValue} have no estimated value yet.` : ''}`.trim(),
    ],
    sections: [
      { title: 'Confirmed developments', note: `Announced since ${fmtDay(since)}. These describe the market, not Academian opportunities.`, items: conf.filter(d => (d.announced || '') >= since).map(line) },
      { title: 'Potential leads', note: 'Evidence suggests activity but does not confirm it.', items: L.filter(d => d.evidence === 'Potential lead').map(line) },
      { title: 'Implementation opportunities', note: 'Academian’s own assessment of where services could fit. No institution has confirmed a need unless the notes say so.', items: open.filter(o => (o.services || []).some(s => s !== 'Specialized staffing')).map(o => oline(o, o.requirements || (o.services || []).join(', '))) },
      { title: 'Staffing opportunities', note: 'Also an internal assessment, or a public job posting.', items: [...open.filter(o => o.staffing).map(o => oline(o, o.staffing)), ...L.filter(d => d.category === 'Job posting or staffing').map(line)] },
      { title: 'Recommended next actions', note: 'Ranked by overdue follow-ups, then deadlines, then implementations already under way.', items: priorities(devs, opps, day).slice(0, 10).map(x => ({ id: x.id, kind: x.kind, head: x.title, text: x.why, meta: '', sources: [] })) },
    ],
  };
}
export function briefMarkdown(b, narrative) {
  const o = [`# Ellucian market intelligence brief`, `${fmtDay(b.date)}`, ''];
  if (narrative) o.push(narrative, '');
  o.push(...b.headline.map(x => `- ${x}`), '');
  for (const s of b.sections) {
    o.push(`## ${s.title}`, `_${s.note}_`, '');
    if (!s.items.length) o.push('Nothing recorded.');
    for (const i of s.items) o.push(`- **${i.head}.** ${i.text || ''}${i.meta ? ` (${i.meta})` : ''}${i.sources.length ? ' Sources: ' + i.sources.map(x => `[${(x.title || x.url).replace(/[\[\]]/g, '')}](${x.url})${x.published ? `, ${fmtDay(x.published)}` : ''}`).join('; ') : ''}`);
    o.push('');
  }
  return o.join('\n');
}

// ---------- deduplication ----------
export const normName = s => (s || '').toLowerCase().normalize('NFKD').replace(/\(.*?\)/g, ' ').replace(/&/g, ' and ').replace(/[^a-z0-9 ]/g, ' ').replace(/\b(the|of|at|and|system|inc)\b/g, ' ').replace(/\s+/g, ' ').trim();
const normUrl = u => (u || '').toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/$/, '');
export function matchDev(c, devs) {
  const urls = new Set((c.sources || []).map(s => normUrl(s.url)).filter(Boolean));
  const L = live(devs), sameInst = L.filter(d => normName(d.institution) === normName(c.institution));
  const sameUrl = sameInst.find(d => (d.sources || []).some(s => urls.has(normUrl(s.url))));
  if (sameUrl) return { type: 'same-source', dev: sameUrl };
  const samePlat = sameInst.find(d => d.category !== 'Job posting or staffing' || c.category === d.category);
  return samePlat ? { type: 'same-institution', dev: samePlat } : { type: 'new', dev: null };
}
// Turns a candidate finding into a proposal for a person to review. Nothing is written to the tracker here.
export function toProposal(c, devs, origin) {
  const m = matchDev(c, devs), base = { origin, status: 'pending', institution: c.institution, rationale: c.rationale || '', quote: c.quote || '', quoteFound: !!c.quoteFound, serviceFit: c.serviceFit || [], nextStep: c.nextStep || '' };
  const fields = {};
  for (const k of ['institution', 'country', 'region', 'type', ...AUTO_FIELDS]) if (c[k] != null && c[k] !== '' && !(Array.isArray(c[k]) && !c[k].length)) fields[k] = c[k];
  if (!m.dev) return { ...base, kind: 'new', targetId: '', fields };
  const ch = {};
  for (const k of AUTO_FIELDS) if (k in fields) {
    if (k === 'sources') { const have = new Set((m.dev.sources || []).map(s => normUrl(s.url))); const add = fields.sources.filter(s => !have.has(normUrl(s.url))); if (add.length) ch.sources = [...(m.dev.sources || []), ...add]; }
    else if (k === 'milestones') { const have = new Set((m.dev.milestones || []).map(x => x.date + x.label)); const add = fields.milestones.filter(x => !have.has(x.date + x.label)); if (add.length) ch.milestones = [...(m.dev.milestones || []), ...add]; }
    else if (!same(m.dev[k], fields[k])) ch[k] = fields[k];
  }
  return { ...base, kind: Object.keys(ch).some(k => k !== 'verified') ? 'change' : 'duplicate', targetId: m.dev.id, fields: ch };
}
// Fields a person has edited are never pre-selected when a change is reviewed.
export const defaultPicks = (p, dev) => Object.keys(p.fields).filter(k => !dev?.manual?.[k]);

// ---------- export ----------
const cell = v => { let s = Array.isArray(v) ? v.map(x => typeof x === 'object' ? [x.title || x.label, x.url || x.date, x.published].filter(Boolean).join(' ') : x).join('; ') : v == null ? '' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v); if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export const toCsv = (rows, labels) => '\ufeff' + [Object.values(labels), ...rows.map(r => Object.keys(labels).map(k => r[k]))].map(r => r.map(cell).join(',')).join('\r\n');
