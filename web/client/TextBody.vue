<script setup lang="ts">
import { computed } from 'vue'
import type { Content } from '../../shared/protocol.ts'
const props = defineProps<{ data: Content }>()
const parts = computed(() => {
  const { text, entities } = props.data
  const ends = Array.from(
    new Set([0, text.length, ...entities.flatMap((e) => [e.offset, e.offset + e.length])]),
  ).sort((a, b) => a - b)
  return ends.slice(1).map((end, i) => ({
    text: text.slice(ends[i], end),
    styles: entities
      .filter((e) => e.offset <= ends[i] && e.offset + e.length >= end)
      .map((e) => 'tg-' + e.type),
  }))
})
</script>
<template>
  <p class="body-text">
    <span
      v-for="(p, i) in parts"
      :key="i"
      :class="p.styles"
      :tabindex="p.styles.includes('tg-spoiler') ? 0 : undefined"
      >{{ p.text }}</span
    >
  </p>
</template>
