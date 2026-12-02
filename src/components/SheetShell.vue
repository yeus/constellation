<template>
  <div
    class="sheet-backdrop"
    :class="{ 'sheet-backdrop--nested': nested }"
    @click.self="closeFromBackdrop"
  >
    <section
      v-show="visible"
      ref="dialog"
      tabindex="-1"
      class="share-sheet"
      :class="sheetClass"
      role="dialog"
      aria-modal="true"
      :aria-labelledby="titleId"
      @keydown.esc.stop.prevent="requestClose"
      @keydown.tab="dialog && trapDialogFocus($event, dialog)"
      @scroll.passive="$emit('scroll', $event)"
    >
      <header class="sheet-header" :class="headerClass">
        <div>
          <p v-if="eyebrow" class="eyebrow">{{ eyebrow }}</p>
          <h2 :id="titleId">{{ title }}</h2>
        </div>
        <div class="sheet-header__actions">
          <slot name="actions" />
          <button
            class="icon-button"
            type="button"
            :aria-label="closeLabel"
            :disabled="busy"
            @click="requestClose"
          >
            <CloseIcon />
          </button>
        </div>
      </header>
      <slot />
    </section>
  </div>
</template>

<script setup lang="ts">
import CloseIcon from './icons/CloseIcon.vue'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { trapDialogFocus } from './dialogFocus.ts'

const props = withDefaults(
  defineProps<{
    title: string
    titleId: string
    eyebrow?: string
    sheetClass?: string
    headerClass?: string
    closeLabel?: string
    busy?: boolean
    nested?: boolean
    visible?: boolean
    closeOnBackdrop?: boolean
  }>(),
  {
    eyebrow: undefined,
    sheetClass: undefined,
    headerClass: undefined,
    closeLabel: 'Close',
    busy: false,
    nested: false,
    visible: true,
    closeOnBackdrop: true,
  },
)

const emit = defineEmits<{ close: []; scroll: [event: Event] }>()

const dialog = ref<HTMLElement>()
let previousFocus: HTMLElement | undefined

const requestClose = (): void => {
  if (props.busy) return
  emit('close')
}

// An ignored backdrop click must not leave focus on the page body, where Escape and the
// focus trap no longer reach the dialog.
const closeFromBackdrop = (): void => {
  if (props.closeOnBackdrop && !props.busy) emit('close')
  else dialog.value?.focus()
}

onMounted(() => {
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
  dialog.value?.focus()
})

onBeforeUnmount(() => {
  if (previousFocus?.isConnected) previousFocus.focus()
  else document.querySelector<HTMLButtonElement>('button[aria-label="Open menu"]')?.focus()
})
</script>
