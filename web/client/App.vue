<script setup lang="ts">
import { computed, ref, shallowRef, onMounted, onUnmounted } from 'vue'
import {
  ArrowRight,
  CircleHelp,
  Eye,
  FileClock,
  ShieldCheck,
  Link2,
  LockKeyhole,
  KeyRound,
  LoaderCircle,
  X,
  TriangleAlert,
  MessagesSquare,
  Check,
  ArrowUpRight,
  History,
} from '@lucide/vue'
import type { Archive } from '../../shared/protocol.ts'
import Journal from './Journal.vue'
import { language, languages, selectLanguage, t, type ErrorCode } from './i18n.ts'

const props = defineProps<{ takeSecret: () => string }>()
const state = ref<'landing' | 'loading' | 'open' | 'error'>('landing')
const failure = ref<{ code: ErrorCode; seq?: number }>()
const progress = ref<{ n: number; total: number; wait?: number }>()
const notice = computed(() => {
  const err = failure.value
  if (err)
    return (
      (t.value.errors[err.code] ?? t.value.errors.unavailable) + (err.seq ? t.value.failedEntry(err.seq) : '')
    )
  const check = progress.value
  if (!check) return t.value.opening
  if (check.wait) return t.value.errors.rate + ' ' + t.value.resumeIn(check.wait)
  return t.value.checking(check.n, check.total)
})
const demo = ref(false),
  help = ref<HTMLDialogElement>(),
  field = ref<HTMLInputElement>()
const archive = shallowRef<Archive>()
const delay = ref(0)
let worker: Worker | undefined, timer: number | undefined
function dispose() {
  const old = worker
  if (old) {
    old.onmessage = () => old.terminate()
    old.onerror = null
    old.postMessage({ close: true })
    window.setTimeout(() => old.terminate(), 150)
  }
  worker = undefined
  archive.value = undefined
  clearInterval(timer)
  delay.value = 0
}
function close() {
  dispose()
  state.value = 'landing'
  demo.value = false
  failure.value = undefined
  history.replaceState(null, '', '/')
}
function error(code: ErrorCode, seq?: number, wait?: number) {
  failure.value = { code, seq }
  state.value = code === 'link' ? 'landing' : 'error'
  if (wait) {
    delay.value = wait
    timer = window.setInterval(() => {
      if (--delay.value <= 0) clearInterval(timer)
    }, 1000)
  }
}
function load(secret = '', chatId = '', example = false) {
  if (!worker || secret || example) {
    dispose()
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }) => {
      if (data.code) error(data.code, data.seq, data.wait)
      else if (data.archive) {
        archive.value = data.archive
        state.value = 'open'
      } else progress.value = { n: data.n, total: data.total, wait: data.wait }
    }
    worker.onerror = () => error('unavailable')
  }
  archive.value = undefined
  state.value = 'loading'
  failure.value = undefined
  progress.value = undefined
  demo.value = example
  worker.postMessage({ secret, chatId, demo: example })
  window.scrollTo(0, 0)
}
function paste() {
  const input = field.value!
  try {
    const link = new URL(input.value.trim())
    const match = /^\/c\/(-[1-9]\d{0,15})$/.exec(link.pathname)
    if (link.origin !== location.origin || !match || !/^#[\w-]{43}$/.test(link.hash) || link.search)
      throw new Error()
    history.replaceState(null, '', link.pathname)
    load(link.hash.slice(1), match[1])
  } catch {
    error('link')
  } finally {
    input.value = ''
  }
}
function openFragment(secret: string) {
  if (location.pathname.startsWith('/c/')) {
    if (secret) load(secret, location.pathname.slice(3))
    else {
      dispose()
      error('link')
    }
  }
}
function changed() {
  const fragment = location.hash.slice(1)
  history.replaceState(null, '', location.pathname)
  openFragment(fragment)
}
onMounted(() => {
  openFragment(props.takeSecret())
  window.addEventListener('hashchange', changed)
  window.addEventListener('pagehide', close)
})
onUnmounted(() => {
  dispose()
  window.removeEventListener('hashchange', changed)
  window.removeEventListener('pagehide', close)
})
</script>
<template>
  <header class="mast">
    <div class="wrap bar">
      <button class="brand" @click="close" :aria-label="t.home">
        <span class="brand-icon"><Eye :size="23" /></span>
        Witness
      </button>
      <div class="tools">
        <button class="quiet" :aria-label="t.help" @click="help?.showModal()">
          <CircleHelp :size="17" />{{ t.help }}
        </button>
        <div class="languages" role="group" :aria-label="t.language">
          <button
            v-for="(name, code) in languages"
            :key="code"
            :lang="code"
            :aria-label="name"
            :title="name"
            :aria-pressed="language === code"
            @click="selectLanguage(code)"
          >
            {{ code.toUpperCase() }}
          </button>
        </div>
        <button v-if="state !== 'landing'" class="bordered" :aria-label="t.close" @click="close">
          <X :size="16" />{{ t.close }}
        </button>
      </div>
    </div>
  </header>
  <main class="wrap">
    <section v-if="state === 'landing'" class="intro">
      <div>
        <div class="eyebrow"><LockKeyhole :size="15" /> {{ t.tagline }}</div>
        <h1>
          {{ t.headline }}<br />{{ t.subhead }} <em>{{ t.emphasis }}</em>
        </h1>
        <p>{{ t.intro }}</p>
        <label for="link">{{ t.linkLabel }}</label>
        <form @submit.prevent="paste" class="link-field" novalidate>
          <Link2 :size="20" />
          <input
            id="link"
            ref="field"
            :placeholder="t.placeholder"
            autocomplete="off"
            type="password"
            required
            :aria-invalid="!!failure"
            :aria-describedby="failure ? 'link-error' : undefined"
            spellcheck="false"
          />
          <button class="primary" type="submit">{{ t.open }} <ArrowRight :size="17" /></button>
        </form>
        <div id="link-error" role="alert" v-if="failure" class="failure">{{ notice }}</div>
        <button class="demo-link" @click="load('', '', true)">
          {{ t.example }} <ArrowUpRight :size="16" />
        </button>
      </div>
      <div class="art" aria-hidden="true">
        <div class="orbit"></div>
        <div class="orbit small"></div>
        <div class="sheet back"></div>
        <div class="sheet">
          <div class="mock-head">
            <span class="mock-logo"><MessagesSquare :size="17" /></span>{{ t.mock.chat }}
            <span class="dots">•••</span>
          </div>
          <div class="person">
            <span>{{ t.mock.name[0] }}</span>{{ t.mock.name }} <small>14:21</small>
          </div>
          <div class="mock-copy">{{ t.mock.text }}</div>
          <div class="revision">
            <History :size="15" />{{ t.mock.previous }} <s>{{ t.mock.price }}</s>
          </div>
          <div class="skeleton"></div>
          <div class="skeleton short"></div>
        </div>
        <div class="stamp">
          <span><ShieldCheck :size="26" /></span>
          <div>
            {{ t.mock.verified }}<small>{{ t.mock.count }}</small>
          </div>
        </div>
      </div>
    </section>
    <div v-if="state === 'landing'" class="privacy"><KeyRound :size="19" />{{ t.privacy }}</div>
    <section v-else-if="state !== 'open'" class="center card" aria-live="polite">
      <LoaderCircle v-if="state === 'loading'" class="spin" :size="32" /><TriangleAlert v-else :size="32" />
      <h2>{{ notice }}</h2>
      <button v-if="state === 'error'" class="primary" :disabled="delay > 0" @click="load('', '', demo)">
        {{ delay > 0 ? t.wait(delay) : t.retry }}
      </button>
    </section>
    <Journal v-else-if="archive" :archive="archive" :demo="demo" @reload="load('', '', demo)" />
  </main>
  <dialog ref="help" class="card">
    <div class="dialogtitle">
      <h2>{{ t.guide.title }}</h2>
      <button class="quiet" :aria-label="t.guide.close" @click="help?.close()"><X :size="20" /></button>
    </div>
    <p><FileClock />{{ t.guide.record }}</p>
    <p>{{ t.guide.groups }}</p>
    <p>
      <a :href="t.guide.path" target="_blank" rel="noopener noreferrer">{{ t.guide.upgrade }}</a>
    </p>
    <p><LockKeyhole />{{ t.guide.unlock }}</p>
    <p><Check />{{ t.guide.check }}</p>
    <p>{{ t.guide.access }}</p>
  </dialog>
</template>
