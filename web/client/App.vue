<script setup lang="ts">
import { version } from '../../package.json'
import { computed, ref, shallowRef, onMounted, onUnmounted, watchEffect } from 'vue'
import {
  ArrowRight,
  CircleHelp,
  Moon,
  Sun,
  FileClock,
  ShieldCheck,
  Link2,
  LockKeyhole,
  KeyRound,
  LoaderCircle,
  X,
  TriangleAlert,
  OctagonAlert,
  BriefcaseBusiness,
  Users,
  ArrowUpRight,
  BookOpen,
  History,
} from '@lucide/vue'
import type { Archive } from '../../shared/protocol.ts'
import Journal from './Journal.vue'
import { language, languages, selectLanguage, t, type ErrorCode } from './i18n.ts'

const props = defineProps<{ takeSecret: () => string }>()
const demoPath = '/c/-0'
const demoLink = demoPath + '#0'
const themeKey = 'witness.theme'
const dark = ref(false)
try {
  dark.value = localStorage.getItem(themeKey) === 'dark'
} catch {
  // При запрете хранилища начинаем со светлой темы.
}
watchEffect(() => {
  document.documentElement.dataset.theme = dark.value ? 'dark' : 'light'
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', dark.value ? '#17191B' : '#F5F3EF')
})
function toggleTheme() {
  dark.value = !dark.value
  try {
    localStorage.setItem(themeKey, dark.value ? 'dark' : 'light')
  } catch {
    // Выбор действует до закрытия страницы.
  }
}

const state = ref<'landing' | 'loading' | 'open' | 'error'>('landing')
const failure = ref<{ code: ErrorCode; seq?: number }>()
const critical = computed(() => failure.value?.code === 'broken' || failure.value?.code === 'challenge')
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
watchEffect(() => {
  document.title = demo.value && state.value === 'open' ? 'Witness · ' + t.value.demo : t.value.title
})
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
function openJournal(path: string, fragment: string) {
  if (path === demoPath && fragment === '0') {
    // В адресной строке можно оставить только публичную ссылку на пример.
    history.replaceState(null, '', demoLink)
    load('', '', true)
    return
  }
  const match = /^\/c\/(-[1-9]\d{0,15})$/.exec(path)
  if (!match || !/^[\w-]{43}$/.test(fragment)) {
    dispose()
    error('link')
    return
  }
  history.replaceState(null, '', path)
  load(fragment, match[1])
}
function paste() {
  const input = field.value!
  try {
    const link = new URL(input.value.trim())
    if (link.origin !== location.origin || link.search) throw new Error()
    openJournal(link.pathname, link.hash.slice(1))
  } catch {
    error('link')
  } finally {
    input.value = ''
  }
}
function openFragment(secret: string) {
  if (location.pathname.startsWith('/c/')) openJournal(location.pathname, secret)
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
        <span class="brand-icon" aria-hidden="true"></span>
        Witness
      </button>
      <div class="tools">
        <button class="help" :aria-label="t.help" :title="t.help" @click="help?.showModal()">
          <CircleHelp />{{ t.help }}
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
        <button
          class="icon-button theme"
          role="switch"
          :aria-label="t.darkTheme"
          :aria-checked="dark"
          :title="dark ? t.lightTheme : t.darkTheme"
          @click="toggleTheme"
        >
          <Sun v-if="dark" /><Moon v-else />
        </button>
        <button
          v-if="state !== 'landing'"
          class="bordered close"
          :aria-label="t.close"
          :title="t.close"
          @click="close"
        >
          <X />{{ t.close }}
        </button>
      </div>
    </div>
  </header>
  <main class="wrap">
    <section v-if="state === 'landing'" class="intro">
      <div>
        <div class="eyebrow"><LockKeyhole /> {{ t.tagline }}</div>
        <h1>
          {{ t.headline }}<br />{{ t.subhead }} <em>{{ t.emphasis }}</em>
        </h1>
        <p>{{ t.intro }}</p>
        <label for="link">{{ t.linkLabel }}</label>
        <form @submit.prevent="paste" class="link-field" novalidate>
          <div class="field" :class="{ invalid: failure }">
            <Link2 />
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
          </div>
          <button class="primary" type="submit">{{ t.open }} <ArrowRight /></button>
        </form>
        <div id="link-error" role="alert" v-if="failure" class="failure"><TriangleAlert />{{ notice }}</div>
        <a class="demo-link" :href="demoLink"> <BookOpen />{{ t.example }} <ArrowUpRight /> </a>
      </div>
      <div class="preview card" aria-hidden="true">
        <div class="preview-head">
          <span class="avatar"><BriefcaseBusiness /></span>
          <div>
            <strong>{{ t.mock.chat }}</strong>
            <small>{{ t.mock.count }}</small>
          </div>
          <span class="verified"><ShieldCheck />{{ t.mock.verified }}</span>
        </div>
        <div class="preview-feed">
          <div class="preview-row">
            <span class="avatar">{{ t.mock.name[0] }}</span>
            <div class="bubble">
              <strong>{{ t.mock.name }}</strong>
              <p class="body-text">{{ t.mock.text }}</p>
              <div class="revision">
                <History />{{ t.mock.previous }} <s>{{ t.mock.price }}</s>
                <small>14:21</small>
              </div>
            </div>
          </div>
          <div class="preview-row">
            <span class="avatar">{{ t.mock.replyName[0] }}</span>
            <div class="bubble">
              <strong>{{ t.mock.replyName }}</strong>
              <div class="quote">
                <b>{{ t.mock.name }}</b>
                {{ t.mock.text }}
              </div>
              <p class="body-text">{{ t.mock.reply }} <small>14:23</small></p>
            </div>
          </div>
        </div>
      </div>
    </section>
    <div v-if="state === 'landing'" class="privacy"><KeyRound />{{ t.privacy }}</div>
    <section v-else-if="state !== 'open'" class="center card" aria-live="polite">
      <LoaderCircle v-if="state === 'loading'" class="spin" />
      <OctagonAlert v-else-if="critical" class="critical" />
      <TriangleAlert v-else class="warning" />
      <h2 :class="state === 'error' && (critical ? 'critical' : 'warning')">{{ notice }}</h2>
      <button v-if="state === 'error'" class="primary" :disabled="delay > 0" @click="load('', '', demo)">
        {{ delay > 0 ? t.wait(delay) : t.retry }}
      </button>
    </section>
    <Journal v-else-if="archive" :archive="archive" :demo="demo" @reload="load('', '', demo)" />
    <footer class="release-version">Witness v{{ version }}</footer>
  </main>
  <dialog ref="help" class="card guide" aria-labelledby="help-title">
    <div class="dialogtitle">
      <h2 id="help-title">{{ t.guide.title }}</h2>
      <button class="icon-button" :aria-label="t.guide.close" @click="help?.close()"><X /></button>
    </div>
    <p><FileClock />{{ t.guide.record }}</p>
    <p>
      <Users />
      <span
        >{{ t.guide.groups }}
        <a :href="t.guide.path + (dark ? '#dark' : '')" target="_blank" rel="noopener noreferrer">{{
          t.guide.upgrade
        }}</a>
      </span>
    </p>
    <p><LockKeyhole />{{ t.guide.unlock }}</p>
    <p><ShieldCheck />{{ t.guide.check }}</p>
    <p><KeyRound />{{ t.guide.access }}</p>
  </dialog>
</template>
