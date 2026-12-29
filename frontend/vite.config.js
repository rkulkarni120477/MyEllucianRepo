import { defineConfig } from 'vite';

const apiPort = process.env.RADAR_API_PORT || '8500';
if (!/^\d+$/.test(apiPort) || Number(apiPort) < 1 || Number(apiPort) > 65535) {
  throw new Error('RADAR_API_PORT must be a valid TCP port.');
}

const proxy = {
  '/api': {
    target: `http://127.0.0.1:${apiPort}`,
    changeOrigin: false,
  },
};

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 3500,
    strictPort: true,
    proxy,
  },
  preview: {
    host: '127.0.0.1',
    proxy,
  },
});
