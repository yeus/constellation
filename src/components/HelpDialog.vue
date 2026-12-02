<template>
  <SheetShell
    :title="title"
    :title-id="titleId"
    :close-label="closeLabel"
    sheet-class="help-dialog"
    nested
    @close="emit('close')"
  >
    <slot />
    <button class="primary-action" type="button" @click="emit('close')">Got it</button>
  </SheetShell>
</template>

<script setup lang="ts">
import SheetShell from './SheetShell.vue'

defineProps<{ title: string; titleId: string; closeLabel: string }>()
const emit = defineEmits<{ close: [] }>()
</script>
