import React, { useEffect } from 'react';

export default function App() {
  useEffect(() => {
    import('./legacy/ui.js').catch((error) => {
      console.error('Could not load the compatibility screens:', error);
      const status = document.getElementById('status');
      if (status) status.textContent = 'Could not load the application. Reload to try again.';
    });
  }, []);

  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header className="side">
        <div className="brand">Ellucian Migration Radar</div>
        <nav id="nav" aria-label="Main" />
        <p id="status" className="status" role="status">Connecting to saved data…</p>
      </header>
      <main id="main" tabIndex="-1"><p className="empty">Loading…</p></main>
      <dialog id="drawer" className="drawer" aria-label="Record" />
      <div id="toast" className="toast" role="status" hidden />
    </>
  );
}
