<script setup lang="ts">
import { computed } from 'vue'
import type { Content, Entity } from '../../shared/protocol.ts'
const props = defineProps<{ data: Content }>()
type Part = { text: string; styles: string[] }

const blocks = computed(() => {
  const { text, entities } = props.data
  const ends = Array.from(
    new Set([0, text.length, ...entities.flatMap((e) => [e.offset, e.offset + e.length])]),
  ).sort((a, b) => a - b)
  // Одна цитата может включать несколько фрагментов с разным начертанием.
  const result: { quote?: Entity; parts: Part[] }[] = []
  for (let i = 1; i < ends.length; i++) {
    const start = ends[i - 1],
      end = ends[i]
    const active = entities.filter((e) => e.offset <= start && e.offset + e.length >= end)
    const quote = active.find((e) => e.type === 'blockquote' || e.type === 'expandable_blockquote')
    if (!result.length || result.at(-1)?.quote !== quote) result.push({ quote, parts: [] })
    result.at(-1)!.parts.push({
      text: text.slice(start, end),
      styles: active.filter((e) => e !== quote).map((e) => 'tg-' + e.type),
    })
  }
  return result
})
</script>
<template>
  <p class="body-text">
    <span v-for="(block, index) in blocks" :key="index" :class="{ quote: block.quote }">
      <span
        v-for="(p, i) in block.parts"
        :key="i"
        :class="p.styles"
        :tabindex="p.styles.includes('tg-spoiler') ? 0 : undefined"
        >{{ p.text }}</span
      >
    </span>
  </p>
</template>
