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
      output: {
        // Страница /privacy обращается к логотипу, иконке вкладки и шрифту по постоянным адресам.
        assetFileNames: ({ names }) =>
          names.some((name) => /^(logo\.(svg|png)|manrope-(latin|cyrillic)-wght-normal\.woff2)$/.test(name))
            ? 'assets/[name][extname]'
            : 'assets/[name]-[hash][extname]',
      },
      input: ['index.html', 'supergroup.html', 'supergroup/en.html'].map((file) =>
        resolve(import.meta.dirname, 'web/client', file),
      ),
    },
  },
  server: { proxy: { '/api': 'http://127.0.0.1:3000' } },
})
