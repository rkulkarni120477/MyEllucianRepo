// API rules, independent of AWS. A repository object does the storage, so this file is tested in memory.
//   repo: list(coll) -> [{id, version, ...}]   get(coll, id) -> record | null
//         put(coll, id, record, expectedVersion)  expectedVersion 0 means "must not exist"; throws {conflict: true}
import { validateDev, validateOpp, historyEntry, diff, DEV_LABELS, OPP_LABELS } from '../app/js/model.js';

export const COLLECTIONS = ['developments', 'opportunities', 'proposals', 'reviews', 'briefs'];
const RANK = { viewer: 1, contributor: 2, administrator: 3 };
const ID = /^[a-z0-9][a-z0-9-]{0,99}$/i;
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);
export const clean = v => Array.isArray(v) ? v.map(clean) : isObj(v) ? Object.fromEntries(Object.entries(v).filter(([k]) => !UNSAFE.has(k)).map(([k, x]) => [k, clean(x)])) : v;
export const merge = (a, b) => { const o = { ...a }; for (const [k, v] of Object.entries(b)) o[k] = isObj(v) && isObj(o[k]) ? merge(o[k], v) : v; return o; };
const reply = (status, body) => ({ status, body });
const error = (status, message, fields) => reply(status, { error: message, ...(fields && { fields }) });

// The highest role in the token's groups. No recognised group means no access.
export function roleOf(groups) {
  const list = Array.isArray(groups) ? groups : String(groups || '').replace(/^\[|\]$/g, '').split(/[\s,]+/);
  return Object.keys(RANK).filter(r => list.map(g => g.toLowerCase()).includes(r)).sort((a, b) => RANK[b] - RANK[a])[0] || null;
}

const check = (coll, r) => coll === 'developments' ? validateDev(r) : coll === 'opportunities' ? validateOpp(r) : {};
const labels = { developments: DEV_LABELS, opportunities: OPP_LABELS };
// History belongs to the server. Clients may add an interaction or a note, never rewrite an entry, its author or its time.
// A client entry that describes field changes only lends its wording: the changes themselves are worked out here.
function splitHistory(sent, existing, user, at) {
  const added = {}, wording = {};
  for (const [key, e] of Object.entries(isObj(sent) ? sent : {})) {
    if (!isObj(e) || key in existing) continue;
    if (e.changes) { wording.action = String(e.action || '').slice(0, 60); wording.note = String(e.note || '').slice(0, 500); }
    else added[key] = { ...e, at: at.toISOString(), by: user.id };
  }
  return { added, wording };
}

export async function handle({ method, coll, id, body, user, now = new Date() }, repo) {
  const rank = RANK[user?.role] || 0;
  if (!rank) return error(403, 'Your account has no role in this application.');
  if (coll === 'me' && method === 'GET') return reply(200, { id: user.id, name: user.name || '', canWrite: rank >= 2, isAdmin: rank >= 3 });
  if (!COLLECTIONS.includes(coll)) return error(404, 'Not found.');
  if (method === 'GET') {
    if (!id) return reply(200, (await repo.list(coll)).map(({ version, ...r }) => r));
    const r = await repo.get(coll, id); if (!r) return error(404, 'Not found.');
    const { version, ...rest } = r; return reply(200, rest);
  }
  if (!['PUT', 'PATCH'].includes(method)) return error(405, 'Records are archived, not deleted.');
  if (rank < 2) return error(403, 'Your role can view records but not change them.');
  if (!id || !ID.test(id)) return error(400, 'The record id is not valid.');
  if (!isObj(body)) return error(400, 'Send one JSON object.');
  const input = clean(body); delete input.id; delete input.version;

  for (let attempt = 0; attempt < 4; attempt++) {
    const old = await repo.get(coll, id);
    if (method === 'PUT' && old && !['reviews', 'briefs'].includes(coll)) return error(409, 'A record with this id already exists.');
    if (method === 'PATCH' && !old) return error(404, 'Not found.');
    const { history: sent, createdAt, createdBy, updatedAt, updatedBy, ...changes } = input;
    const { version = 0, history = {}, id: _id, ...before } = old || {};
    if ('archived' in changes && !!changes.archived !== !!before.archived && rank < 3) return error(403, 'Only an administrator can archive or restore a record.');
    const next = method === 'PATCH' ? merge(before, changes) : { ...changes };
    const bad = check(coll, next); if (Object.keys(bad).length) return error(400, 'Some fields need attention.', bad);
    const stamp = now.toISOString();
    Object.assign(next, old ? { createdAt: before.createdAt, createdBy: before.createdBy } : { createdAt: stamp, createdBy: user.id }, { updatedAt: stamp, updatedBy: user.id });
    const { added, wording } = splitHistory(sent, history, user, now), log = { ...history, ...added };
    if (labels[coll]) {
      const d = old ? diff(before, next, [...Object.keys(labels[coll]), 'archived']) : null;
      if (!old && !Object.values(added).some(e => e.action === 'created')) Object.assign(log, historyEntry('created', user.id, null, null, '', now));
      if (d && Object.keys(d).length) Object.assign(log, historyEntry(wording.action || 'updated', user.id, d, before, wording.note || '', now));
    }
    if (Object.keys(log).length) next.history = log;
    try { await repo.put(coll, id, next, version); return reply(old ? 200 : 201, { id, ...next }); }
    catch (e) { if (!e?.conflict) throw e; if (method === 'PUT') return error(409, 'Someone else saved this record. Reload and try again.'); }
  }
  return error(409, 'Someone else is saving this record. Try again.');
}
