// Legacy AWS configuration for Legacy/app/js/config.js. Fill the two values from the stack outputs. Neither is a secret.
// Sign-in uses the Cognito hosted page with the authorization code flow and PKCE. Tokens stay in session storage.
const domain = 'https://REPLACE_WITH_UserPoolDomain', client = 'REPLACE_WITH_ClientId';
const home = location.origin + '/', K = 'radar-token';
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));
const ask = async params => { const r = await fetch(domain + '/oauth2/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: client, ...params }) }); return r.ok ? r.json() : null; };
const keep = (t, refresh) => { const v = { id: t.id_token, refresh: t.refresh_token || refresh, until: Date.now() + (t.expires_in - 60) * 1000 }; sessionStorage.setItem(K, JSON.stringify(v)); return v.id; };
let running = null;
async function signIn() {
  const q = new URLSearchParams(location.search), code = q.get('code');
  if (code) {
    const expected = sessionStorage.getItem('radar-state'), verifier = sessionStorage.getItem('radar-verifier');
    sessionStorage.removeItem('radar-state'); sessionStorage.removeItem('radar-verifier');
    history.replaceState(null, '', location.pathname + location.hash);
    if (expected && expected === q.get('state')) { const t = await ask({ grant_type: 'authorization_code', code, redirect_uri: home, code_verifier: verifier }); if (t) return keep(t); }
  }
  const saved = JSON.parse(sessionStorage.getItem(K) || 'null');
  if (saved?.until > Date.now()) return saved.id;
  if (saved?.refresh) { const t = await ask({ grant_type: 'refresh_token', refresh_token: saved.refresh }); if (t) return keep(t, saved.refresh); }
  const state = random(), verifier = random();
  sessionStorage.setItem('radar-state', state); sessionStorage.setItem('radar-verifier', verifier);
  const challenge = b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  location.assign(domain + '/oauth2/authorize?' + new URLSearchParams({ response_type: 'code', client_id: client, redirect_uri: home, scope: 'openid profile email', state, code_challenge: challenge, code_challenge_method: 'S256' }));
  return new Promise(() => {}); // the page is leaving
}
export const CONFIG = { backend: 'rest', apiBase: '/api', getToken: () => (running ||= signIn().finally(() => { running = null; })) };
