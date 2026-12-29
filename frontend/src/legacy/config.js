// The only file that differs between environments. Never put credentials here.
// Values for backend: claude (private hosted app), rest (AWS API in ../api), local (this browser only, for development).
export const CONFIG = { backend: 'rest', agents: true, apiBase: '/api', getToken: async () => '' };
