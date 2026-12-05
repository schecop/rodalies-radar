import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development the API runs on the server (pnpm start); Vite proxies /api and /health to it.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:3000', '/health': 'http://localhost:3000' },
  },
});
