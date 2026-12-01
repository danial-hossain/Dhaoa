import { defineConfig } from 'vite';
export default defineConfig({
  root: 'client',
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 6000,
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('@babylonjs/')) return 'babylon';
        },
      },
    },
  },
  worker: { format: 'es' },
  server: { proxy: { '/ws': { target: 'ws://localhost:3000', ws: true } } },
});
