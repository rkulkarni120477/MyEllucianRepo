import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, copyFile, mkdir, mkdtemp, rename, rm, rmdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

test('default database rename protects existing data', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ellucian-db-test-'));
  let child;
  t.after(async () => {
    if (child && child.exitCode == null) { const done = once(child, 'exit'); child.kill(); await done; }
    await rm(dir, { recursive: true, force: true });
  });
  for (const subdir of [join('Legacy', 'tests'), join('Legacy', 'api'), join('Legacy', 'app', 'js')]) await mkdir(join(dir, subdir), { recursive: true });
  for (const file of ['package.json', join('Legacy', 'tests', 'serve.mjs'), join('Legacy', 'api', 'core.mjs'), join('Legacy', 'app', 'js', 'model.js')]) {
    await copyFile(file, join(dir, file));
  }
  const oldPath = join(dir, '.radar.sqlite'), newPath = join(dir, '.ellucian_radar.sqlite');
  const old = new DatabaseSync(oldPath);
  old.exec("CREATE TABLE preserved (value TEXT); INSERT INTO preserved VALUES ('existing data')");
  old.close();
  const env = { ...process.env, PORT: '0' };
  delete env.RADAR_DB;
  const start = () => spawn(process.execPath, [join(dir, 'Legacy', 'tests', 'serve.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child = start();
  let error = '';
  child.stderr.on('data', chunk => { error += chunk; });
  const [code] = await once(child, 'exit');
  assert.notEqual(code, 0);
  assert.match(error, /Existing \.radar\.sqlite found/);
  await assert.rejects(access(newPath), { code: 'ENOENT' });
  await rename(oldPath, newPath);
  child = start();
  await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error('Test server exited.'); })]);
  const renamed = new DatabaseSync(newPath, { readOnly: true });
  assert.equal(renamed.prepare('SELECT value FROM preserved').get().value, 'existing data');
  renamed.close();
});

test('local SQLite import preserves records and survives restart', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'radar-test-')), db = join(dir, 'radar.sqlite');
  const old = new DatabaseSync(db);
  old.exec("CREATE TABLE agent_runs (id INTEGER PRIMARY KEY, agent TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL, model TEXT, input_tokens INTEGER, output_tokens INTEGER); INSERT INTO agent_runs (agent, started_at, status) VALUES ('weekly', '2020-01-01T00:00:00Z', 'completed')");
  old.close();
  const listener = createServer(); listener.listen(0, '127.0.0.1'); await once(listener, 'listening');
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  let child;
  const stop = async () => { if (child && child.exitCode == null) { const done = once(child, 'exit'); child.kill(); await done; } };
  t.after(async () => { await stop(); for (const suffix of ['', '-wal', '-shm']) await rm(db + suffix, { force: true }); await rmdir(dir); });
  const start = async () => {
    child = spawn(process.execPath, [join('Legacy', 'tests', 'serve.mjs')], { env: { ...process.env, PORT: String(port), RADAR_DB: db }, stdio: ['ignore', 'pipe', 'pipe'] });
    const [chunk] = await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error('Test server exited.'); })]);
    assert.match(String(chunk), /127\.0\.0\.1/);
  };
  const request = async (path, method = 'GET', body) => {
    const r = await fetch(`http://127.0.0.1:${port}/api/${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) });
    return { status: r.status, body: await r.json() };
  };
  await start();
  const original = { id: 'a', institution: 'Test University', country: 'Canada', evidence: 'Potential lead', createdAt: '2020-01-01T00:00:00Z', history: { old: { at: '2020-01-01T00:00:00Z', by: 'original', action: 'created' } } };
  assert.deepEqual((await request('import', 'POST', { developments: [original] })).body, { added: 1, skipped: 0 });
  assert.deepEqual((await request('import', 'POST', { developments: [{ ...original, institution: 'Replacement' }] })).body, { added: 0, skipped: 1 });
  assert.equal((await request('import', 'POST', { developments: [{ id: 'bad', institution: '', country: 'Canada', evidence: 'Potential lead' }] })).status, 400);
  await stop(); await start();
  const result = await request('developments/a');
  assert.equal(result.body.institution, original.institution);
  assert.equal(result.body.createdAt, original.createdAt);
  assert.deepEqual(result.body.history, original.history);
  const dashboard = await request('agents/dashboard', 'POST', {});
  assert.equal(dashboard.body.developments, 1);
  assert.equal(dashboard.body.rows.developments[0].institution, original.institution);
  const tracker = await request('agents/tracker', 'POST', { mode: 'view' });
  const intake = await request('agents/intake', 'POST', { mode: 'view' });
  assert.equal(tracker.body.developments, 1);
  assert.equal(intake.body.pending, 0);
  const governance = await request('governance');
  assert.equal(governance.body.agents.length, 5);
  assert.equal(governance.body.agents.find(a => a.name === 'dashboard').lastRun.status, 'completed');
  assert.equal(governance.body.agents.find(a => a.name === 'tracker').lastRun.mode, 'view');
  assert.equal(governance.body.agents.find(a => a.name === 'intake').lastRun.mode, 'view');
  assert.equal(governance.body.agents.find(a => a.name === 'weekly').lastRun.mode, 'request');
  assert.equal(governance.body.usage.calls, 0);
  assert.equal(governance.body.usage.unmeteredRuns, 0);
  assert.equal((await request('developments/a', 'PATCH', { evidence: 'Confirmed development' })).status, 400);
});
