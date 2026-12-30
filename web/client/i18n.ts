import { computed, ref, watchEffect } from 'vue'

const ru = {
  locale: 'ru-RU',
  title: 'Witness · Журнал переписки',
  home: 'Witness, на главную',
  language: 'Язык',
  help: 'Как это работает',
  close: 'Закрыть',
  tagline: 'Защищённый журнал Telegram',
  headline: 'Переписка',
  subhead: 'с историей',
  emphasis: 'правок',
  intro: 'Откройте журнал группы, чтобы увидеть версии сообщений и проверить целостность записей.',
  linkLabel: 'Ссылка из закреплённого сообщения',
  placeholder: 'Вставьте ссылку Witness',
  open: 'Открыть',
  example: 'Посмотреть пример журнала',
  mock: {
    chat: 'Рабочий чат',
    name: 'Анна',
    text: 'Согласуем аванс 5 500 ₽',
    previous: 'Ранее',
    price: '5 000 ₽',
    verified: 'Цепочка проверена',
    count: '7 записей',
  },
  privacy: 'Ключ остаётся в вашем браузере. Передавайте ссылку только тем, кому доверяете будущую переписку.',
  guide: {
    path: '/supergroup',
    title: 'Как работает Witness',
    close: 'Закрыть справку',
    record:
      'После согласия бот фиксирует текст и правки. Сохранённые версии остаются в журнале после удаления в Telegram.',
    groups:
      'В обычной группе без согласия можно писать. В журнале останется только отметка о пропуске. В супергруппе бот ограничивает отправку до согласия. При переходе сохраняются ссылка и согласия.',
    upgrade: 'Как перейти в супергруппу',
    unlock:
      'Браузер подписывает запрос ключом из ссылки, получает зашифрованные записи и открывает их локально.',
    check: 'Для дополнительной проверки сравните хэш записи с ранее сохранённым ответом на /witness_confirm.',
    access:
      'Ссылка даёт доступ ко всей истории и будущим записям. Закрытие страницы не отзывает доступ. При потере ссылки восстановить ключ нельзя.',
  },
  opening: 'Открываем журнал',
  checking: (n: number, total: number) => `Проверяем записи · ${n} из ${total}`,
  resumeIn: (n: number) => `Продолжим через ${n} с.`,
  wait: (n: number) => `Подождите ${n} с`,
  retry: 'Повторить',
  failedEntry: (n: number) => ` · запись № ${n}`,
  errors: {
    link: 'Откройте полную ссылку из группы',
    auth: 'Не удалось подтвердить доступ. Проверьте ссылку из группы.',
    broken: 'Проверка не пройдена',
    challenge: 'Сервер прислал неверный запрос подписи.',
    network: 'Нет соединения с сервером.',
    snapshot: 'Журнал изменился во время чтения. Загрузите его заново.',
    unavailable: 'Журнал временно недоступен.',
    rate: 'Превышен лимит запросов.',
    limit: 'Журнал превышает лимит просмотра 128 МиБ.',
    version: 'Формат не поддерживается.',
  },
  demo: 'Демонстрационный журнал',
  group: 'Журнал группы',
  journal: 'Журнал переписки',
  refresh: 'Обновить',
  download: 'Скачать JSON',
  verified: (n: number) => `Цепочка проверена до № ${n}`,
  empty: 'Пустой журнал',
  entries: 'Записей',
  messages: 'Сообщений',
  edits: 'Правок',
  hash: (n: number) => `Хэш записи № ${n}`,
  copy: 'Скопировать хэш',
  copyManually: 'Скопируйте хэш вручную',
  compare: 'Сверьте номер и хэш с сохранённым ответом на',
  limits: 'Проверка цепочки не гарантирует, что бот получил все сообщения.',
  search: 'Поиск по журналу',
  searchHint: 'Поиск или #номер',
  editedOnly: 'С правками',
  noMatches: 'Ничего не найдено',
  noEntries: 'Записей пока нет',
  gap: 'Разрыв нумерации Telegram · причина неизвестна',
  reply: 'Ответ на сообщение',
  missing: 'Первоначальная версия неизвестна',
  redacted: 'Секретный фрагмент скрыт',
  history: 'История версий',
  details: 'Данные записи',
  edit: 'Правка',
  original: 'Оригинал',
  number: '№ ',
  message: 'Сообщение',
  sent: 'Отправлено',
  edited: 'Изменено',
  received: 'Получено',
  unknownTime: 'Время неизвестно',
  unknownEdit: 'Время правки неизвестно',
  showHash: 'Показать хэш',
  more: 'Показать ещё',
  exportTitle: 'Скачать журнал',
  cancel: 'Отмена',
  exportNotice: (n: number) =>
    `Файл содержит всю проверенную переписку и хэши до записи № ${n}. Его можно прочитать без ключа. Храните его в безопасном месте.`,
  save: 'Скачать файл',
  event: {
    skipped: 'Пропуск сообщения · текст и автор не сохранены',
    upgrade: 'Группа стала супергруппой',
    pause: 'Пауза',
    resume: 'Запись возобновлена',
    restart: 'Перезапуск',
    unknownLoss: 'число потерь неизвестно',
    lost: (n: number) => `пропущено ${n}`,
    start: 'Запись началась',
  },
  cause: {
    absent: 'бот удалён',
    rights: 'не хватает прав',
    unknown: 'проверка прав',
    consent: 'ожидание согласия',
    policy: 'доступ отключён',
  },
}

const en: typeof ru = {
  locale: 'en-GB',
  title: 'Witness · Chat log',
  home: 'Witness, home',
  language: 'Language',
  help: 'How it works',
  close: 'Close',
  tagline: 'Encrypted Telegram chat log',
  headline: 'Your chat',
  subhead: 'with',
  emphasis: 'edit history',
  intro: 'Open your group’s log to see message versions and verify the integrity of each entry.',
  linkLabel: 'Link from the pinned message',
  placeholder: 'Paste your Witness link',
  open: 'Open',
  example: 'View a sample log',
  mock: {
    chat: 'Team chat',
    name: 'Anna',
    text: 'Let’s agree on a ₽5,500 deposit',
    previous: 'Previously',
    price: '₽5,000',
    verified: 'Chain verified',
    count: '7 entries',
  },
  privacy:
    'Your key stays in your browser. Share the link only with people you trust to read future messages.',
  guide: {
    path: '/supergroup/en',
    title: 'How Witness works',
    close: 'Close help',
    record:
      'Once you consent, the bot records your text messages and edits. Saved versions stay in the log even if you delete the message in Telegram.',
    groups:
      'In a basic group, you can post without consent. The log will only show that a message was skipped. In a supergroup, the bot restricts posting until you consent. The link and existing consents stay valid after an upgrade.',
    upgrade: 'How to upgrade to a supergroup',
    unlock:
      'Your browser signs a request with the key from the link, then downloads and decrypts the entries on your device.',
    check: 'For an extra check, compare an entry’s hash with a response you saved from /witness_confirm.',
    access:
      'The link gives access to all past and future entries. Closing this page does not revoke access. If you lose the link, you cannot recover the key.',
  },
  opening: 'Opening log',
  checking: (n, total) => `Verifying entries · ${n} of ${total}`,
  resumeIn: (n) => `Resuming in ${n} s.`,
  wait: (n) => `Wait ${n} s`,
  retry: 'Try again',
  failedEntry: (n) => ` · entry #${n}`,
  errors: {
    link: 'Open the full link from the group',
    auth: 'Could not verify access. Check the link from the group.',
    broken: 'Verification failed',
    challenge: 'The server sent an invalid signing request.',
    network: 'Could not connect to the server.',
    snapshot: 'The log changed while loading. Reload it to try again.',
    unavailable: 'The log is temporarily unavailable.',
    rate: 'Too many requests.',
    limit: 'This log exceeds the 128 MiB viewing limit.',
    version: 'Unsupported format.',
  },
  demo: 'Sample log',
  group: 'Group log',
  journal: 'Chat log',
  refresh: 'Refresh',
  download: 'Download JSON',
  verified: (n) => `Chain verified through #${n}`,
  empty: 'Empty log',
  entries: 'Entries',
  messages: 'Messages',
  edits: 'Edits',
  hash: (n) => `Hash of entry #${n}`,
  copy: 'Copy hash',
  copyManually: 'Copy the hash manually',
  compare: 'Compare the entry number and hash with your saved response to',
  limits: 'Verifying the chain cannot tell you whether the bot received every message.',
  search: 'Search the log',
  searchHint: 'Search or #entry',
  editedOnly: 'Edited only',
  noMatches: 'No matches',
  noEntries: 'No entries yet',
  gap: 'Gap in Telegram message numbers · reason unknown',
  reply: 'Reply to message',
  missing: 'Original version unknown',
  redacted: 'Secret hidden',
  history: 'Version history',
  details: 'Entry details',
  edit: 'Edit',
  original: 'Original',
  number: '#',
  message: 'Message',
  sent: 'Sent',
  edited: 'Edited',
  received: 'Received',
  unknownTime: 'Time unknown',
  unknownEdit: 'Edit time unknown',
  showHash: 'Show hash',
  more: 'Show more',
  exportTitle: 'Download log',
  cancel: 'Cancel',
  exportNotice: (n) =>
    `The file includes all verified messages and hashes through entry #${n}. Anyone can read it without the key. Keep it somewhere safe.`,
  save: 'Download file',
  event: {
    skipped: 'Message skipped · text and author not saved',
    upgrade: 'Group upgraded to a supergroup',
    pause: 'Recording paused',
    resume: 'Recording resumed',
    restart: 'Bot restarted',
    unknownLoss: 'number of missed messages unknown',
    lost: (n) => `missed messages: ${n}`,
    start: 'Recording started',
  },
  cause: {
    absent: 'bot removed',
    rights: 'missing permissions',
    unknown: 'checking permissions',
    consent: 'waiting for consent',
    policy: 'access disabled',
  },
}

const translations = { ru, en }
type Language = keyof typeof translations
export type ErrorCode = keyof typeof ru.errors
export const languages = { ru: 'Русский', en: 'English' } satisfies Record<Language, string>
const storageKey = 'witness.language'

function isLanguage(code: string | null): code is Language {
  return code !== null && Object.hasOwn(translations, code)
}

function savedLanguage(): Language {
  try {
    const stored = localStorage.getItem(storageKey)
    return isLanguage(stored) ? stored : 'ru'
  } catch {
    return 'ru'
  }
}

export const language = ref<Language>('ru')
export const t = computed(() => translations[language.value])

export function selectLanguage(next: Language) {
  language.value = next
  try {
    localStorage.setItem(storageKey, next)
  } catch {
    // При запрете хранилища выбор действует до закрытия страницы.
  }
}

export function initLanguage(requested: string | null) {
  language.value = savedLanguage()
  if (isLanguage(requested) && requested !== language.value) selectLanguage(requested)
  watchEffect(() => {
    document.documentElement.lang = language.value
    document.title = t.value.title
  })
}
