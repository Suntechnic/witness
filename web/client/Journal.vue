<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  ArrowDownToLine,
  RotateCw,
  ShieldCheck,
  Check,
  Copy,
  History,
  ChevronDown,
  Search,
  MessageSquare,
  Play,
  Pause,
  RefreshCw,
  MessageSquareOff,
  Users,
  ArrowUpRight,
  CornerUpLeft,
  FileJson,
  X,
} from '@lucide/vue'
import type { Archive, Content, Verified } from '../../shared/protocol.ts'
import TextBody from './TextBody.vue'
import { t } from './i18n.ts'

const props = defineProps<{ archive: Archive; demo: boolean }>()
defineEmits<{ reload: [] }>()
type Version = Verified & { record: { kind: 'message' | 'edit'; data: Content } }
type Item = { key: number; versions: Version[]; first: Verified; gap: boolean }
const query = ref(''),
  edits = ref(false),
  opened = ref(new Set<number>()),
  visible = ref(80)
const copied = ref(''),
  download = ref<HTMLDialogElement>()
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
function clock(time: number) {
  const date = new Date(time)
  return Number.isFinite(date.getTime()) ? fmt.value.format(date) + ' UTC' : t.value.unknownTime
}
function event(v: Verified) {
  const r = v.record
  const labels = t.value.event
  switch (r.kind) {
    case 'pause':
      return labels.pause + ' · ' + t.value.cause[r.data.reason]
    case 'restart':
      return labels.restart + ' · ' + (r.data.lost === null ? labels.unknownLoss : labels.lost(r.data.lost))
    case 'skipped':
    case 'upgrade':
    case 'start':
    case 'resume':
      return labels[r.kind]
    default:
      return ''
  }
}
function toggle(k: number) {
  if (opened.value.has(k)) opened.value.delete(k)
  else opened.value.add(k)
}
const items = computed(() => {
  const list: Item[] = [],
    byId = new Map<string, Item>()
  let lastId = 0
  for (const entry of props.archive.records) {
    const { record: r } = entry
    const item: Item = { key: r.seq, versions: [], first: entry, gap: false }
    if (r.kind === 'upgrade') {
      byId.clear()
      lastId = 0
    }
    if (r.kind === 'message' || r.kind === 'edit') {
      const id = r.data.messageId
      const group = byId.get(id)
      if (group) {
        group.versions.push(entry as Version)
        continue
      }
      item.gap = lastId > 0 && Number(id) > lastId + 1
      lastId = Math.max(lastId, Number(id))
      item.versions.push(entry as Version)
      byId.set(id, item)
    }
    list.push(item)
  }
  return list
})
const revisionCount = computed(() => props.archive.records.filter((v) => v.record.kind === 'edit').length)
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
    if (edits.value && !item.versions.some((v) => v.record.kind === 'edit')) return false
    if (!term) return true
    if (term.startsWith('#'))
      return item.key === selected.value?.record.seq || item.versions.some((v) => v === selected.value)
    if (!item.versions.length) return event(item.first).toLowerCase().includes(term)
    return item.versions.some(({ record: { data: d } }) =>
      [d.text, d.author.name, d.author.id, d.author.username].join(' ').toLowerCase().includes(term),
    )
  })
})
const inspected = computed(() => selected.value || lastEntry.value)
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
const latest = (item: Item) => item.versions[item.versions.length - 1].record.data
</script>
<template>
  <div class="pagehead">
    <div>
      <div class="eyebrow">
        <MessageSquare :size="14" />{{ demo ? t.demo : t.group }} ·
        {{ archive.chatId }}
      </div>
      <h1>{{ t.journal }}</h1>
    </div>
    <div class="tools">
      <button class="bordered" @click="$emit('reload')"><RotateCw :size="16" />{{ t.refresh }}</button>
      <button class="primary" @click="download?.showModal()">
        <ArrowDownToLine :size="17" />{{ t.download }}
      </button>
    </div>
  </div>
  <div class="grid">
    <aside class="card seal">
      <div class="verified">
        <ShieldCheck :size="22" />{{ archive.through ? t.verified(archive.through) : t.empty }}
      </div>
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
          <button class="quiet" :title="t.copy" :aria-label="t.copy" @click="copy(inspected.digest)">
            <Check v-if="copied === inspected.digest" :size="16" /><Copy v-else :size="16" />
          </button>
        </div>
        <code>{{ inspected.digest }}</code>
        <small>{{ clock(inspected.record.receivedAt) }}</small>
        <small v-if="copied === 'error'">{{ t.copyManually }}</small>
      </div>
      <p class="note">{{ t.compare }} <b>/witness_confirm</b>. {{ t.limits }}</p>
    </aside>
    <section class="feed">
      <div class="filters">
        <label class="search"
          ><Search :size="18" /><input
            type="search"
            :aria-label="t.search"
            :placeholder="t.searchHint"
            v-model="query"
            @input="visible = 80"
        /></label>
        <button class="bordered" :class="{ selected: edits }" :aria-pressed="edits" @click="edits = !edits">
          <History :size="17" />{{ t.editedOnly }}
        </button>
      </div>
      <div v-if="!matches.length" class="center card">
        {{ archive.through ? t.noMatches : t.noEntries }}
      </div>
      <template v-for="it in matches.slice(0, visible)" :key="it.key">
        <div v-if="it.gap" class="gap">{{ t.gap }}</div>
        <div v-if="!it.versions.length" class="event">
          <span
            ><MessageSquareOff v-if="it.first.record.kind === 'skipped'" /><Users
              v-else-if="it.first.record.kind === 'upgrade'" /><Pause
              v-else-if="it.first.record.kind === 'pause'" /><RefreshCw
              v-else-if="it.first.record.kind === 'restart'" /><Play v-else
          /></span>
          <b>{{ event(it.first) }}</b><small>{{ clock(it.first.record.receivedAt) }}</small>
          <button class="seq" @click="query = '#' + it.key">#{{ it.key }}</button>
        </div>
        <article v-else class="card message">
          <div class="msg-top">
            <div class="avatar">{{ latest(it).author.name.slice(0, 1) }}</div>
            <div class="author">
              <strong>{{ latest(it).author.name }}</strong>
              <small v-if="latest(it).author.username">@{{ latest(it).author.username }}</small>
              <small>ID {{ latest(it).author.id }} · {{ clock(latest(it).sentAt * 1000) }}</small>
            </div>
            <button class="seq" @click="query = '#' + it.versions.at(-1)!.record.seq">
              #{{ it.versions.at(-1)!.record.seq }}
            </button>
          </div>
          <div v-if="latest(it).replyToId" class="reply">
            <CornerUpLeft :size="13" />{{ t.reply }} {{ latest(it).replyToId }}
          </div>
          <TextBody :data="latest(it)" />
          <div v-if="it.versions[0].record.kind === 'edit'" class="missing">
            {{ t.missing }}
          </div>
          <small v-if="latest(it).redacted">{{ t.redacted }}</small>
          <button class="expand" :aria-expanded="opened.has(it.key)" @click="toggle(it.key)">
            <History :size="16" />{{
              it.versions.length > 1 ? t.history + ' · ' + it.versions.length : t.details
            }}
            <ChevronDown :size="15" :class="{ up: opened.has(it.key) }" />
          </button>
          <div v-if="opened.has(it.key)" class="versions">
            <div v-for="v in it.versions" :key="v.record.seq" class="version">
              <b>{{ v.record.kind === 'edit' ? t.edit : t.original }} · {{ t.number }}{{ v.record.seq }}</b>
              <TextBody :data="v.record.data" />
              <small
                >{{ v.record.data.author.name }} · ID {{ v.record.data.author.id }} · {{ t.message }}
                {{ v.record.data.messageId }}</small
              >
              <small>{{ t.sent }} {{ clock(v.record.data.sentAt * 1000) }}</small>
              <small v-if="v.record.data.redacted">{{ t.redacted }}</small>
              <small v-if="v.record.kind === 'edit'">
                {{
                  v.record.data.editedAt === null
                    ? t.unknownEdit
                    : t.edited + ' ' + clock(v.record.data.editedAt * 1000)
                }}
              </small>
              <small>{{ t.received }} {{ clock(v.record.receivedAt) }}</small>
              <button class="seq" @click="query = '#' + v.record.seq">
                {{ t.showHash }} <ArrowUpRight :size="13" />
              </button>
            </div>
          </div>
        </article>
      </template>
      <button class="bordered" v-if="matches.length > visible" @click="visible += 80">{{ t.more }}</button>
    </section>
  </div>
  <dialog ref="download" class="card">
    <div class="dialogtitle">
      <FileJson />
      <h2>{{ t.exportTitle }}</h2>
      <button class="quiet" :aria-label="t.cancel" @click="download?.close()"><X /></button>
    </div>
    <p>
      {{ t.exportNotice(archive.through) }}
    </p>
    <button class="primary" @click="save">{{ t.save }} <ArrowDownToLine :size="17" /></button>
  </dialog>
</template>
