import { defineConfig } from 'vite';

export default defineConfig({
  server: { proxy: {
    '/api': { target: 'http://127.0.0.1:8080', changeOrigin: false },
    '/ws': { target: 'ws://127.0.0.1:8080', ws: true, changeOrigin: false },
  } },
  preview: { proxy: {
    '/api': { target: 'http://127.0.0.1:8080', changeOrigin: false },
    '/ws': { target: 'ws://127.0.0.1:8080', ws: true, changeOrigin: false },
  } },
  build: {
    rollupOptions: { input: { main: 'index.html', admin: 'admin.html' }, output: { manualChunks: { three: ['three'] } } },
    // Three.js is the sole runtime dependency; its renderer is shared by both modes.
    chunkSizeWarningLimit: 600,
  },
});
