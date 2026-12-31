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
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
  const health = await app.inject({ method: 'GET', url: '/health' })
  assert.equal(health.statusCode, 200)
  assert.equal(health.json().version, pkg.version)
  assert.equal(health.json().ok, true)
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  const context = await browser.newContext({ colorScheme: 'dark', viewport: { width: 1366, height: 900 } })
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
  const themeSwitch = page.getByRole('switch')
  async function checkTheme(dark) {
    assert.equal(await themeSwitch.getAttribute('aria-checked'), String(dark))
    assert.equal(
      await page.locator('html').evaluate((el) => getComputedStyle(el).backgroundColor),
      dark ? 'rgb(23, 25, 27)' : 'rgb(245, 243, 239)',
    )
    assert.equal(
      await page.locator('.mast').evaluate((el) => getComputedStyle(el).backgroundColor),
      dark ? 'rgb(31, 33, 36)' : 'rgb(255, 255, 255)',
    )
  }
  await page.goto(base + '/')
  await page.getByText('Witness v' + pkg.version, { exact: true }).waitFor()
  await page.evaluate(() => document.fonts.ready)
  await checkTheme(false)
  await screenshot('home')
  const preview = page.getByRole('region', { name: 'Пример переписки' })
  const previewHistory = preview.getByRole('button', { name: /История версий/ })
  const previewTexts = ['Созвонимся завтра в 16:00?', 'Да, добавлю в календарь.']
  assert.deepEqual(await preview.locator('article > .body-text').allTextContents(), previewTexts)
  assert.equal(await preview.locator('.versions, .verified, s').count(), 0)
  assert.equal(await previewHistory.innerText(), '1')
  assert.equal(await previewHistory.getAttribute('aria-expanded'), 'false')
  await previewHistory.click()
  assert.equal(await previewHistory.getAttribute('aria-expanded'), 'true')
  assert.deepEqual(await preview.locator('.version b').allTextContents(), ['Оригинал · № 2', 'Правка · № 3'])
  assert.deepEqual(await preview.locator('.version .body-text').allTextContents(), [
    'Созвонимся завтра в 15:00?',
    previewTexts[0],
  ])
  await screenshot('home-history')
  await previewHistory.click()
  await preview.getByRole('button', { name: 'Перейти к сообщению #3' }).press('Enter')
  assert.equal(await preview.locator('article:focus').getAttribute('data-seq'), '3')
  const previewDetails = preview.getByRole('button', { name: 'Данные записи' })
  await previewDetails.click()
  await preview.getByText('В ответ на сообщение в Telegram с ID 41').waitFor()
  await previewDetails.click()
  assert.equal(page.url(), base + '/')
  assert.equal(calls, 0)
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
    await page.getByRole('link', { name: 'Тёмная тема' }).click()
    assert.equal(await page.locator('html').evaluate((el) => getComputedStyle(el).colorScheme), 'dark')
    await page.getByRole('link', { name: 'English' }).click()
    await page.getByRole('heading', { name: 'How to upgrade to a supergroup' }).waitFor()
    await page.getByText('Turn on Slow Mode').waitFor()
    assert.equal(await page.locator('html').getAttribute('lang'), 'en')
    assert.equal(await page.locator('script, input').count(), 0)
    await screenshot('supergroup-en-' + width)
    await page.getByRole('link', { name: 'Light theme' }).click()
    assert.equal(await page.locator('html').evaluate((el) => getComputedStyle(el).colorScheme), 'light')
    await page.getByRole('link', { name: 'Русский' }).click()
  }
  assert.equal(calls, beforeGuide)
  await page.setViewportSize({ width: 1366, height: 900 })
  await page.getByRole('link', { name: 'На главную', exact: true }).click()
  const demoUrl = base + '/c/-0#0'
  const example = page.getByRole('link', { name: 'Посмотреть пример журнала' })
  assert.equal(await example.getAttribute('href'), '/c/-0#0')
  await page.goto(demoUrl)
  const demoTitle = page.getByText(/Демонстрационный журнал/)
  await demoTitle.waitFor()
  assert.equal(await page.title(), 'Witness · Демонстрационный журнал')
  assert.match(await page.locator('.seal .note').innerText(), /под сообщением #3/)
  assert.equal(page.url(), demoUrl)
  await page.getByText('Цепочка проверена до № 18').waitFor()
  assert.equal(await page.locator('article.message').count(), 12)
  const trio = page.locator('article:is([data-seq="8"], [data-seq="9"], [data-seq="10"])')
  assert.equal(await trio.locator('.msg-top strong').innerText(), 'Михаил')
  assert.deepEqual(
    await trio.evaluateAll((rows) =>
      rows.map((row) => [row.dataset.seq, row.classList.contains('joined'), !!row.querySelector('.avatar')]),
    ),
    [
      ['8', false, false],
      ['9', true, false],
      ['10', true, true],
    ],
  )
  await page
    .locator('.event.warning')
    .getByText('Пропуск · причина не указана. Текст и автор не сохранены.')
    .waitFor()
  assert.equal(await page.locator('.event.gap.info + article').getAttribute('data-seq'), '16')
  assert.match(await page.locator('.event.gap.info').innerText(), /В нумерации Telegram есть разрыв/)
  const avatarColor = (seq) => page.locator(`article[data-seq="${seq}"] .avatar`).getAttribute('data-color')
  // У Анны и Веры совпадает остаток от деления ID на 16.
  const demoColors = await Promise.all([3, 10, 12].map(avatarColor))
  assert.equal(new Set(demoColors).size, 3)
  assert.deepEqual(await Promise.all([17, 16, 18].map(avatarColor)), demoColors)
  await screenshot('demo')
  await page.getByRole('button', { name: 'Перейти к сообщению #10' }).click()
  assert.equal(await page.locator('article:focus').getAttribute('data-seq'), '10')
  await page.reload()
  await demoTitle.waitFor()
  assert.equal(page.url(), demoUrl)
  assert.deepEqual(await Promise.all([3, 10, 12].map(avatarColor)), demoColors)
  await page.getByRole('searchbox').fill('Вера')
  assert.equal(await avatarColor(12), demoColors[2])
  await page.getByRole('searchbox').fill('#2')
  await page.getByRole('button', { name: /История версий/ }).click()
  await page.getByText('Оригинал · № 2').waitFor()
  await page.getByRole('button', { name: 'Обновить' }).click()
  await page.getByText('Первоначальная версия неизвестна').waitFor()
  assert.equal(page.url(), demoUrl)
  await page.getByText('Скачать JSON').click()
  const demoFile = page.waitForEvent('download')
  await page.getByText('Скачать файл').click()
  const sample = JSON.parse(readFileSync(await (await demoFile).path()))
  assert.equal(sample.through, 18)
  assert.equal(sample.records.length, 18)
  assert.deepEqual(sample.records.slice(0, 7), fixture.export.records)
  assert.deepEqual(sample.records[13].record.data, {})
  assert.equal(sample.records[13].record.kind, 'skipped')
  assert.equal(sample.head, sample.records.at(-1).digest)
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click()
  assert.equal(page.url(), base + '/')
  assert.equal(await page.title(), 'Witness · Журнал переписки')
  await page.locator('#link').fill(demoUrl)
  await page.getByRole('button', { name: 'Открыть' }).click()
  await demoTitle.waitFor()
  assert.equal(page.url(), demoUrl)
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click()
  assert.equal(calls, beforeGuide)
  await page.goto(base + '/c/' + id + '#' + key)
  await page.getByText('Первоначальная версия неизвестна').waitFor()
  assert.match(await page.locator('.seal .note').innerText(), /\/witness_confirm/)
  assert(!page.url().includes('#'))
  assert(await page.evaluate(() => !localStorage.length && !sessionStorage.length))
  await screenshot('journal')
  const messages = page.locator('article.message')
  const firstFooter = messages.first().locator('.msg-footer')
  const search = page.getByRole('searchbox')
  const editedOnly = page.getByRole('button', { name: 'С правками' })
  async function checkAvatars() {
    const avatars = messages.locator('.msg-footer .avatar')
    assert((await avatars.count()) > 0)
    assert(
      await avatars.evaluateAll((elements) =>
        elements.every((el) => {
          const avatar = el.getBoundingClientRect()
          const bubble = el.closest('.message').getBoundingClientRect()
          return (
            avatar.left >= 0 &&
            avatar.width > 0 &&
            avatar.right + 8 === bubble.left &&
            avatar.bottom === bubble.bottom
          )
        }),
      ),
      'Аватар должен быть снаружи слева у нижнего края сообщения',
    )
  }
  async function jumpTo(seq, keyboard = false) {
    const url = page.url()
    const requests = calls
    const jump = page.getByRole('button', { name: 'Перейти к сообщению #' + seq, exact: true })
    if (keyboard) await jump.press('Enter')
    else await jump.click()
    const target = page.locator('article.message:focus')
    assert.equal(await target.locator('.msg-footer .seq').innerText(), '#' + seq)
    assert(
      await target.evaluate((el) => {
        const { top } = el.getBoundingClientRect()
        return top >= 0 && top < window.innerHeight
      }),
    )
    assert.equal(page.url(), url)
    assert.equal(calls, requests)
  }
  assert.deepEqual(await messages.locator('.msg-footer > small + .seq:last-child').allTextContents(), [
    '#3',
    '#7',
  ])
  assert(await firstFooter.evaluate((el) => el.offsetHeight < 44), 'Кнопка растягивает однострочный футер')
  await checkAvatars()
  // Telegram ID 41 относится к сообщению с оригиналом #2 и видимой правкой #3.
  assert.equal(await messages.last().locator('.reply').innerText(), 'Ответ на сообщение #3')
  await search.fill('Анна')
  await editedOnly.click()
  await jumpTo(3)
  assert.equal(await search.inputValue(), 'Анна')
  assert.equal(await editedOnly.getAttribute('aria-pressed'), 'true')
  await editedOnly.click()
  await search.fill('')
  await firstFooter.locator('.seq').click()
  assert.equal(await page.getByRole('searchbox').inputValue(), '')
  // По одной правке у сообщения с оригиналом и у сообщения без него.
  assert.deepEqual(await messages.locator('.expand').allInnerTexts(), ['1', '1'])
  await firstFooter.getByRole('button', { name: /История версий/ }).click()
  await page.getByText('Оригинал · № 2').waitFor()
  await checkAvatars()
  await page.getByText('ID сообщения в Telegram 41').first().waitFor()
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
  await page.getByText('Edited only').click()
  await page.getByRole('switch', { name: 'Dark theme' }).press('Space')
  await checkTheme(true)
  assert.equal(await page.getByText('Edited only').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.getByRole('searchbox').inputValue(), '#2')
  assert.equal(await page.locator('.digest code').innerText(), hash)
  assert.equal(await page.locator('article > .body-text').innerText(), message)
  assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), {
    'witness.language': 'en',
    'witness.theme': 'dark',
  })
  await page.getByText('Edited only').click()
  await screenshot('journal-en-dark')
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
  await checkTheme(true)
  await screenshot('journal-dark')
  await page.getByText('Скачать JSON').click()
  const file = page.waitForEvent('download')
  await page.getByText('Скачать файл').click()
  const result = JSON.parse(readFileSync(await (await file).path()))
  assert.deepEqual(result, fixture.export)
  await page.setViewportSize({ width: 360, height: 800 })
  await screenshot('mobile-dark')
  await themeSwitch.click()
  await checkTheme(false)
  await screenshot('mobile')
  const writer = openDB(path, false)
  const event = normalize(
    {
      message_id: 41,
      chat: { id: Number(id) },
      reply_to_message: { chat: { id: Number(id) }, message_id: 40 },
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
  const consecutive = ['Уточнение', 'Уточнение по срокам', 'Уточнение принято'].map((text, index) =>
    normalize(
      {
        message_id: 42 + index,
        chat: { id: Number(id) },
        reply_to_message: index === 2 ? { chat: { id: Number(id) }, message_id: 41 } : undefined,
        date: 1800000001,
        from: { id: index === 2 ? 456 : 123, first_name: 'Тест' },
        text,
        entities:
          index === 0
            ? [
                { type: 'blockquote', offset: 0, length: 9 },
                { type: 'bold', offset: 0, length: 3 },
              ]
            : [],
      },
      false,
    ),
  )
  transaction(writer, () => {
    for (const item of [{ kind: 'skipped', data: {} }, { kind: 'upgrade', data: {} }, event, ...consecutive])
      append(writer, { chat_id: id, box_pk: decode(fixture.boxPk) }, last(writer, id), item, 1800000001000)
  })
  writer.close()
  await page.getByText('Обновить').click()
  await page.getByText(/witness-html-marker/).waitFor()
  await page.getByText('Группа стала супергруппой').waitFor()
  await page.getByText('Пропуск · причина не указана. Текст и автор не сохранены.').waitFor()
  await page.locator('.event.info').getByText('Бот перезапущен', { exact: true }).waitFor()
  assert.equal(await page.locator('.gap').count(), 0)
  assert.equal(await messages.count(), 6)
  // После перехода в супергруппу тот же Telegram ID 41 относится уже к записи #10.
  assert.deepEqual(await messages.locator('.reply').allInnerTexts(), [
    'Ответ на сообщение #3',
    'Ответ на сообщение, которого нет в журнале',
    'Ответ на сообщение #10',
  ])
  assert.equal(await messages.locator('.reply button').count(), 2)
  const spacing = await messages.evaluateAll((elements) => {
    const [first, second, third, fourth] = elements.slice(-4).map((el) => el.getBoundingClientRect())
    return [second.top - first.bottom, third.top - second.bottom, fourth.top - third.bottom]
  })
  assert.deepEqual(spacing, [4, 4, 12])
  assert.equal(await page.locator('.joined').count(), 2)
  assert.equal(await page.locator('.joined .quote').innerText(), 'Уточнение')
  assert.equal(await page.locator('.joined .quote .tg-bold').innerText(), 'Уто')
  const numbersWith = (selector) =>
    messages
      .filter({ has: page.locator(selector) })
      .locator('.msg-footer .seq')
      .allTextContents()
  assert.deepEqual(await numbersWith('.msg-top'), ['#3', '#7', '#10', '#13'])
  assert.deepEqual(await numbersWith('.msg-footer .avatar'), ['#3', '#7', '#12', '#13'])
  await page.getByRole('searchbox').fill('#11')
  assert.deepEqual(await numbersWith('.msg-top'), ['#11'])
  assert.deepEqual(await numbersWith('.msg-footer .avatar'), ['#11'])
  const details = messages.getByRole('button', { name: 'Данные записи' })
  assert.equal(await details.innerText(), '')
  await details.click()
  await page.getByText('Оригинал · № 11').waitFor()
  await details.click()
  await page.getByRole('searchbox').fill('Уточнение')
  assert.deepEqual(await numbersWith('.msg-top'), ['#11', '#13'])
  assert.deepEqual(await numbersWith('.msg-footer .avatar'), ['#12', '#13'])
  assert.equal(await messages.locator('.reply').innerText(), 'Ответ на сообщение #10')
  await screenshot('message-group')
  await checkAvatars()
  await jumpTo(10, true)
  assert.equal(await search.inputValue(), '')
  await selectLanguage('en')
  await page.getByText('Group upgraded to a supergroup').waitFor()
  await page.getByRole('button', { name: 'Go to message #10' }).waitFor()
  await page.getByText('Reply to message #10').waitFor()
  await page.getByText('Reply to a message not in this log').waitFor()
  await page.getByRole('searchbox').fill('edit skipped')
  await page
    .getByText('Message or edit skipped · reason not recorded. Text and author were not saved.')
    .waitFor()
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
  assert.equal(extended.records[12].record.data.replyToId, '41')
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
  // Ответ виден в поиске, цель без правок находится за пределами первых 80 элементов ленты.
  const more = openDB(path, false)
  transaction(more, () => {
    for (let seq = 14; seq <= 94; seq++) {
      const item = normalize(
        {
          message_id: seq + 31,
          chat: { id: Number(id) },
          date: 1800000001 + seq,
          // У разных авторов одинаковые имена и один исходный цвет.
          from: { id: seq < 46 ? 10000 + seq * 16 : 456, first_name: 'Тест' },
          text: 'Тест ' + seq,
          reply_to_message: seq === 94 ? { chat: { id: Number(id) }, message_id: 124 } : undefined,
        },
        seq === 94,
      )
      append(more, { chat_id: id, box_pk: decode(fixture.boxPk) }, last(more, id), item, 1800000100000)
    }
    const original = (messageId) => ({
      kind: 'message',
      data: { ...event.data, messageId, text: 'Тест нумерации' },
    })
    const covered = original('128')
    covered.data.gapCovered = true
    for (const item of [
      covered,
      original('131'),
      { kind: 'skipped', data: { reason: 'consent' } },
      { kind: 'restart', data: { mode: 'planned' } },
      { kind: 'restart', data: { mode: 'unexpected' } },
      { kind: 'pause', data: { reason: 'rights' } },
    ])
      append(more, { chat_id: id, box_pk: decode(fixture.boxPk) }, last(more, id), item, 1800000100000)
  })
  more.close()
  await page.getByText('Обновить').click()
  await page.getByText('Показать ещё').waitFor()
  const palette = () =>
    page.locator('.msg-footer .avatar').evaluateAll((avatars) =>
      avatars.map((el) => {
        const style = getComputedStyle(el)
        return [style.backgroundColor, style.color]
      }),
    )
  const light = await palette()
  assert.equal(new Set(light.map(([bg]) => bg)).size, 16)
  await themeSwitch.click()
  assert.deepEqual(
    await palette(),
    light.map(([bg, text]) => [text, bg]),
  )
  await themeSwitch.click()
  await search.fill('#94')
  await editedOnly.click()
  await jumpTo(93)
  assert.equal(await search.inputValue(), '')
  assert.equal(await editedOnly.getAttribute('aria-pressed'), 'false')
  assert.equal(await page.locator('article.message:focus > .body-text').innerText(), 'Тест 93')
  const gap = page.locator('.event.gap.info')
  assert.equal(await gap.count(), 1)
  assert.match(await gap.locator('.event-label b').innerText(), /не доказывает потерю/)
  assert.equal(await gap.locator('.event-label .sr-only').textContent(), 'Информация')
  assert.equal(await gap.locator('.event-meta').count(), 0)
  assert.equal(await page.locator('.event.gap + article.message').getAttribute('data-seq'), '96')
  async function checkEventLayout() {
    const offsets = await page.locator('.event').evaluateAll((rows) =>
      rows.map((row) => {
        const box = row.getBoundingClientRect()
        const icon = row.querySelector('.event-label > svg').getBoundingClientRect()
        const label = row.querySelector('.event-label > b').getBoundingClientRect()
        return [icon.left - box.left, icon.top - box.top, label.left - box.left]
      }),
    )
    for (const offset of offsets) assert.deepEqual(offset, offsets[0])
  }
  const byLevel = (level, seq) => page.locator('.event.' + level).filter({ hasText: '#' + seq })
  await byLevel('warning', 97)
    .getByText(/нет согласия автора/)
    .waitFor()
  await byLevel('info', 98).getByText('Бот перезапущен', { exact: true }).waitFor()
  await byLevel('warning', 99)
    .getByText(/Часть сообщений могла/)
    .waitFor()
  await byLevel('critical', 100)
    .getByText(/не хватает прав/)
    .waitFor()
  const colors = await Promise.all(
    ['info', 'warning', 'critical'].map((level) =>
      page
        .locator('.event.' + level)
        .first()
        .evaluate((el) => getComputedStyle(el).color),
    ),
  )
  assert.equal(new Set(colors).size, 3)
  await checkEventLayout()
  await page.setViewportSize({ width: 360, height: 800 })
  await selectLanguage('en')
  await byLevel('warning', 97)
    .getByText(/author had not consented/)
    .waitFor()
  await byLevel('info', 98).getByText('Bot restarted', { exact: true }).waitFor()
  await byLevel('warning', 99)
    .getByText(/Some messages may be missing/)
    .waitFor()
  await byLevel('critical', 100)
    .getByText(/lacks the required/)
    .waitFor()
  assert.match(await gap.locator('.event-label b').innerText(), /does not prove/)
  await checkEventLayout()
  await byLevel('critical', 100).locator('.event-meta button.seq').click()
  assert.equal(await search.inputValue(), '#100')
  assert.equal(await gap.count(), 0)
  await search.fill('had not consented')
  assert.equal(await page.locator('.event').count(), 1)
  await selectLanguage('ru')
  await page.getByText('Закрыть', { exact: true }).click()
  await screenshot('mobile-home')
  await page.setViewportSize({ width: 320, height: 800 })
  await screenshot('home-ru-320')
  await previewHistory.click()
  await screenshot('mobile-home-history')
  await page.getByRole('switch', { name: 'Тёмная тема' }).click()
  assert.equal(await previewHistory.getAttribute('aria-expanded'), 'true')
  await page.reload()
  await checkTheme(true)
  await page.setViewportSize({ width: 1366, height: 900 })
  await page.evaluate(() => document.fonts.ready)
  await screenshot('home-dark')
  await page.getByRole('button', { name: 'Как это работает' }).click()
  assert.equal(await guideLink.getAttribute('href'), '/supergroup#dark')
  await screenshot('help-dark')
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 360, height: 800 })
  const before = calls
  for (const invalid of ['/c/-0#1', '/c/' + id + '#0']) {
    await page.goto(base + invalid)
    await page.getByText('Откройте полную ссылку из группы').waitFor()
    assert(!page.url().includes('#'))
    // При ошибке ссылки на главной остаются только два сообщения из примера.
    assert.equal(await page.locator('.feed, .seal').count(), 0)
    assert.deepEqual(await page.locator('article > .body-text').allTextContents(), previewTexts)
  }
  await page.goto(base + '/c/' + id)
  await page.getByText('Откройте полную ссылку из группы').waitFor()
  assert.equal(calls, before)
  await selectLanguage('en')
  await page.getByText('Open the full link from the group').waitFor()
  await selectLanguage('ru')
  for (const [type, notice, translated] of [
    [
      'tamper',
      /Не удалось проверить целостность журнала · запись № 2/,
      /Could not verify log integrity · entry #2/,
    ],
    ['offline', /Нет соединения/, /Could not connect/],
    ['rate', /Превышен лимит/, /Too many requests/],
  ]) {
    fault = type
    await page.goto(base + '/c/' + id + '#' + key)
    await page.getByText(notice).waitFor()
    await page.locator(type === 'tamper' ? 'h2.critical' : type === 'rate' ? '.spin' : 'h2.warning').waitFor()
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
  await checkTheme(true)
  await themeSwitch.click()
  await checkTheme(false)
  for (const width of [320, 360, 1366]) {
    await page.setViewportSize({ width, height: 800 })
    await screenshot('home-en-' + width)
    const sampleHistory = page.getByRole('button', { name: /Version history/ })
    await sampleHistory.click()
    await page.getByText('Can we talk tomorrow at 3 pm?').waitFor()
    assert(await page.locator('.preview').evaluate((el) => el.scrollWidth <= el.clientWidth))
    await sampleHistory.click()
  }
  await page.getByRole('button', { name: 'How it works' }).click()
  assert.equal(
    await page.getByRole('link', { name: 'How to upgrade to a supergroup' }).getAttribute('href'),
    '/supergroup/en',
  )
  await page.getByRole('button', { name: 'Close help' }).click()
  await page.getByRole('button', { name: 'Open', exact: true }).click()
  await page.getByRole('alert').getByText('Open the full link from the group').waitFor()
  await page.getByRole('link', { name: 'View a sample log' }).click()
  await page.getByText('Original version unknown').waitFor()
  assert.equal(page.url(), demoUrl)
  assert.equal(await page.title(), 'Witness · Sample log')
  assert.match(await page.locator('.seal .note').innerText(), /below message #3/)
  await page.setViewportSize({ width: 320, height: 800 })
  await screenshot('mobile-log-en')
  await selectLanguage('ru')
  await screenshot('mobile-log-ru')
  await checkAvatars()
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
          "default-src 'none'; style-src 'sha256-aqpdFetT6Mv5Fof+lLVZ8R77qECh03AYKpyfXki3y88='; font-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      },
      body: readFileSync(new URL('../docs/privacy.html', import.meta.url)),
    }),
  )
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(base + '/privacy')
  await page.getByRole('link', { name: 'English' }).click()
  await page.getByRole('heading', { name: 'Witness data policy' }).waitFor()
  await screenshot('privacy-en')
  await page.getByRole('link', { name: 'Dark theme' }).click()
  await page.setViewportSize({ width: 320, height: 800 })
  await page.getByRole('link', { name: 'Русский' }).click()
  await page.getByRole('heading', { name: 'Данные в Witness' }).waitFor()
  assert.equal(await page.locator('article:visible').count(), 1)
  assert.equal(await page.locator('main').evaluate((el) => getComputedStyle(el).colorScheme), 'dark')
  await screenshot('privacy-dark')
  await page.getByRole('link', { name: 'Светлая тема' }).click()
  assert.equal(await page.locator('main').evaluate((el) => getComputedStyle(el).colorScheme), 'light')
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new Error('disabled')
      },
    })
  })
  await page.goto(base + '/')
  await checkTheme(false)
  await themeSwitch.click()
  await checkTheme(true)
  await selectLanguage('en')
  await page.getByText('View a sample log').waitFor()
  assert.equal(calls, afterLog)
  assert.deepEqual(errors, [])
  assert.deepEqual(leaks, [])
  console.log(
    'Chromium — RU/EN, светлая и тёмная темы, группировка сообщений, просмотр, проверка, версии, поиск, экспорт, изоляция, HTML, сбои сети и подмена, 320/360/1280/1366 px',
  )
} finally {
  await browser?.close()
  await app.close()
  ro.close()
  rmSync(temp, { recursive: true, force: true })
}
