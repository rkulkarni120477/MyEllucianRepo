import { CONFIG } from './config.js';

export async function runAgent(name, body = {}, signal) {
  const response = await fetch(`${CONFIG.apiBase}/agents/${name}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Agent request failed (${response.status}).`);
  return result;
}
