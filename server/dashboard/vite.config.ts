import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [tailwindcss(), svelte()],
  // the built SPA is served by the core under /admin — asset
  // URLs must therefore be /admin/…-prefixed in the built index.html
  base: '/admin/',
  // sourcemaps: the production bundle keeps a readable stack trace for debugging
  build: { sourcemap: true },
  server: {
    port: 5173,
    proxy: {
      // dev mode: forward API + websocket to the core server (npm start in ../)
      '/api': { target: 'http://localhost:8080', changeOrigin: true, ws: true },
    },
  },
});
