// Запуск из временной копии каталога spec. Инструкция в README.md.
import { readFile } from 'node:fs/promises';
import { verify } from './verify.mjs';
const vector = JSON.parse(await readFile(new URL('./vector-v1.json', import.meta.url), 'utf8'));
console.log('Node.js', await verify(vector));

if (process.argv.includes('--browser')) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage();
    // Все ресурсы тестового origin обслуживаются из памяти и локальных файлов.
    const files = {
      '/check.js': new URL('./verify.mjs', import.meta.url),
      '/sodium.js': new URL(import.meta.resolve('libsodium-wrappers-sumo')),
      '/engine.js': new URL(import.meta.resolve('libsodium-sumo')),
      '/jcs.js': new URL(import.meta.resolve('canonicalize')),
    };
    const imports = {
      'libsodium-wrappers-sumo': '/sodium.js',
      'libsodium-sumo': '/engine.js',
      canonicalize: '/jcs.js',
    };
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://witness.example') return route.abort();
      if (url.pathname === '/') {
        return route.fulfill({
          contentType: 'text/html',
          body: '<script type="importmap">' + JSON.stringify({ imports }) + '</script>',
        });
      }
      const path = files[url.pathname];
      if (!path) return route.abort();
      return route.fulfill({ path: path.pathname, contentType: 'text/javascript' });
    });
    await page.goto('https://witness.example/');
    const head = await page.evaluate(async data => (await import('/check.js')).verify(data), vector);
    console.log('Chromium', head);
  } finally {
    await browser.close();
  }
}
