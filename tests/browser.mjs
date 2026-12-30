import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { chromium } from 'playwright'
import { migrate, openDB, last, transaction } from '../shared/store.ts'
import { append, normalize } from '../bot/journal.ts'
import { webServer } from '../web/server.ts'
import { ready, decode } from '../shared/protocol.ts'

const fixture = JSON.parse(readFileSync(new URL('../spec/vector-v1.json', import.meta.url)))
const temp = mkdtempSync(join(tmpdir(), 'witness-browser-'))
const path = join(temp, 'test.sqlite')
const id = fixture.page.chatId
const key = Buffer.from(Array.from({ length: 32 }, (_, n) => n)).toString('base64url')
await ready
migrate(path)
const db = openDB(path, false)
db.prepare(
  "INSERT INTO chats(chat_id,setup_id,box_pk,sign_pk,publication,start_msg_id) VALUES(?,?,?,?,'ready',1)",
).run(id, new Uint8Array(16), decode(fixture.boxPk), decode(fixture.signPk))
for (const row of fixture.page.rows) {
  db.prepare('INSERT INTO journal VALUES(?,?,?,?,?)').run(
    id,
    row.seq,
    row.receivedAt,
    decode(row.digest),
    decode(row.ciphertext),
  )
}
db.close()
const ro = openDB(path, true)
const probe = createServer()
await new Promise((r) => probe.listen(0, '127.0.0.1', r))
const port = probe.address().port
await new Promise((r) => probe.close(r))
const app = await webServer(ro, 'http://127.0.0.1:' + port)
let browser
try {
  // Уникальный локальный порт, в запросах нет токенов Telegram.
  const base = await app.listen({ host: '127.0.0.1', port })
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } })
  const leaks = [],
    errors = []
  let fault = '',
    calls = 0
  await context.route('**/*', async (route) => {
    const req = route.request()
    if (!req.url().startsWith(base + '/')) {
      leaks.push('external')
      return route.abort()
    }
    const data = [req.url(), req.postData(), JSON.stringify(req.headers())].join(' ')
    if (data.includes(key) || data.includes('Аванс') || data.includes('witness-html-marker'))
      leaks.push('secret')
    if (req.url().includes('/api/')) calls++
    if (req.url().endsWith('/records')) {
      if (fault === 'offline') return route.abort()
      if (fault === 'rate')
        return route.fulfill({
          status: 429,
          headers: { 'retry-after': '60' },
          json: { error: 'rate_limited' },
        })
      if (fault === 'tamper') {
        const response = await route.fetch()
        const json = await response.json()
        json.rows[1].digest = json.rows[0].digest
        return route.fulfill({ response, json })
      }
    }
    await route.continue()
  })
  const page = await context.newPage()
  page.on('pageerror', (e) => {
    errors.push(e.name)
    console.error(e.name)
  })
  page.on('console', (m) => {
    if (m.text().includes(key)) leaks.push('console')
  })
  page.setDefaultTimeout(7500)
  async function screenshot(name) {
    if (process.env.SCREENSHOT_DIR)
      await page.screenshot({ path: join(process.env.SCREENSHOT_DIR, name + '.png'), fullPage: true })
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      'Горизонтальная прокрутка',
    )
  }
  async function selectLanguage(code) {
    const button = page.getByRole('button', { name: code === 'en' ? 'English' : 'Русский' })
    await button.click()
    assert.equal(await button.getAttribute('aria-pressed'), 'true')
    assert.equal(await page.locator('html').getAttribute('lang'), code)
  }
  await page.goto(base + '/')
  await page.evaluate(() => document.fonts.ready)
  await screenshot('home')
  await page.getByText('Как это работает').click()
  const guideLink = page.getByRole('link', { name: 'Как перейти в супергруппу' })
  assert.equal(await guideLink.getAttribute('href'), '/supergroup')
  await page.getByRole('button', { name: 'Закрыть справку' }).click()
  const beforeGuide = calls
  for (const [width, path] of [
    [360, '/supergroup'],
    [1280, '/supergroup/'],
  ]) {
    await page.setViewportSize({ width, height: 800 })
    const response = await page.goto(base + path)
    assert.equal(response.status(), 200)
    await page.getByRole('heading', { name: 'Как перейти в супергруппу' }).waitFor()
    await page.getByText(/Включите «Медленный режим»/).waitFor()
    assert.equal(await page.locator('ol li').count(), 3)
    assert.equal(await page.locator('script, input').count(), 0)
    await page.evaluate(() => document.fonts.ready)
    await screenshot('supergroup-' + width)
    await page.getByRole('link', { name: 'English' }).click()
    await page.getByRole('heading', { name: 'How to upgrade to a supergroup' }).waitFor()
    await page.getByText('Turn on Slow Mode').waitFor()
    assert.equal(await page.locator('html').getAttribute('lang'), 'en')
    assert.equal(await page.locator('script, input').count(), 0)
    await screenshot('supergroup-en-' + width)
    await page.getByRole('link', { name: 'Русский' }).click()
  }
  assert.equal(calls, beforeGuide)
  await page.setViewportSize({ width: 1366, height: 900 })
  await page.getByRole('link', { name: 'На главную', exact: true }).click()
  await page.getByText('Посмотреть пример журнала').click()
  await page.getByText('Первоначальная версия неизвестна').waitFor()
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click()
  await page.goto(base + '/c/' + id + '#' + key)
  await page.getByText('Первоначальная версия неизвестна').waitFor()
  assert(!page.url().includes('#'))
  assert(await page.evaluate(() => !localStorage.length && !sessionStorage.length))
  await screenshot('journal')
  await page.getByText(/История версий/).click()
  await page.getByText('Оригинал · № 2').waitFor()
  await page.getByRole('searchbox').fill('#2')
  await page.getByText('Хэш записи № 2').waitFor()
  const beforeSwitch = calls
  const hash = await page.locator('.digest code').innerText()
  const message = await page.locator('article > .body-text').innerText()
  const time = await page.locator('.digest small').innerText()
  await selectLanguage('en')
  await page.getByText('Original · #2').waitFor()
  await page.getByText('Hash of entry #2').waitFor()
  assert.equal(await page.getByRole('searchbox', { name: 'Search the log' }).inputValue(), '#2')
  assert.equal(await page.locator('.digest code').innerText(), hash)
  assert.equal(await page.locator('article > .body-text').innerText(), message)
  assert.notEqual(await page.locator('.digest small').innerText(), time)
  assert.equal(page.url(), base + '/c/' + id)
  assert.deepEqual(await page.evaluate(() => [Object.entries(localStorage), sessionStorage.length]), [
    [['witness.language', 'en']],
    0,
  ])
  await screenshot('journal-en')
  await page.getByText('Download JSON').click()
  await page.getByText(/Anyone can read it without the key/).waitFor()
  const englishFile = page.waitForEvent('download')
  await page.getByText('Download file').click()
  assert.deepEqual(JSON.parse(readFileSync(await (await englishFile).path())), fixture.export)
  await selectLanguage('ru')
  await page.getByText('Оригинал · № 2').waitFor()
  assert.equal(calls, beforeSwitch)
  await page.getByRole('searchbox').fill('')
  await page.getByText('С правками').click()
  await page.getByText('Обновить').click()
  await page.getByText('Первоначальная версия неизвестна').waitFor()
  await page.getByText('Скачать JSON').click()
  const file = page.waitForEvent('download')
  await page.getByText('Скачать файл').click()
  const result = JSON.parse(readFileSync(await (await file).path()))
  assert.deepEqual(result, fixture.export)
  await page.setViewportSize({ width: 360, height: 800 })
  await screenshot('mobile')
  const writer = openDB(path, false)
  const event = normalize(
    {
      message_id: 41,
      chat: { id: Number(id) },
      date: 1800000001,
      from: { id: 123, first_name: 'Тест' },
      text:
        '🌿 <img src="https://invalid.example/" onerror="alert(1)"> witness-html-marker ' + 'x'.repeat(2500),
      entities: [
        { type: 'bold', offset: 1, length: 3 },
        { type: 'code', offset: 0, length: 9000 },
      ],
    },
    false,
  )
  assert.deepEqual(event.data.entities, [])
  transaction(writer, () => {
    for (const item of [{ kind: 'skipped', data: {} }, { kind: 'upgrade', data: {} }, event])
      append(writer, { chat_id: id, box_pk: decode(fixture.boxPk) }, last(writer, id), item, 1800000001000)
  })
  writer.close()
  await page.getByText('Обновить').click()
  await page.getByText(/witness-html-marker/).waitFor()
  await page.getByText('Группа стала супергруппой').waitFor()
  await page.getByText('Пропуск сообщения · текст и автор не сохранены').waitFor()
  assert.equal(await page.locator('article').count(), 3)
  await selectLanguage('en')
  await page.getByText('Group upgraded to a supergroup').waitFor()
  await page.getByRole('searchbox').fill('message skipped')
  await page.getByText('Message skipped · text and author not saved').waitFor()
  await selectLanguage('ru')
  await page.getByText('Ничего не найдено').waitFor()
  await page.getByRole('searchbox').fill('#8')
  await page.getByText('Хэш записи № 8').waitFor()
  assert.equal(await page.locator('article').count(), 0)
  await page.getByRole('searchbox').fill('')
  await page.getByText('Скачать JSON').click()
  const updated = page.waitForEvent('download')
  await page.getByText('Скачать файл').click()
  const extended = JSON.parse(readFileSync(await (await updated).path()))
  assert.deepEqual(
    extended.records.slice(7, 9).map(({ record }) => [record.kind, record.data]),
    [
      ['skipped', {}],
      ['upgrade', {}],
    ],
  )
  assert.equal(await page.locator('article img').count(), 0)
  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  }
  await page.setViewportSize({ width: 360, height: 800 })
  await page.getByText('Закрыть', { exact: true }).click()
  await screenshot('mobile-home')
  const before = calls
  await page.goto(base + '/c/' + id)
  await page.getByText('Откройте полную ссылку из группы').waitFor()
  assert.equal(calls, before)
  await selectLanguage('en')
  await page.getByText('Open the full link from the group').waitFor()
  await selectLanguage('ru')
  for (const [type, notice, translated] of [
    ['tamper', /Проверка не пройдена · запись № 2/, /Verification failed · entry #2/],
    ['offline', /Нет соединения/, /Could not connect/],
    ['rate', /Превышен лимит/, /Too many requests/],
  ]) {
    fault = type
    await page.goto(base + '/c/' + id + '#' + key)
    await page.getByText(notice).waitFor()
    const requests = calls
    await selectLanguage('en')
    await page.getByText(translated).waitFor()
    assert.equal(await page.getByText('Download JSON').count(), 0)
    await selectLanguage('ru')
    assert.equal(calls, requests)
    assert.equal(await page.getByText('Скачать JSON').count(), 0)
    assert.equal(await page.locator('article').count(), 0)
    await page.getByText('Закрыть', { exact: true }).click()
  }
  const afterLog = calls
  await page.locator('#link').fill('invalid')
  await page.getByRole('button', { name: 'Открыть' }).click()
  await selectLanguage('en')
  await page.getByRole('alert').getByText('Open the full link from the group').waitFor()
  await page.reload()
  await page.getByPlaceholder('Paste your Witness link').waitFor()
  assert.match(await page.title(), /Chat log/)
  for (const width of [320, 360, 1366]) {
    await page.setViewportSize({ width, height: 800 })
    await screenshot('home-en-' + width)
  }
  await page.getByRole('button', { name: 'How it works' }).click()
  assert.equal(
    await page.getByRole('link', { name: 'How to upgrade to a supergroup' }).getAttribute('href'),
    '/supergroup/en',
  )
  await page.getByRole('button', { name: 'Close help' }).click()
  await page.getByRole('button', { name: 'Open', exact: true }).click()
  await page.getByRole('alert').getByText('Open the full link from the group').waitFor()
  await page.getByText('View a sample log').click()
  await page.getByText('Original version unknown').waitFor()
  await page.setViewportSize({ width: 320, height: 800 })
  await screenshot('mobile-log-en')
  await selectLanguage('ru')
  await screenshot('mobile-log-ru')
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click()
  await page.goto(base + '/supergroup/en/')
  await page.getByRole('link', { name: 'Home', exact: true }).click()
  await page.getByText('View a sample log').waitFor()
  assert.equal(page.url(), base + '/')

  // Страницу условий в рабочей установке отдаёт отдельно HTTPS-прокси.
  await page.route(base + '/privacy', (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      headers: {
        'Content-Security-Policy':
          "default-src 'none'; style-src 'sha256-pOHQhJO7vML2YIaMjob40Lauwn7UXL+iexQ3/OHBJwg='; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      },
      body: readFileSync(new URL('../docs/privacy.html', import.meta.url)),
    }),
  )
  await page.goto(base + '/privacy')
  await page.getByRole('link', { name: 'English' }).click()
  await page.getByRole('heading', { name: 'Witness data policy' }).waitFor()
  await screenshot('privacy-en')
  await page.getByRole('link', { name: 'Русский' }).click()
  await page.getByRole('heading', { name: 'Данные в Witness' }).waitFor()
  assert.equal(await page.locator('article:visible').count(), 1)
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new Error('disabled')
      },
    })
  })
  await page.goto(base + '/')
  await selectLanguage('en')
  await page.getByText('View a sample log').waitFor()
  assert.equal(calls, afterLog)
  assert.deepEqual(errors, [])
  assert.deepEqual(leaks, [])
  console.log(
    'Chromium — RU/EN, просмотр, проверка, версии, поиск, экспорт, изоляция, HTML, сбои сети и подмена, 320/360/1280/1366 px',
  )
} finally {
  await browser?.close()
  await app.close()
  ro.close()
  rmSync(temp, { recursive: true, force: true })
}
