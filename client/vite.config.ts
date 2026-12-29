import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'esnext'
  },
  server: {
    port: 5173,
    host: true,
    proxy: {
      '/api': 'http://localhost:4747',
      '/ws': {
        target: 'ws://localhost:4747',
        ws: true
      }
    }
  }
});
