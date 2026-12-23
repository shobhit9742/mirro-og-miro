import { defineConfig } from 'vite';
import { prefetchBoard } from './prefetch-board.js';
const backend = process.env.VITE_BACKEND_ORIGIN;
const useSnapshotProxy = process.env.MIRRO_SNAPSHOT_PROXY === '1';
const vercelRuntime = process.env.MIRRO_VERCEL === '1';
if (process.env.VERCEL === '1' && !vercelRuntime) {
  const url = backend && URL.parse(backend);
  if (!url || url.protocol !== 'https:' || url.origin !== backend) {
    throw new Error('Set VITE_BACKEND_ORIGIN to the backend HTTPS origin without a trailing slash');
  }
}

export default defineConfig({
  define: vercelRuntime ? {'import.meta.env.VITE_BACKEND_ORIGIN': JSON.stringify('')} : {},
  plugins: backend || vercelRuntime ? [{
    name: 'mirro-board-prefetch',
    transformIndexHtml() {
      const origin = JSON.stringify(useSnapshotProxy || vercelRuntime ? '' : new URL(backend).origin);
      return [
        ...(backend ? [{tag:'link', attrs:{rel:'preconnect',href:backend,crossorigin:'anonymous'}, injectTo:'head-prepend'}] : []),
        {tag:'script', children:'(' + prefetchBoard.toString() + ')(' + origin + ');', injectTo:'head-prepend'}
      ];
    }
  }] : [],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      ...(useSnapshotProxy && backend ? {'^/api/boards/[^/]+/access': backend} : {}),
      '/api': process.env.API_ORIGIN || 'http://127.0.0.1:3000',
      '/sync': {target: process.env.SYNC_ORIGIN || 'http://127.0.0.1:3001', ws: true}
    }
  }
});
