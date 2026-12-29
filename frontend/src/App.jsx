import React, { useEffect, useState } from 'react';

function Application() {
  useEffect(() => {
    import('./legacy/ui.js').catch((error) => {
      console.error('Could not load the compatibility screens:', error);
      const status = document.getElementById('status');
      if (status) status.textContent = 'Could not load the application. Reload to try again.';
    });
  }, []);

  async function logout() {
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST' });
      if (!response.ok) throw new Error('Sign-out failed.');
      window.location.assign('/');
    } catch (error) {
      document.getElementById('status').textContent = error.message;
    }
  }

  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header className="side">
        <div className="brand">Ellucian Migration Radar</div>
        <nav id="nav" aria-label="Main" />
        <p id="status" className="status" role="status">Connecting to saved data…</p>
        <button type="button" onClick={logout}>Sign out</button>
      </header>
      <main id="main" tabIndex="-1"><p className="empty">Loading…</p></main>
      <dialog id="drawer" className="drawer" aria-label="Record" />
      <div id="toast" className="toast" role="status" hidden />
    </>
  );
}

export default function App() {
  const [signedIn, setSignedIn] = useState(null);
  const [config, setConfig] = useState(null);
  const [error, setError] = useState(new URLSearchParams(window.location.search).has('signin') ? 'Microsoft sign-in failed. Try again.' : '');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all([fetch('/api/me'), fetch('/api/auth/config')])
      .then(async ([me, settings]) => {
        if (settings.status === 404) throw new Error('The backend is out of date. Restart it using the setup instructions.');
        if (!settings.ok || (me.status !== 401 && !me.ok)) throw new Error('Could not connect to the application. Check that the backend is running.');
        setConfig(await settings.json());
        setSignedIn(me.ok);
      })
      .catch((failure) => {
        setError(failure instanceof TypeError ? 'Could not connect to the application. Check that the backend is running.' : failure.message);
        setSignedIn(false);
      });
  }, []);

  async function login(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: form.get('username'), password: form.get('password') }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Sign-in failed.');
      setSignedIn(true);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  if (signedIn) return <Application />;
  return (
    <main className="login">
      <div className="login-card">
        <h1>Ellucian Migration Radar</h1>
        <p>Sign in to continue.</p>
        {error && <p className="err" role="alert">{error}</p>}
        {signedIn === null ? <p>Connecting…</p> : config && <>
          {config.sso
            ? <a className="btn login-sso" href="/api/auth/sso">Sign in with Microsoft</a>
            : <><button className="login-sso" type="button" disabled aria-describedby="sso-hint">Sign in with Microsoft</button><p className="hint" id="sso-hint">Microsoft sign-in is not configured.</p></>}
          {config.manual ? <form onSubmit={login}>
            <label htmlFor="username">Username</label>
            <input id="username" name="username" autoComplete="username" required />
            <label htmlFor="password">Password</label>
            <input id="password" name="password" type="password" autoComplete="current-password" required />
            <button className="pri" disabled={busy} type="submit">{busy ? 'Signing in…' : 'Sign in'}</button>
          </form> : <p className="hint">Manual sign-in is not configured. Configure the administrator password in the backend terminal and restart the backend; see the setup instructions.</p>}
        </>}
      </div>
    </main>
  );
}
