// Storage adapters. All three expose the same contract:
//   subscribe(coll, onRows, onError) -> stop()   rows are plain objects with an id
//   create(coll, id, data)   patch(coll, id, changes)   deep merge; arrays and scalars replace
//   me() -> {id, name, canWrite, isAdmin}   names(ids) -> {id: name}
import { CONFIG } from './config.js';

export const merge = (a, b) => { const o = { ...a }; for (const [k, v] of Object.entries(b)) o[k] = v && typeof v === 'object' && !Array.isArray(v) && o[k] && typeof o[k] === 'object' && !Array.isArray(o[k]) ? merge(o[k], v) : v; return o; };

class ClaudeStore {
  static async open() {
    const use = window.claude?.use; if (!use) return null;
    const [db, user] = await Promise.all([use('db'), use('user')]);
    if (!db) return null;
    const s = new ClaudeStore(); s.db = db; s.user = user; s.label = 'Shared private storage'; return s;
  }
  subscribe(coll, ok, bad) { return this.db.collection(coll).onSnapshot(s => ok(s.docs.map(d => ({ ...d.data(), id: d.id })), s.metadata.fromCache), bad); }
  create(coll, id, data) { return this.db.doc(`${coll}/${id}`).set(data); }
  patch(coll, id, ch) { return this.db.doc(`${coll}/${id}`).update(ch); }
  async me() {
    if (!this.user) return { id: '', name: '', canWrite: true, isAdmin: false };
    const [me, w] = await Promise.all([this.user.me(), this.user.can('data.write')]);
    return { id: me.id || '', name: me.name || '', canWrite: w !== false, isAdmin: me.canEdit };
  }
  async names(ids) { if (!this.user) return {}; const p = await this.user.profiles(ids); return Object.fromEntries(ids.map(i => [i, p[i]?.name || ''])); }
}

class LocalStore {
  static async open() { const s = new LocalStore(); s.label = 'This browser only'; s.subs = []; try { s.data = JSON.parse(localStorage.getItem('radar') || '{}'); } catch { s.data = {}; } return s; }
  rows(c) { return Object.entries(this.data[c] || {}).map(([id, d]) => ({ ...d, id })); }
  save(c) { try { localStorage.setItem('radar', JSON.stringify(this.data)); } catch { throw { code: 'quota_exceeded' }; } this.subs.filter(s => s.c === c).forEach(s => s.ok(this.rows(c), false)); }
  subscribe(c, ok) { const s = { c, ok }; this.subs.push(s); queueMicrotask(() => ok(this.rows(c), false)); return () => { this.subs = this.subs.filter(x => x !== s); }; }
  async create(c, id, d) { (this.data[c] ||= {})[id] = structuredClone(d); this.save(c); }
  async patch(c, id, ch) { if (!this.data[c]?.[id]) throw { code: 'invalid_argument' }; this.data[c][id] = merge(this.data[c][id], structuredClone(ch)); this.save(c); }
  async me() { return { id: 'local', name: 'Local user', canWrite: true, isAdmin: true }; }
  async names(ids) { return Object.fromEntries(ids.map(i => [i, i === 'local' ? 'Local user' : ''])); }
}

class RestStore {
  static async open() { const s = new RestStore(); s.label = CONFIG.agents ? 'Local SQLite database' : 'Academian API'; return s; }
  async call(method, path, body) {
    const token = await CONFIG.getToken();
    const r = await fetch(CONFIG.apiBase + path, { method, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
    if (!r.ok) {
      const error = await r.json();
      throw { code: r.status === 403 ? 'forbidden' : r.status === 400 ? 'invalid_argument' : 'unavailable', message: error.error || `Request failed (${r.status}).` };
    }
    return r.status === 204 ? null : r.json();
  }
  subscribe(c, ok, bad) { let on = true; const poll = async () => { try { const rows = await this.call('GET', `/${c}`); on && ok(rows, false); } catch (e) { on && bad(e); } }; poll(); const t = setInterval(poll, 15000); (this.polls ||= {})[c] = poll; return () => { on = false; clearInterval(t); }; }
  async create(c, id, d) { await this.call('PUT', `/${c}/${encodeURIComponent(id)}`, d); await this.polls?.[c]?.(); }
  async patch(c, id, ch) { await this.call('PATCH', `/${c}/${encodeURIComponent(id)}`, ch); await this.polls?.[c]?.(); }
  async importMissing(data) { const result = await this.call('POST', '/import', data); await Promise.all(Object.values(this.polls || {}).map(poll => poll())); return result; }
  me() { return this.call('GET', '/me'); }
  async names() { return {}; }
}

export const openStore = () => ({ claude: ClaudeStore, local: LocalStore, rest: RestStore })[CONFIG.backend].open();
