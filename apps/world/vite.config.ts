import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: import.meta.dirname,
  // GitHub Pages serves the app under /<repo>/; CI sets BASE_PATH=/world/.
  base: process.env['BASE_PATH'] ?? '/',
  cacheDir: '../../node_modules/.vite/apps/world',
  server: { port: 4200, host: 'localhost' },
  preview: { port: 4300, host: 'localhost' },
  plugins: [react()],
  // The physical-human worker imports wasm modules; ES workers keep them as separate chunks.
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@mujoco/mujoco', 'onnxruntime-web'] },
  build: {
    outDir: './dist',
    emptyOutDir: true,
    reportCompressedSize: false,
    chunkSizeWarningLimit: 4000, // three + rapier wasm are big by nature
  },
});
