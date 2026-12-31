<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import {
  ArrowDownToLine,
  RotateCw,
  ShieldCheck,
  Check,
  Copy,
  History,
  Search,
  MessageSquare,
  OctagonAlert,
  ArrowUpRight,
  FileJson,
  TriangleAlert,
  Info,
  X,
} from '@lucide/vue'
import type { Archive, Verified } from '../../shared/protocol.ts'
import JournalMessage from './JournalMessage.vue'
import { assignAvatarColors, focusMessage, type MessageVersion } from './messages.ts'
import { severity, telegramGaps } from './events.ts'
import { clock, t } from './i18n.ts'

const props = defineProps<{ archive: Archive; demo: boolean }>()
defineEmits<{ reload: [] }>()
type Item = {
  key: number
  versions: MessageVersion[]
  first: Verified
  editCount: number
  gap: boolean
  previous?: number
  replySeq?: number
}
const pageSize = 80
const query = ref(''),
  edits = ref(false),
  opened = ref<Record<number, boolean>>({}),
  visible = ref(pageSize)
const feed = ref<HTMLElement>()
const copied = ref(''),
  download = ref<HTMLDialogElement>()
function event(v: Verified) {
  const r = v.record
  const labels = t.value.event
  switch (r.kind) {
    case 'pause':
      return labels.pause + ' · ' + t.value.cause[r.data.reason]
    case 'restart':
      if ('mode' in r.data) return r.data.mode === 'planned' ? labels.restart : labels.unexpected
      return r.data.lost ? labels.lost(r.data.lost) : labels.restart
    case 'skipped':
      return (
        labels.skipped +
        ' · ' +
        (r.data.reason ? t.value.skipReason[r.data.reason] : labels.noReason) +
        '. ' +
        labels.anonymous
      )
    case 'upgrade':
    case 'start':
    case 'resume':
      return labels[r.kind]
    default:
      return ''
  }
}
const lastVersion = (item: Item) => item.versions.at(-1)!.record
const latest = (item: Item) => lastVersion(item).data

// Сопоставляем ответы после сборки всех версий, пока действует одна нумерация Telegram.
function resolveReplies(byId: Map<string, Item>) {
  for (const item of byId.values()) {
    const { replyToId } = latest(item)
    if (!replyToId) continue
    const target = byId.get(replyToId)
    if (target && target !== item) item.replySeq = lastVersion(target).seq
  }
}
const items = computed(() => {
  const list: Item[] = [],
    byId = new Map<string, Item>()
  const gaps = telegramGaps(props.archive.records)
  for (const entry of props.archive.records) {
    const { record: r } = entry
    const item: Item = {
      key: r.seq,
      versions: [],
      first: entry,
      editCount: r.kind === 'edit' ? 1 : 0,
      gap: gaps.has(r.seq),
    }
    if (r.kind === 'upgrade') {
      resolveReplies(byId)
      byId.clear()
    }
    if (r.kind === 'message' || r.kind === 'edit') {
      const id = r.data.messageId
      const group = byId.get(id)
      if (group) {
        group.versions.push(entry as MessageVersion)
        group.editCount += item.editCount
        continue
      }
      item.versions.push(entry as MessageVersion)
      const previous = list.at(-1)
      if (!item.gap && previous?.versions.length && latest(previous).author.id === r.data.author.id)
        item.previous = previous.key
      byId.set(id, item)
    }
    list.push(item)
  }
  resolveReplies(byId)
  return list
})
const avatarColors = computed(() => assignAvatarColors(props.archive.records))
const revisionCount = computed(() => items.value.reduce((sum, item) => sum + item.editCount, 0))
const messages = computed(() => items.value.filter((i) => i.versions.length).length)
const lastEntry = computed(() => props.archive.records.at(-1))
const selected = computed(() => {
  const q = query.value.trim()
  const n = /^#\d+$/.test(q) ? Number(q.slice(1)) : 0
  return n > 0 ? props.archive.records[n - 1] : undefined
})
const matches = computed(() => {
  const term = query.value.trim().toLowerCase()
  return items.value.filter((item) => {
    if (edits.value && !item.editCount) return false
    if (!term) return true
    if (term.startsWith('#'))
      return item.key === selected.value?.record.seq || item.versions.some((v) => v === selected.value)
    if (!item.versions.length) return event(item.first).toLowerCase().includes(term)
    return item.versions.some(({ record: { data: d } }) =>
      [d.text, d.author.name, d.author.id, d.author.username].join(' ').toLowerCase().includes(term),
    )
  })
})
const shown = computed(() => {
  const rows = matches.value.slice(0, visible.value)
  return rows.map((it, index) => ({
    it,
    level: severity(it.first.record),
    joined: index > 0 && it.previous === rows[index - 1].key,
    showAvatar: rows[index + 1]?.previous !== it.key,
  }))
})
const inspected = computed(() => selected.value || lastEntry.value)

async function goToMessage(seq: number) {
  const target = items.value.find((item) => item.versions.at(-1)?.record.seq === seq)
  if (!target) return
  if (!target.editCount) edits.value = false
  if (!matches.value.includes(target)) query.value = ''
  const index = matches.value.indexOf(target)
  if (index >= visible.value) visible.value = (Math.floor(index / pageSize) + 1) * pageSize

  await nextTick()
  focusMessage(feed.value, seq)
}

async function copy(hash: string) {
  try {
    await navigator.clipboard.writeText(hash)
    copied.value = hash
  } catch {
    copied.value = 'error'
  }
  window.setTimeout(() => (copied.value = ''), 1800)
}
function save() {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(props.archive, null, 2)], { type: 'application/json' }),
  )
  const link = document.createElement('a')
  link.download = 'witness-' + props.archive.chatId + '-' + props.archive.through + '.json'
  link.href = url
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 2000)
  download.value?.close()
}
</script>
<template>
  <div class="pagehead">
    <div>
      <div class="eyebrow">
        <MessageSquare /><span
          >{{ demo ? t.demo : t.group }} · <small>{{ archive.chatId }}</small></span
        >
      </div>
      <h1>{{ t.journal }}</h1>
    </div>
    <div class="tools">
      <button class="bordered" @click="$emit('reload')"><RotateCw />{{ t.refresh }}</button>
      <button class="primary" @click="download?.showModal()"><ArrowDownToLine />{{ t.download }}</button>
    </div>
  </div>
  <div class="grid">
    <aside class="card seal">
      <div class="verified"><ShieldCheck />{{ archive.through ? t.verified(archive.through) : t.empty }}</div>
      <div class="stats">
        <div>
          <strong>{{ archive.through }}</strong>{{ t.entries }}
        </div>
        <div>
          <strong>{{ messages }}</strong>{{ t.messages }}
        </div>
        <div>
          <strong>{{ revisionCount }}</strong>{{ t.edits }}
        </div>
      </div>
      <div v-if="inspected" class="digest">
        <div class="hash-top">
          <b>{{ t.hash(inspected.record.seq) }}</b>
          <button class="icon-button" :title="t.copy" :aria-label="t.copy" @click="copy(inspected.digest)">
            <Check v-if="copied === inspected.digest" /><Copy v-else />
          </button>
        </div>
        <code>{{ inspected.digest }}</code>
        <small>{{ clock(inspected.record.receivedAt) }}</small>
        <small v-if="copied === 'error'" class="failure">{{ t.copyManually }}</small>
      </div>
      <p class="note">
        <template v-if="demo">{{ t.demoHint }}</template>
        <template v-else>{{ t.compare }} <b>/witness_confirm</b>.</template>
        {{ t.limits }}
      </p>
    </aside>
    <section ref="feed" class="feed">
      <div class="filters">
        <label class="field search">
          <Search /><input
            type="search"
            :aria-label="t.search"
            :placeholder="t.searchHint"
            v-model="query"
            @input="visible = pageSize"
          />
        </label>
        <button class="bordered" :aria-pressed="edits" @click="edits = !edits">
          <History />{{ t.editedOnly }}
        </button>
      </div>
      <div v-if="!matches.length" class="center card">
        {{ archive.through ? t.noMatches : t.noEntries }}
      </div>
      <template v-for="{ it, level, joined, showAvatar } in shown" :key="it.key">
        <div v-if="it.gap || !it.versions.length" class="event" :class="[level, { gap: it.gap }]">
          <div class="event-label">
            <OctagonAlert v-if="level === 'critical'" aria-hidden="true" />
            <TriangleAlert v-else-if="level === 'warning'" aria-hidden="true" />
            <Info v-else aria-hidden="true" />
            <span class="sr-only">{{ t.level[level] }}</span>
            <b>{{ it.gap ? t.gap : event(it.first) }}</b>
          </div>
          <div v-if="!it.versions.length" class="event-meta">
            <small>{{ clock(it.first.record.receivedAt) }}</small>
            <button class="seq" @click="query = '#' + it.key">#{{ it.key }}</button>
          </div>
        </div>
        <JournalMessage
          v-if="it.versions.length"
          v-model:expanded="opened[it.key]"
          :versions="it.versions"
          :edit-count="it.editCount"
          :joined="joined"
          :reply-seq="it.replySeq"
          :avatar-color="showAvatar ? avatarColors.get(latest(it).author.id) : undefined"
          @jump="goToMessage"
        >
          <template #version="{ seq }">
            <button class="seq" @click="query = '#' + seq">{{ t.showHash }} <ArrowUpRight /></button>
          </template>
        </JournalMessage>
      </template>
      <button class="bordered" v-if="matches.length > visible" @click="visible += pageSize">
        {{ t.more }}
      </button>
    </section>
  </div>
  <dialog ref="download" class="card" aria-labelledby="export-title">
    <div class="dialogtitle">
      <FileJson />
      <h2 id="export-title">{{ t.exportTitle }}</h2>
      <button class="icon-button" :aria-label="t.cancel" @click="download?.close()"><X /></button>
    </div>
    <p>
      {{ t.exportNotice(archive.through) }}
    </p>
    <button class="primary" @click="save">{{ t.save }} <ArrowDownToLine /></button>
  </dialog>
</template>
