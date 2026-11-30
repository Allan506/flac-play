import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};

// El preview del workspace llega por un dominio propio (*.all-hands.dev);
// sin esto Vite 6 responde "Blocked request" y la app queda en blanco.
const allowedHosts = (process.env.VITE_ALLOWED_HOSTS ?? '.all-hands.dev,all-hands.dev')
  .split(',')
  .map((host) => host.trim())
  .filter(Boolean);

export default defineConfig({
  base: process.env.VITE_BASE || '/',
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  server: {
    host: '0.0.0.0',
    port: 12000,
    allowedHosts,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:12001',
        changeOrigin: false,
      },
    },
  },
  preview: {
    host: '0.0.0.0',
    port: 12000,
    allowedHosts,
  },
  build: {
    target: 'es2020',
    sourcemap: false,
    cssCodeSplit: true,
  },
});
