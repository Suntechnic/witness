<script setup lang="ts">
import { computed } from 'vue'
import { CornerUpLeft, History, Info, TriangleAlert } from '@lucide/vue'
import TextBody from './TextBody.vue'
import { clock, t } from './i18n.ts'
import type { MessageVersion } from './messages.ts'
import './avatars.css'

const props = defineProps<{
  versions: MessageVersion[]
  editCount: number
  joined?: boolean
  avatarColor?: number
  replySeq?: number
}>()
const expanded = defineModel<boolean>('expanded', { default: false })
const emit = defineEmits<{ jump: [seq: number] }>()
const last = computed(() => props.versions.at(-1)!.record)
const latest = computed(() => last.value.data)
</script>
<template>
  <article class="bubble message" :class="{ joined }" :data-seq="last.seq" tabindex="-1">
    <div v-if="!joined" class="msg-top author">
      <strong>{{ latest.author.name }}</strong>
      <small v-if="latest.author.username">@{{ latest.author.username }}</small>
      <small>ID {{ latest.author.id }}</small>
    </div>
    <div v-if="latest.replyToId" class="quote reply">
      <CornerUpLeft />
      <span v-if="replySeq">
        {{ replySeq > versions[0].record.seq ? t.replyLater : t.reply }}
        <button type="button" :aria-label="t.goToMessage(replySeq)" @click="emit('jump', replySeq)">
          #{{ replySeq }}
        </button>
      </span>
      <span v-else>{{ t.replyMissing }}</span>
    </div>
    <TextBody :data="latest" />
    <div v-if="versions[0].record.kind === 'edit'" class="missing warning">
      <TriangleAlert />{{ t.missing }}
    </div>
    <small v-if="latest.redacted">{{ t.redacted }}</small>
    <div class="msg-footer">
      <span v-if="avatarColor !== undefined" class="avatar" :data-color="avatarColor" aria-hidden="true">{{
        Array.from(latest.author.name)[0]
      }}</span>
      <button
        class="expand"
        :aria-label="editCount ? t.history + ' · ' + t.edits + ' ' + editCount : t.details"
        :title="editCount ? t.history : t.details"
        :aria-expanded="expanded"
        @click="expanded = !expanded"
      >
        <template v-if="editCount"><History />{{ editCount }}</template>
        <Info v-else />
      </button>
      <small>{{ clock(latest.sentAt * 1000) }}</small>
      <span class="seq">#{{ last.seq }}</span>
    </div>
    <div v-if="expanded" class="versions">
      <div v-for="v in versions" :key="v.record.seq" class="version">
        <b>{{ v.record.kind === 'edit' ? t.edit : t.original }} · {{ t.number }}{{ v.record.seq }}</b>
        <TextBody :data="v.record.data" />
        <small>{{ v.record.data.author.name }} · ID {{ v.record.data.author.id }}</small>
        <small>{{ t.telegramMessageId }} {{ v.record.data.messageId }}</small>
        <small v-if="v.record.data.replyToId">{{ t.telegramReplyId }} {{ v.record.data.replyToId }}</small>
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
        <slot name="version" :seq="v.record.seq" />
      </div>
    </div>
  </article>
</template>
