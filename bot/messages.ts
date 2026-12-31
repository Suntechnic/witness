import type { Chat, Context, GroupType } from './context.ts'

export const buttons = {
  yes: 'Согласен / I agree',
  no: 'Отозвать согласие / Withdraw consent',
  info: 'Показать условия / View terms',
}
export const replies = {
  yes: 'Согласие принято / Consent recorded',
  no: 'Согласие отозвано / Consent withdrawn',
  info: 'Условия появятся в группе / Terms will be posted in the group',
  unavailable: 'Кнопка недоступна / Button unavailable',
}
export const deliveryUnknown =
  '⛔ Witness не получил подтверждения доставки ссылки. Запись отключена. Если стартовый пост виден, администратор может нажать в нём кнопку. Если пост не доставлен, создайте новую группу.\n\n' +
  '⛔ Witness could not confirm delivery of the link. Recording is off. If the welcome message is visible, an administrator can tap a button on it. If it never arrived, create a new group.'

const ru = {
  rights: { pin: '«Закрепление сообщений»', ban: '«Блокировка пользователей»' },
  setup: (admin: boolean, name: string, rights: string[], type: GroupType) =>
    [
      'Я Witness. Пока ничего не записываю.',
      admin ? 'Осталось выдать мне недостающие права.' : 'Назначьте меня администратором группы.',
      '1. Откройте настройки группы → «Администраторы» → ' +
        (admin ? '' : '«Добавить администратора» → ') +
        name +
        '.',
      '2. Включите ' + rights.join(' и ') + ' и сохраните изменения.',
      'Я закреплю сообщение со ссылкой на журнал и кнопками согласия.',
      type === 'group'
        ? 'Для отправки сообщений согласие не требуется. Каждый сам решает, вести ли запись своих сообщений.'
        : 'В супергруппе запись начнётся после согласия владельца и всех администраторов, кроме ботов.',
    ].join('\n'),
  connected: 'Witness подключён.',
  group:
    'Обычная группа. Писать можно без согласия. Если согласия нет, я предупрежу группу. При включённой записи сохраню причину пропуска без текста и данных автора.\n\nРекомендуем использовать супергруппу. В ней я могу ограничить отправку до согласия, чтобы в журнале было меньше пропусков.',
  supergroup:
    'Супергруппа. Для записи нужно согласие владельца и всех администраторов, кроме ботов. Остальным участникам я ограничиваю отправку до согласия. Первое сообщение может прийти до применения запрета.',
  terms:
    'Записываю текст и правки после согласия. Медиа не сохраняю. Удаление в Telegram не стирает историю. Отзыв остановит запись ваших новых сообщений и правок. Любой со ссылкой видит все прошлые и будущие записи журнала.',
  consent: 'Нажмите «Согласен», чтобы ваши сообщения попадали в журнал.',
  save: 'Сохраните ссылку. Её могут увидеть и новые участники. Потерянный ключ восстановить нельзя.',
  conflict: '⚠️ Ограничения участника изменились. Проверьте их в настройках группы.',
  upgraded: 'После перехода в супергруппу действуют прежняя ссылка и ваши согласия.',
  state: { active: 'Запись включена.', waiting: 'Запись ещё не началась.', paused: 'Запись приостановлена.' },
  grant: {
    group: 'Дайте боту право «Закрепление сообщений» в настройках администраторов.',
    supergroup:
      'Дайте боту права «Закрепление сообщений» и «Блокировка пользователей» в настройках администраторов.',
  },
  unknown: 'Не удалось проверить права бота или состав администраторов.',
  policy: 'Witness отключён для этой группы.',
  skipped: (n: number) => (n === 1 ? 'Пропущено одно сообщение или правка.' : `Всего пропусков — ${n}.`),
  causes: {
    waiting: 'В момент получения запись ещё не началась.',
    paused: 'В момент получения запись была приостановлена.',
    author: 'Не удалось определить автора.',
    consent: 'Не было согласия автора.',
    invalid: 'Данные не соответствуют формату журнала.',
  },
}

const en: typeof ru = {
  rights: { pin: '“Pin Messages”', ban: '“Ban Users”' },
  setup: (admin, name, rights, type) =>
    [
      'I’m Witness. I’m not recording anything yet.',
      admin ? 'Please grant the missing permissions.' : 'Make me a group administrator.',
      '1. Open group settings → “Administrators” → ' + (admin ? '' : '“Add Admin” → ') + name + '.',
      '2. Enable ' + rights.join(' and ') + ' and save.',
      'I’ll pin the log link and consent buttons.',
      type === 'group'
        ? 'Posting does not require consent. Each member decides whether to have their messages recorded.'
        : 'Recording in a supergroup starts once the owner and all human administrators consent.',
    ].join('\n'),
  connected: 'Witness is connected.',
  group:
    'Basic group. You can post without consent. I’ll notify the group. When recording is on, I’ll log the reason for skipping a message without its text or author.\n\nWe recommend upgrading to a supergroup. I can then restrict posting until members consent, leaving fewer gaps in the log.',
  supergroup:
    'Supergroup. Recording requires consent from the owner and all human administrators. I restrict posting for other members until they consent. Your first message may arrive before the restriction takes effect.',
  terms:
    'I record text and edits after you consent. I skip media. Deleting a message in Telegram does not erase its history. Withdrawing consent stops me from recording your new messages and edits. Anyone with the link can read all past and future log entries.',
  consent: 'Tap “I agree” to include your messages in the log.',
  save: 'Save the link. New members may also see it. A lost key cannot be recovered.',
  conflict: '⚠️ A member’s restrictions have changed. Check the group settings.',
  upgraded: 'The original link and existing consents remain valid after the upgrade to a supergroup.',
  state: {
    active: 'Recording is on.',
    waiting: 'Waiting to start recording.',
    paused: 'Recording is paused.',
  },
  grant: {
    group: 'Give the bot the “Pin Messages” permission in the administrator settings.',
    supergroup: 'Give the bot the “Pin Messages” and “Ban Users” permissions in the administrator settings.',
  },
  unknown: 'Could not verify bot permissions or the administrator list.',
  policy: 'Witness is disabled for this group.',
  skipped: (n) => (n === 1 ? 'Message or edit not recorded.' : `Total skipped messages and edits — ${n}.`),
  causes: {
    waiting: 'Recording had not started yet.',
    paused: 'Recording was paused on receipt.',
    author: 'Could not identify the author.',
    consent: 'The author had not consented.',
    invalid: 'The data did not match the log format.',
  },
}

export type Permission = keyof typeof ru.rights
export type Cause = keyof typeof ru.causes

function bilingual(render: (t: typeof ru) => string) {
  return [ru, en].map(render).join('\n\n')
}

export function setupGuide(type: GroupType, admin: boolean, name: string, missing: Permission[]) {
  return bilingual((t) =>
    t.setup(
      admin,
      name,
      missing.map((right) => t.rights[right]),
      type,
    ),
  )
}

type Links = Pick<Context, 'origin' | 'policyURL'>
function links(type: GroupType, { origin, policyURL }: Links) {
  return [
    type === 'group' && 'Как перейти в супергруппу / Upgrade guide\n' + origin + '/supergroup',
    'Условия хранения / Data policy\n' + policyURL,
  ]
    .filter(Boolean)
    .join('\n\n')
}

// Ссылка с секретом встречается ровно один раз, вне языковых блоков.
export function welcome(type: GroupType, urls: Links, link: string) {
  const text = bilingual(
    (t) => t.connected + ' ' + t[type] + '\n\n' + t.terms + '\n' + t.consent + '\n' + t.save,
  )
  return [text, 'Журнал / Chat log\n' + link, links(type, urls)].join('\n\n')
}

export function termsPanel(chat: Chat, urls: Links, conflict: boolean) {
  const text = bilingual((t) =>
    [conflict && t.conflict, chat.telegram_id !== chat.chat_id && t.upgraded, t[chat.chat_type], t.terms]
      .filter(Boolean)
      .join('\n'),
  )
  return text + '\n\n' + links(chat.chat_type, urls)
}

export function stateText(chat: Chat, pending: string[]) {
  const state = bilingual((t) => {
    const icon = chat.reason === 'rights' ? '⛔ ' : chat.recording === 'paused' ? '⚠️ ' : ''
    const status = icon + t.state[chat.recording]
    if (chat.reason === 'rights') return status + ' ' + t.grant[chat.chat_type]
    if (chat.reason === 'unknown' || chat.reason === 'policy') return status + ' ' + t[chat.reason]
    return status
  })
  return pending.length ? state + '\nЖдём согласия / Waiting for consent · ' + pending.join(', ') : state
}

export function warningText(
  count: number,
  cause: Cause,
  batchId: number,
  from: number | null,
  until: number | null,
) {
  const summary =
    bilingual((t) => '⚠️ ' + t.skipped(count) + ' ' + t.causes[cause]) + '\nСводка / Summary #' + batchId
  if (from === null || until === null) return summary
  return (
    summary +
    '\nПериод проверки / Verification period (UTC) · ' +
    new Date(from).toISOString() +
    ' — ' +
    new Date(until).toISOString()
  )
}

export function confirmation(point?: { seq: number; receivedAt: number; digest: string }) {
  return point
    ? 'Запись / Entry № ' + point.seq + ' · ' + new Date(point.receivedAt).toISOString() + '\n' + point.digest
    : 'Новых записей для подтверждения нет.\nNo new entries to confirm.'
}
