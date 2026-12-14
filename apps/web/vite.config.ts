import { cpSync, existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const api = process.env.VITE_API_PROXY ?? 'http://localhost:3000';

/**
 * Serves the user guide (docs/user-guide, kept in the repo as the one copy) at /user-guide:
 * from the docs folder while developing, and copied into dist/user-guide by the build.
 */
function userGuide(): Plugin {
  const dir = fileURLToPath(new URL('../../docs/user-guide', import.meta.url));
  const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.css': 'text/css' };
  let outDir = 'dist';
  return {
    name: 'hisabi-user-guide',
    configResolved(c) { outDir = c.build.outDir; },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = decodeURIComponent((req.url ?? '').split('?')[0]!);
        if (path === '/user-guide') { res.writeHead(301, { location: '/user-guide/' }).end(); return; }
        if (!path.startsWith('/user-guide/')) return next();
        const rel = normalize(path.slice('/user-guide/'.length) || 'index.html');
        if (rel.startsWith('..')) return next();
        const file = join(dir, rel);
        if (!existsSync(file) || !statSync(file).isFile()) return next();
        res.setHeader('content-type', types[extname(file)] ?? 'application/octet-stream');
        res.end(readFileSync(file));
      });
    },
    closeBundle() { cpSync(dir, join(outDir, 'user-guide'), { recursive: true }); },
  };
}

export default defineConfig({
  plugins: [
    react(),
    userGuide(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'Hisabi',
        short_name: 'Hisabi',
        description: 'Accounting, inventory and business management',
        theme_color: '#0f766e',
        background_color: '#ffffff',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
          { src: 'icon-maskable.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
        ],
      },
      workbox: {
        // API responses are never cached by the service worker: data must stay fresh and per-user.
        // The user guide is a plain page of its own, not a route of the app.
        navigateFallbackDenylist: [/^\/v1\//, /^\/dev\//, /^\/health/, /^\/user-guide/],
      },
    }),
  ],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    proxy: {
      '/v1': api,
      '/dev': api,
      '/health': api,
    },
  },
});
