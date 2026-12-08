import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

// HTTPS is required for microphone access on phones (only `localhost` is exempt),
// and `host: true` exposes the dev server on your Wi-Fi network.
export default defineConfig({
  root: 'web',
  plugins: [basicSsl()], // dev-only HTTPS; the host (Render) provides real HTTPS in production
  build: { outDir: '../dist', emptyOutDir: true },
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/session': 'http://localhost:3001',
      '/api': 'http://localhost:3001',
    },
  },
});
