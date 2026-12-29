# Ellucian frontend

The React app renders the original application shell. Its screens, navigation,
forms and event handlers are still the existing imperative JavaScript in
`src/legacy/`; they have not yet been rewritten as React components. The module
loads after the shell mounts and owns those shell elements. The original `app/`
is retained unchanged for the existing tests, AWS packaging and other legacy
entrypoints; changes to one copy do not automatically update the other. The
old AWS starter is retired and is not compatible with this frontend.

Run `npm install` and `npm run dev` from this directory. Vite listens at
`http://127.0.0.1:3500` and proxies `/api` to FastAPI at
`http://127.0.0.1:8500`. Start FastAPI separately. The frontend uses the REST
store and enables local agent, research, intake and governance workflows;
these require the corresponding backend endpoints and configured services.
Use `npm run build` to create `dist/`. The Vite proxy is for development and
preview only. The local backend has no sign-in and is not suitable for a
shared or production deployment.
