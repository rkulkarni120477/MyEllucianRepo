import test from 'node:test'; import assert from 'node:assert/strict'; import { readFileSync } from 'node:fs';
import { handle, roleOf } from '../Legacy/api/core.mjs';
const memory = () => { const m = new Map(), k = (c, i) => `${c}/${i}`; return { m, list: async c => [...m].filter(([x]) => x.startsWith(c + '/')).map(([, r]) => structuredClone(r)), get: async (c, i) => structuredClone(m.get(k(c, i)) || null), put: async (c, i, r, v) => { if ((m.get(k(c, i))?.version || 0) !== v) throw { conflict: true }; m.set(k(c, i), structuredClone({ ...r, id: i, version: v + 1 })); } }; };
const U = role => ({ id: 'u-' + role, name: role, role }), dev = { institution: 'Test College', country: 'Canada', evidence: 'Potential lead' };
const opp = { title: 'Idea', institution: 'Test College', stage: 'Identified', value: null, booking: null, probability: null };
const call = (repo, method, coll, id, body, role = 'contributor') => handle({ method, coll, id, body, user: U(role) }, repo);

test('roles come from token groups', () => { assert.equal(roleOf('[viewer administrator]'), 'administrator'); assert.equal(roleOf(['viewer']), 'viewer'); assert.equal(roleOf('other'), null); });
test('no role reads nothing, viewer reads only, nobody deletes', async () => {
  const r = memory();
  assert.equal((await handle({ method: 'GET', coll: 'developments', user: { id: 'x', role: null } }, r)).status, 403);
  assert.equal((await call(r, 'PUT', 'developments', 'a', dev, 'viewer')).status, 403);
  assert.equal((await call(r, 'PUT', 'developments', 'a', dev)).status, 201);
  assert.equal((await call(r, 'GET', 'developments', undefined, null, 'viewer')).body.length, 1);
  assert.equal((await call(r, 'DELETE', 'developments', 'a', null, 'administrator')).status, 405);
});
test('validation runs on the server', async () => {
  const r = memory();
  assert.equal((await call(r, 'PUT', 'developments', 'a', { ...dev, evidence: 'Confirmed development' })).status, 400);
  await call(r, 'PUT', 'opportunities', 'o', opp);
  const b = await call(r, 'PATCH', 'opportunities', 'o', { booking: 5, currency: 'USD' }); assert.equal(b.status, 400); assert.ok(b.body.fields.booking);
});
test('history is written by the server and cannot be forged or erased', async () => {
  const r = memory(); await call(r, 'PUT', 'opportunities', 'o', opp);
  const first = Object.keys((await call(r, 'GET', 'opportunities', 'o')).body.history)[0];
  await call(r, 'PATCH', 'opportunities', 'o', { stage: 'Qualified opportunity', history: { [first]: { action: 'erased' }, x1: { action: 'interaction', note: 'Call', by: 'someone-else', at: '2001-01-01' }, x2: { action: 'updated', changes: { stage: { from: 'Won', to: 'Lost' } } } } });
  const h = (await call(r, 'GET', 'opportunities', 'o')).body.history, list = Object.values(h);
  assert.equal(h[first].action, 'created'); assert.equal(h.x1.by, 'u-contributor'); assert.notEqual(h.x1.at, '2001-01-01');
  assert.deepEqual(list.filter(e => e.changes).map(e => e.changes), [{ stage: { from: 'Identified', to: 'Qualified opportunity' } }]);
});
test('simultaneous edits to different fields both survive', async () => {
  const r = memory(); await call(r, 'PUT', 'opportunities', 'o', opp);
  await Promise.all([call(r, 'PATCH', 'opportunities', 'o', { owner: 'Asha' }), call(r, 'PATCH', 'opportunities', 'o', { notes: 'Budget cycle' })]);
  const o = (await call(r, 'GET', 'opportunities', 'o')).body; assert.equal(o.owner, 'Asha'); assert.equal(o.notes, 'Budget cycle'); assert.equal(Object.keys(o.history).length, 3);
});
test('only administrators archive', async () => { const r = memory(); await call(r, 'PUT', 'developments', 'a', dev); assert.equal((await call(r, 'PATCH', 'developments', 'a', { archived: true })).status, 403); assert.equal((await call(r, 'PATCH', 'developments', 'a', { archived: true }, 'administrator')).status, 200); });
test('the whole starting dataset passes server validation', async () => { const r = memory(), s = JSON.parse(readFileSync(new URL('../data/seed.json', import.meta.url))); for (const c of ['developments', 'opportunities']) for (const { id, ...x } of s[c]) assert.equal((await call(r, 'PUT', c, id, x)).status, 201, id); });
