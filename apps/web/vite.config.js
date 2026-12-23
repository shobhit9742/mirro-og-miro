import { defineConfig } from 'vite';
import { prefetchBoard } from './prefetch-board.js';
const backend = process.env.VITE_BACKEND_ORIGIN;
if (process.env.VERCEL === '1') {
  const url = backend && URL.parse(backend);
  if (!url || url.protocol !== 'https:' || url.origin !== backend) {
    throw new Error('Set VITE_BACKEND_ORIGIN to the backend HTTPS origin without a trailing slash');
  }
}

export default defineConfig({
  plugins: backend ? [{
    name: 'mirro-board-prefetch',
    transformIndexHtml() {
      const origin = JSON.stringify(new URL(backend).origin);
      return [
        {tag:'link', attrs:{rel:'preconnect',href:backend,crossorigin:'anonymous'}, injectTo:'head-prepend'},
        {tag:'script', children:'(' + prefetchBoard.toString() + ')(' + origin + ');', injectTo:'head-prepend'}
      ];
    }
  }] : [],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': process.env.API_ORIGIN || 'http://127.0.0.1:3000',
      '/sync': {target: process.env.SYNC_ORIGIN || 'http://127.0.0.1:3001', ws: true}
    }
  }
});
