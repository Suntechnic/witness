import vue from '@vitejs/plugin-vue'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'

export default defineConfig({
  root: 'web/client',
  plugins: [vue()],
  worker: { format: 'es' },
  build: {
    outDir: '../../dist',
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: 0,
    rollupOptions: {
      input: ['index.html', 'supergroup.html', 'supergroup/en.html'].map((file) =>
        resolve(import.meta.dirname, 'web/client', file),
      ),
    },
  },
  server: { proxy: { '/api': 'http://127.0.0.1:3000' } },
})
