import test from 'node:test';
import assert from 'node:assert/strict';
import { CONFIG } from '../src/legacy/config.js';
import { openStore } from '../src/legacy/store.js';
import { runAgent } from '../src/legacy/agents.js';
import vite from '../vite.config.js';

test('local frontend uses the REST store and same-origin agent endpoint', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, ...options });
    const body = url === '/api/me'
      ? { id: 'local', canWrite: true }
      : { findings: [{ institution: 'Example' }] };
    return new Response(JSON.stringify(body), { status: 200 });
  });

  assert.equal(CONFIG.agents, true);
  const store = await openStore();
  assert.equal((await store.me()).id, 'local');
  const result = await runAgent('intake', { text: 'Example text' });
  assert.equal(result.findings[0].institution, 'Example');
  assert.equal(calls[0].url, '/api/me');
  assert.equal(calls[1].url, '/api/agents/intake');
  assert.equal(calls[1].method, 'POST');
  assert.deepEqual(JSON.parse(calls[1].body), { text: 'Example text' });
});

test('agent errors are surfaced and local API proxy preserves the origin host', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(
    JSON.stringify({ error: 'Agent unavailable' }),
    { status: 503 },
  ));
  await assert.rejects(runAgent('tracker'), /Agent unavailable/);
  for (const proxy of [vite.server.proxy['/api'], vite.preview.proxy['/api']]) {
    assert.equal(proxy.target, 'http://127.0.0.1:8500');
    assert.equal(proxy.changeOrigin, false);
  }
  assert.equal(vite.server.port, 3500);
});

test('proxy can target a different local backend port', async () => {
  const previous = process.env.RADAR_API_PORT;
  try {
    process.env.RADAR_API_PORT = '18087';
    const { default: config } = await import('../vite.config.js?alternate-port');
    assert.equal(config.server.proxy['/api'].target, 'http://127.0.0.1:18087');
  } finally {
    if (previous === undefined) delete process.env.RADAR_API_PORT;
    else process.env.RADAR_API_PORT = previous;
  }
});
