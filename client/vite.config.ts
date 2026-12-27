import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const api = process.env.API_URL ?? 'http://localhost:4100';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: { '/api': api, '/socket.io': { target: api, ws: true }, '/ws': { target: api, ws: true } },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1100, // The lazily loaded three.js chunk.
    rollupOptions: { output: { manualChunks: (id) => (/node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom|zustand|use-sync-external-store)[\\/]/.test(id) ? 'react' : /node_modules[\\/](three|@react-three)[\\/]/.test(id) ? 'three' : undefined) } },
  },
});
