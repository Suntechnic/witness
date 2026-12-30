import { createApp } from 'vue'
import App from './App.vue'
import { initLanguage } from './i18n.ts'
import '@fontsource-variable/manrope'
import './style.css'

let fragment = location.hash.slice(1)
const requested = location.pathname === '/' ? new URLSearchParams(location.search).get('lang') : null
history.replaceState(null, '', location.pathname)
initLanguage(requested)
createApp(App, {
  takeSecret: () => {
    const value = fragment
    fragment = ''
    return value
  },
}).mount('#app')
