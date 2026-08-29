import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The dev server proxies the API to the running server. It follows PORT so
// changing the port stays a single edit in .env.
const apiPort = process.env.PORT ?? '8080';

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    // Keeps the immutable-cache rule in the server's static handler correct.
    assetsDir: 'assets',
    sourcemap: false,
  },
  server: {
    port: Number(process.env.WEB_DEV_PORT ?? 5173),
    proxy: {
      '/api': {
        target: `http://localhost:${apiPort}`,
        changeOrigin: false,
      },
    },
  },
});
