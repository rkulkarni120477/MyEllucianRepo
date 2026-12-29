// Local-only server. Production continues to use the authenticated AWS API.
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { handle, clean, COLLECTIONS } from '../api/core.mjs';
import { validateDev, validateOpp } from '../app/js/model.js';

const root = fileURLToPath(new URL('../app/', import.meta.url));
const project = fileURLToPath(new URL('../../', import.meta.url));
const dbPath = resolve(process.env.RADAR_DB || join(project, '.ellucian_radar.sqlite'));
if (!process.env.RADAR_DB && !existsSync(dbPath) && existsSync(join(project, '.radar.sqlite'))) {
  throw new Error('Existing .radar.sqlite found. Stop all database users and rename it and any -wal/-shm files to .ellucian_radar.sqlite before starting; see README.');
}
const db = new DatabaseSync(dbPath);
db.exec(`PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS records (coll TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (coll, id));
  CREATE TABLE IF NOT EXISTS research_runs (url TEXT PRIMARY KEY, checked_at TEXT NOT NULL, status TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS agent_runs (id INTEGER PRIMARY KEY, agent TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL, model TEXT, input_tokens INTEGER, output_tokens INTEGER, mode TEXT NOT NULL DEFAULT 'request')`);
if (!db.prepare('PRAGMA table_info(agent_runs)').all().some(column => column.name === 'mode')) db.exec("ALTER TABLE agent_runs ADD COLUMN mode TEXT NOT NULL DEFAULT 'request'");
db.prepare("UPDATE agent_runs SET status = 'interrupted', finished_at = ? WHERE status = 'running'").run(new Date().toISOString());
const agentNames = ['dashboard', 'tracker', 'weekly', 'brief', 'intake'];
const running = Object.fromEntries(agentNames.map(name => [name, 0]));
const repo = {
  async list(coll) { return db.prepare('SELECT id, version, data FROM records WHERE coll = ?').all(coll).map(r => ({ ...JSON.parse(r.data), id: r.id, version: r.version })); },
  async get(coll, id) { const r = db.prepare('SELECT version, data FROM records WHERE coll = ? AND id = ?').get(coll, id); return r ? { ...JSON.parse(r.data), id, version: r.version } : null; },
  async put(coll, id, record, version) {
    const data = JSON.stringify(record);
    const result = version
      ? db.prepare('UPDATE records SET data = ?, version = version + 1 WHERE coll = ? AND id = ? AND version = ?').run(data, coll, id, version)
      : db.prepare('INSERT OR IGNORE INTO records (coll, id, version, data) VALUES (?, ?, 1, ?)').run(coll, id, data);
    if (!result.changes) throw { conflict: true };
  },
};
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const send = (res, status, body) => res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
const readBody = async (req, limit = 200000) => {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > limit) throw new Error('Request is too large.'); chunks.push(chunk); }
  return size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
};
function importMissing(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid backup.');
  const records = [];
  for (const coll of COLLECTIONS) {
    if (input[coll] == null) continue;
    if (!Array.isArray(input[coll])) throw new Error(`Invalid ${coll} collection.`);
    for (const record of input[coll]) {
      if (!record || typeof record !== 'object' || Array.isArray(record) || !/^[a-z0-9][a-z0-9-]{0,99}$/i.test(record.id || '')) throw new Error(`Invalid record in ${coll}.`);
      const { id, version, ...body } = clean(record);
      const errors = coll === 'developments' ? validateDev(body) : coll === 'opportunities' ? validateOpp(body) : {};
      if (Object.keys(errors).length) throw new Error(`Invalid ${coll} record ${id}: ${Object.values(errors).join(' ')}`);
      records.push({ coll, id, body });
    }
  }
  let added = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    const insert = db.prepare('INSERT OR IGNORE INTO records (coll, id, version, data) VALUES (?, ?, 1, ?)');
    for (const r of records) added += Number(insert.run(r.coll, r.id, JSON.stringify(r.body)).changes);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { added, skipped: records.length - added };
}
function runAgent(name, input, response) {
  return new Promise((ok, bad) => {
    const child = spawn(process.env.RADAR_PYTHON || 'python', ['-m', 'agents.run', dbPath, name], { cwd: join(project, 'backend'), windowsHide: true });
    let out = '', err = '', expired = false;
    const timer = setTimeout(() => { expired = true; child.kill(); }, 1200000);
    const disconnected = () => { if (!response.writableEnded) child.kill(); };
    response.on('close', disconnected);
    child.stdout.on('data', x => { out += x; });
    child.stderr.on('data', x => { err += x; });
    child.on('error', e => { clearTimeout(timer); bad(e); });
    child.on('close', code => {
      clearTimeout(timer);
      response.off('close', disconnected);
      if (code !== 0) return bad(new Error(expired ? 'Agent timed out.' : err.trim() || `Agent exited with code ${code}.`));
      try { ok(JSON.parse(out)); } catch { bad(new Error('Agent returned invalid JSON.')); }
    });
    child.stdin.end(JSON.stringify(input));
  });
}
async function governance() {
  const configuredModel = process.env.RADAR_OLLAMA_MODEL || 'qwen2.5:7b-instruct';
  let service;
  try {
    const fetchJson = async path => {
      const response = await fetch(`http://127.0.0.1:11434${path}`, { signal: AbortSignal.timeout(4000) });
      if (!response.ok) throw new Error(`Ollama returned HTTP ${response.status}.`);
      return response.json();
    };
    const tags = await fetchJson('/api/tags');
    let runtimeVersion = null;
    try { runtimeVersion = (await fetchJson('/api/version')).version || null; }
    catch (e) { console.error('Ollama version unavailable:', e.message); }
    const installed = tags.models?.find(x => x.name === configuredModel || x.model === configuredModel);
    service = { name: 'Ollama', available: true, model: configuredModel, installed: !!installed, digest: installed?.digest || null, runtimeVersion };
  } catch (e) {
    service = { name: 'Ollama', available: false, model: configuredModel, installed: false, digest: null, runtimeVersion: null, error: e.message };
  }
  const latest = db.prepare('SELECT r.agent, r.status, r.started_at, r.finished_at, r.mode FROM agent_runs r JOIN (SELECT agent, MAX(id) AS id FROM agent_runs GROUP BY agent) l ON r.id = l.id').all();
  const agents = agentNames.map(name => ({ name, running: running[name], lastRun: latest.find(r => r.agent === name) || null }));
  const usage = db.prepare("SELECT COUNT(*) AS calls, COALESCE(SUM(input_tokens), 0) AS inputTokens, COALESCE(SUM(output_tokens), 0) AS outputTokens, MIN(started_at) AS since FROM agent_runs WHERE input_tokens IS NOT NULL AND output_tokens IS NOT NULL").get();
  const unmeteredRuns = db.prepare("SELECT COUNT(*) AS n FROM agent_runs WHERE agent IN ('tracker', 'intake') AND mode != 'view' AND status != 'running' AND (input_tokens IS NULL OR output_tokens IS NULL)").get().n;
  const models = db.prepare("SELECT model, COUNT(*) AS calls, SUM(input_tokens) AS inputTokens, SUM(output_tokens) AS outputTokens FROM agent_runs WHERE model IS NOT NULL AND input_tokens IS NOT NULL AND output_tokens IS NOT NULL GROUP BY model").all();
  return { service, agents, usage: { ...usage, unmeteredRuns, models } };
}
const user = { id: 'local', name: 'Local user', role: 'administrator' };
createServer(async (req, res) => {
  try {
    const host = req.headers.host || '';
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host)) return send(res, 403, { error: 'Local access only.' });
    if (req.headers.origin && req.headers.origin !== `http://${host}`) return send(res, 403, { error: 'Cross-origin access is not allowed.' });
    const url = new URL(req.url, `http://${host}`), parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts[0] === 'api') {
      if (parts.length > 3) return send(res, 404, { error: 'Not found.' });
      if (parts[1] === 'governance' && parts.length === 2 && req.method === 'GET') return send(res, 200, await governance());
      if (parts[1] === 'import' && parts.length === 2 && req.method === 'POST') {
        const body = await readBody(req, 5000000);
        try { return send(res, 200, importMissing(body)); } catch (e) { return send(res, 400, { error: e.message }); }
      }
      if (parts[1] === 'agents') {
        if (req.method !== 'POST' || parts.length !== 3 || !['dashboard', 'tracker', 'weekly', 'brief', 'intake', 'sources'].includes(parts[2])) return send(res, 404, { error: 'Not found.' });
        const body = await readBody(req);
        const recordRun = status => { if (parts[2] === 'tracker' && typeof body.url === 'string' && body.url.length <= 2048) db.prepare('INSERT INTO research_runs (url, checked_at, status) VALUES (?, ?, ?) ON CONFLICT(url) DO UPDATE SET checked_at = excluded.checked_at, status = excluded.status').run(body.url, new Date().toISOString(), status); };
        const name = parts[2], tracked = agentNames.includes(name);
        const mode = body.mode === 'view' || !['tracker', 'intake'].includes(name) ? 'view' : name === 'tracker' ? 'research' : 'extraction';
        const id = tracked ? db.prepare("INSERT INTO agent_runs (agent, started_at, status, mode) VALUES (?, ?, 'running', ?)").run(name, new Date().toISOString(), mode).lastInsertRowid : null;
        if (tracked) running[name]++;
        const finish = (status, usage = {}) => {
          if (!tracked) return;
          const count = v => Number.isSafeInteger(v) && v >= 0 ? v : null;
          db.prepare('UPDATE agent_runs SET finished_at = ?, status = ?, model = ?, input_tokens = ?, output_tokens = ? WHERE id = ?')
            .run(new Date().toISOString(), status, typeof usage.model === 'string' ? usage.model : null, count(usage.inputTokens), count(usage.outputTokens), id);
        };
        try { const result = await runAgent(name, body, res); finish('completed', result.usage); recordRun('completed'); if (!res.destroyed) return send(res, 200, result); }
        catch (e) { finish(res.destroyed ? 'interrupted' : 'failed'); if (!res.destroyed) { recordRun('failed'); console.error(e); return send(res, 503, { error: e.message }); } }
        finally { if (tracked) running[name]--; }
        return;
      }
      const body = ['PUT', 'PATCH'].includes(req.method) ? await readBody(req) : null;
      const r = await handle({ method: req.method, coll: parts[1], id: parts[2], body, user }, repo);
      return send(res, r.status, r.body);
    }
    const path = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
    if (!path.startsWith(root.endsWith(sep) ? root : root + sep)) return send(res, 403, { error: 'Not found.' });
    let data = await readFile(path);
    if (path === join(root, 'js', 'config.js') && !process.env.CLAUDE_BACKEND) data = String(data).replace("backend: 'claude', agents: false", "backend: 'rest', agents: true");
    res.writeHead(200, { 'content-type': types[extname(path)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(data);
  } catch (e) {
    if (e.code === 'ENOENT') return send(res, 404, { error: 'Not found.' });
    if (e instanceof SyntaxError || e.message === 'Request is too large.') return send(res, 400, { error: e.message });
    console.error(e); send(res, 500, { error: 'Local server error.' });
  }
}).listen(process.env.PORT || 5173, '127.0.0.1', () => console.log(`http://127.0.0.1:${process.env.PORT || 5173}`));
