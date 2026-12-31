<script setup lang="ts">
import { computed, ref } from 'vue'
import { MessageSquare } from '@lucide/vue'
import type { Content } from '../../shared/protocol.ts'
import JournalMessage from './JournalMessage.vue'
import { t } from './i18n.ts'
import { assignAvatarColors, focusMessage, type MessageVersion } from './messages.ts'

const feed = ref<HTMLElement>()

// Короткий вымышленный диалог без ключа, хэшей и загрузки журнала.
function version(seq: number, data: Content): MessageVersion {
  const receivedAt = (data.editedAt ?? data.sentAt) * 1000 + 300
  return { record: { seq, data, receivedAt, kind: data.editedAt === null ? 'message' : 'edit' } }
}

const messages = computed(() => {
  const sample = t.value.preview
  const sentAt = Date.UTC(2026, 11, 15, 14, 21, 12) / 1000
  const original: Content = {
    author: { name: sample.name, id: '123456789', username: null },
    messageId: '41',
    replyToId: null,
    threadId: null,
    text: sample.original,
    entities: [],
    redacted: false,
    sentAt,
    editedAt: null,
  }
  const edit = { ...original, text: sample.text, editedAt: sentAt + 35 }
  const reply: Content = {
    ...original,
    author: { name: sample.replyName, id: '234567890', username: null },
    messageId: '42',
    replyToId: original.messageId,
    text: sample.reply,
    sentAt: sentAt + 98,
  }
  const question = [version(2, original), version(3, edit)]
  const answer = version(4, reply)
  const colors = assignAvatarColors([...question, answer])
  return [
    { versions: question, editCount: 1, avatarColor: colors.get(original.author.id) },
    { versions: [answer], editCount: 0, avatarColor: colors.get(reply.author.id), replySeq: 3 },
  ]
})
</script>
<template>
  <section class="preview card" aria-labelledby="preview-title">
    <div class="preview-head">
      <span class="avatar" aria-hidden="true"><MessageSquare /></span>
      <div>
        <h2 id="preview-title">{{ t.preview.title }}</h2>
        <small>{{ t.preview.hint }}</small>
      </div>
    </div>
    <div class="preview-feed" ref="feed">
      <JournalMessage
        v-for="message in messages"
        :key="message.versions[0].record.seq"
        v-bind="message"
        @jump="focusMessage(feed, $event)"
      />
    </div>
  </section>
</template>
