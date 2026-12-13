import { defineConfig } from 'vite';

// `npm run build` bundles web/ into dist/, which the server serves.
// `npm run dev:web` gives hot reload and proxies the API and WebSocket to the server.
export default defineConfig({
  root: 'web',
  build: { outDir: '../dist', emptyOutDir: true },
  server: { proxy: { '/api': 'http://localhost:5197', '/ws': { target: 'ws://localhost:5197', ws: true } } },
});
