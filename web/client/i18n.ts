import { computed, ref, watchEffect } from 'vue'

const ru = {
  locale: 'ru-RU',
  title: 'Witness · Журнал переписки',
  home: 'Witness, на главную',
  language: 'Язык',
  darkTheme: 'Тёмная тема',
  lightTheme: 'Светлая тема',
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
  preview: {
    title: 'Пример переписки',
    hint: 'Откройте историю правок под сообщением Анны.',
    name: 'Анна',
    original: 'Созвонимся завтра в 15:00?',
    text: 'Созвонимся завтра в 16:00?',
    replyName: 'Михаил',
    reply: 'Да, добавлю в календарь.',
  },
  privacy: 'Ключ остаётся в вашем браузере. Передавайте ссылку только тем, кому доверяете будущую переписку.',
  guide: {
    path: '/supergroup',
    title: 'Как работает Witness',
    close: 'Закрыть справку',
    record:
      'После согласия бот фиксирует текст и правки. Сохранённые версии остаются в журнале после удаления в Telegram.',
    groups:
      'В обычной группе без согласия можно писать. В журнале останется причина пропуска без текста и данных автора. В супергруппе бот ограничивает отправку до согласия. При переходе сохраняются ссылка и согласия.',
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
    broken: 'Не удалось проверить целостность журнала',
    challenge: 'Сервер прислал неверный запрос подписи.',
    network: 'Нет соединения с сервером.',
    snapshot: 'Журнал изменился во время чтения. Загрузите его заново.',
    unavailable: 'Журнал временно недоступен.',
    rate: 'Превышен лимит запросов.',
    limit: 'Журнал превышает лимит просмотра 128 МиБ.',
    version: 'Формат не поддерживается.',
  },
  demo: 'Демонстрационный журнал',
  demoHint: 'Нажмите на значок истории под сообщением #3, чтобы увидеть, как изменилась сумма аванса.',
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
  gap: 'В нумерации Telegram есть разрыв. Его могут объяснять команды или ответы бота. Сам по себе разрыв не доказывает потерю сообщений.',
  reply: 'Ответ на сообщение',
  replyLater: 'Ответ на сообщение · текущая версия',
  goToMessage: (seq: number) => `Перейти к сообщению #${seq}`,
  replyMissing: 'Ответ на сообщение, которого нет в журнале',
  missing: 'Первоначальная версия неизвестна',
  redacted: 'Фрагмент, похожий на ключ, скрыт',
  history: 'История версий',
  details: 'Данные записи',
  edit: 'Правка',
  original: 'Оригинал',
  number: '№ ',
  telegramMessageId: 'ID сообщения в Telegram',
  telegramReplyId: 'В ответ на сообщение в Telegram с ID',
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
  level: { info: 'Информация', warning: 'Предупреждение', critical: 'Критическая ошибка' },
  skipReason: {
    consent: 'нет согласия автора',
    author: 'не удалось определить автора',
    invalid: 'данные не соответствуют формату журнала',
  },
  event: {
    skipped: 'Пропуск',
    anonymous: 'Текст и автор не сохранены.',
    noReason: 'причина не указана',
    upgrade: 'Группа стала супергруппой',
    pause: 'Запись приостановлена',
    resume: 'Запись возобновлена',
    restart: 'Бот перезапущен',
    unexpected: 'Бот перезапущен после нештатной остановки. Часть сообщений могла не попасть в журнал.',
    lost: (n: number) => `Бот перезапущен. Число потерянных сообщений — ${n}.`,
    start: 'Запись началась',
  },
  cause: {
    absent: 'бот больше не в группе',
    rights: 'боту не хватает прав администратора',
    unknown: 'не удалось проверить права бота или состав администраторов',
    consent: 'нужно согласие владельца и всех администраторов, кроме ботов',
    policy: 'Witness отключён для этой группы',
  },
}

const en: typeof ru = {
  locale: 'en-GB',
  title: 'Witness · Chat log',
  home: 'Witness, home',
  language: 'Language',
  darkTheme: 'Dark theme',
  lightTheme: 'Light theme',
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
  preview: {
    title: 'Sample conversation',
    hint: 'Open the edit history below Anna’s message.',
    name: 'Anna',
    original: 'Can we talk tomorrow at 3 pm?',
    text: 'Can we talk tomorrow at 4 pm?',
    replyName: 'Michael',
    reply: 'Sure, I’ll put it on my calendar.',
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
      'In a basic group, you can post without consent. The log shows why a message was skipped, without its text or author. In a supergroup, the bot restricts posting until you consent. The link and existing consents stay valid after an upgrade.',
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
    broken: 'Could not verify log integrity',
    challenge: 'The server sent an invalid signing request.',
    network: 'Could not connect to the server.',
    snapshot: 'The log changed while loading. Reload it to try again.',
    unavailable: 'The log is temporarily unavailable.',
    rate: 'Too many requests.',
    limit: 'This log exceeds the 128 MiB viewing limit.',
    version: 'Unsupported format.',
  },
  demo: 'Sample log',
  demoHint: 'Select the history icon below message #3 to see how the deposit amount changed.',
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
  gap: 'Some Telegram message IDs are unaccounted for. They may belong to commands or bot replies. A gap alone does not prove that messages were lost.',
  reply: 'Reply to message',
  replyLater: 'Reply to message · current version',
  goToMessage: (seq) => `Go to message #${seq}`,
  replyMissing: 'Reply to a message not in this log',
  missing: 'Original version unknown',
  redacted: 'A possible key was hidden',
  history: 'Version history',
  details: 'Entry details',
  edit: 'Edit',
  original: 'Original',
  number: '#',
  telegramMessageId: 'Telegram message ID',
  telegramReplyId: 'In reply to Telegram message ID',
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
  level: { info: 'Information', warning: 'Warning', critical: 'Critical error' },
  skipReason: {
    consent: 'the author had not consented',
    author: 'the author could not be identified',
    invalid: 'the data did not match the log format',
  },
  event: {
    skipped: 'Message or edit skipped',
    anonymous: 'Text and author were not saved.',
    noReason: 'reason not recorded',
    upgrade: 'Group upgraded to a supergroup',
    pause: 'Recording paused',
    resume: 'Recording resumed',
    restart: 'Bot restarted',
    unexpected: 'Bot restarted after an unexpected shutdown. Some messages may be missing from the log.',
    lost: (n) => `Bot restarted. Number of messages lost — ${n}.`,
    start: 'Recording started',
  },
  cause: {
    absent: 'the bot is no longer in the group',
    rights: 'the bot lacks the required admin permissions',
    unknown: 'could not verify bot permissions or the administrator list',
    consent: 'the owner and all human administrators must consent',
    policy: 'Witness is disabled for this group',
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

const fmt = computed(
  () =>
    new Intl.DateTimeFormat(t.value.locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      timeZone: 'UTC',
    }),
)
export function clock(time: number) {
  const date = new Date(time)
  return Number.isFinite(date.getTime()) ? fmt.value.format(date) + ' UTC' : t.value.unknownTime
}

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
  })
}
