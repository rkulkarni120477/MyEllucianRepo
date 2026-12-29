import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as M from '../frontend/src/legacy/model.js';
import { cleanCandidate } from '../frontend/src/legacy/ai.js';
import { SAMPLE_DEVELOPMENTS } from '../frontend/src/legacy/samples.js';
const seed = JSON.parse(readFileSync(new URL('../data/seed.json', import.meta.url)));
const dev = x => ({ id: 'd', institution: 'Test U', country: 'United States', evidence: 'Potential lead', sources: [], ...x });
const opp = x => ({ id: 'o', title: 'T', institution: 'Test U', stage: 'Identified', currency: 'USD', value: null, booking: null, probability: null, ...x });

test('seed: every development has an https source and a verification date', () => { for (const d of seed.developments) { assert.ok(d.sources.length && d.sources.every(s => M.safeUrl(s.url)), d.institution); assert.equal(d.verified, '2026-12-28'); } });
test('seed: opportunities carry no invented value, probability, owner or booking', () => { for (const o of seed.opportunities) { assert.deepEqual([o.value, o.probability, o.booking, o.owner, o.stage], [null, null, null, '', 'Identified']); } });
test('fictional samples populate every development form field and validate', () => {
  assert.equal(SAMPLE_DEVELOPMENTS.length, 2);
  for (const sample of SAMPLE_DEVELOPMENTS) {
    assert.match(sample.institution, /fictional/i);
    assert.deepEqual(M.validateDev(sample), {});
    for (const field of ['institution', 'country', 'region', 'type', 'product', 'category', 'evidence', 'stage', 'announced', 'verified', 'partner', 'timeline', 'currentEnv', 'targetEnv', 'summary', 'areas', 'sources', 'milestones', 'serviceFit', 'notes']) assert.ok(sample[field]?.length, field);
  }
});
test('estimates, qualified estimates and bookings stay apart, per currency', () => {
  const p = M.pipeline([opp({ value: 100 }), opp({ value: 50, currency: 'CAD', stage: 'Qualified opportunity' }), opp({ value: 70, booking: 60, stage: 'Won' }), opp({ value: 5, stage: 'Lost' }), opp({ value: 9, archived: true })]);
  assert.deepEqual([p.estimated, p.qualified, p.booked], [{ USD: 100, CAD: 50 }, { CAD: 50 }, { USD: 60 }]);
});
test('a booking needs the Won stage', () => { assert.ok(M.validateOpp(opp({ booking: 5 })).booking); assert.deepEqual(M.validateOpp(opp({ booking: 5, stage: 'Won' })), {}); });
test('a confirmed development needs a source; bad links and dates are refused', () => { assert.ok(M.validateDev(dev({ evidence: 'Confirmed development' })).evidence); assert.ok(M.validateDev(dev({ sources: [{ url: 'javascript:alert(1)' }] })).sources); assert.ok(!M.validDay('2026-02-30')); assert.ok(M.validDay('2028-01')); });
test('filters combine, and search needs every word', () => {
  assert.equal(M.filterDevs(seed.developments, { country: 'Canada' }).length, 3);
  assert.equal(M.filterDevs(seed.developments, { country: 'Canada', product: 'Banner' }).length, 1);
  assert.deepEqual(M.filterDevs(seed.developments, { q: 'homegrown banner' }).map(d => d.institution), ['Excelsior University']);
});
test('week starts on Monday and month-only deadlines fall at month end', () => { assert.equal(M.weekStart('2027-01-03'), '2026-12-28'); assert.equal(M.dueDay('2028-02'), '2028-02-29'); });
test('review week shortcuts cover the previous three weeks, current week and next week', () => {
  assert.deepEqual(M.reviewWeeks('2027-01-03'), ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28', '2027-01-04']);
});
test('weekly review separates new, changed and overdue', () => {
  const w = M.weekly([dev({ createdAt: '2026-12-28T12:00:00Z', history: M.historyEntry('updated', 'x', { stage: 'Live' }, {}, '', new Date('2026-12-29T12:00:00Z')) })], [opp({ followUp: '2026-12-01' })], '2026-12-28', '2026-12-30');
  assert.deepEqual([w.created.length, w.changed.length, w.overdue.length, w.priorities[0].rank], [1, 1, 1, 0]);
});
test('past milestones are not listed as upcoming', () => assert.deepEqual(M.deadlines(seed.developments, '2026-12-28', 550).map(m => m.date), ['2027-07-01', '2027-12', '2028-01']));
test('dedupe: same page is a duplicate, new facts are a change, new names are new', () => {
  const d = seed.developments.find(x => x.institution === 'Pima Community College');
  assert.equal(M.toProposal({ ...d }, seed.developments).kind, 'duplicate');
  const p = M.toProposal({ ...d, stage: 'Live', sources: [{ url: 'https://pima.edu/x', title: 'x' }] }, seed.developments);
  assert.equal(p.kind, 'change'); assert.deepEqual(Object.keys(p.fields).sort(), ['sources', 'stage']); assert.equal(p.fields.sources.length, 2);
  assert.equal(M.toProposal(dev({ institution: 'Brand New College' }), seed.developments).kind, 'new');
});
test('automated changes cannot carry owner, value or notes, and hand-edited fields are not pre-ticked', () => {
  const p = M.toProposal(dev({ institution: 'Pima Community College', stage: 'Live', notes: 'x', owner: 'x', value: 5 }), seed.developments);
  for (const k of ['notes', 'owner', 'value']) assert.ok(!(k in p.fields));
  assert.ok(!M.defaultPicks(p, { manual: { stage: true } }).includes('stage'));
});
test('AI: a quote that is not in the text forces Unverified; bad values are dropped', () => {
  const c = cleanCandidate({ institution: 'X', evidence: 'Confirmed development', quote: 'This sentence was never in the page.', stage: 'Nonsense' }, 'some other text', 'https://a.edu', '', '2026-12-28');
  assert.equal(c.evidence, 'Unverified information'); assert.equal(c.stage, '');
});
test('AI: omitted fields do not propose generic replacements for known tracker data', () => {
  const c = cleanCandidate({ institution: 'Pima Community College', summary: 'A new development.' }, 'source text', 'https://example.edu/source', '', '2026-12-28');
  const p = M.toProposal(c, seed.developments);
  for (const key of ['product', 'stage', 'category']) assert.ok(!(key in p.fields), key);
});
test('CSV is quoted and spreadsheet formulas are neutralised', () => { const c = M.toCsv([{ a: '=1+1', b: 'x,"y"' }], { a: 'A', b: 'B' }); assert.ok(c.includes("'=1+1") && c.includes('"x,""y"""')); });
test('brief keeps confirmed developments apart from opportunities and links sources', () => {
  const md = M.briefMarkdown(M.buildBrief(seed.developments, seed.opportunities, '2026-12-28'));
  for (const h of ['Confirmed developments', 'Potential leads', 'Implementation opportunities', 'Staffing opportunities', 'Recommended next actions']) assert.ok(md.includes('## ' + h));
  assert.ok((md.match(/\]\(https:\/\//g) || []).length > 20);
});
