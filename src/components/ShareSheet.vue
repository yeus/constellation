<template>
  <!-- One root keeps v-show and fallthrough attributes working for nested dialogs. -->
  <div class="sheet-layer">
    <SheetShell
      title="Share your location"
      title-id="share-title"
      eyebrow="New share"
      sheet-class="share-sheet--create"
      :visible="!privacyOpen && !precisionHelpOpen && !nameHelpOpen"
      @close="emit('close')"
    >
      <p v-if="returnRecipientName" class="field-help">
        Sharing back to {{ returnRecipientName }}. Only this sender receives the private offer.
      </p>
      <div class="share-name">
        <div>
          <label for="share-name-input">Nickname shared on this link</label>
          <button
            ref="nameHelpButton"
            type="button"
            class="precision-help"
            aria-label="Explain shared nicknames"
            aria-haspopup="dialog"
            @click="nameHelpOpen = true"
          >
            <CircleHelpIcon aria-hidden="true" />
          </button>
        </div>
        <div class="share-name__input">
          <input
            id="share-name-input"
            aria-label="Name to share"
            type="text"
            maxlength="32"
            :value="draft.name"
            placeholder="Random nickname for this link"
            @input="emit('name', ($event.target as HTMLInputElement).value)"
          />
          <button
            type="button"
            class="icon-button"
            aria-label="Generate another name"
            title="Generate another name"
            @click="emit('regenerateName')"
          >
            <Dices aria-hidden="true" />
          </button>
        </div>
        <p class="field-help">
          A fresh nickname per link, shared with everyone who gains access to it.
        </p>
      </div>
      <fieldset>
        <legend>
          Precision
          <button
            ref="precisionHelpButton"
            type="button"
            class="precision-help"
            aria-label="Explain precision choices"
            aria-haspopup="dialog"
            @click="precisionHelpOpen = true"
          >
            <CircleHelpIcon aria-hidden="true" />
          </button>
        </legend>
        <div class="choice-grid choice-grid--three">
          <button
            type="button"
            class="choice"
            :class="{ 'choice--selected': draft.precision === 'exact' }"
            :aria-pressed="draft.precision === 'exact'"
            @click="emit('precision', 'exact')"
          >
            <LocateIcon aria-hidden="true" /><strong>Exact</strong>
            <span>No added blurring</span>
          </button>
          <button
            type="button"
            class="choice"
            :class="{ 'choice--selected': draft.precision === 'approximate' }"
            :aria-pressed="draft.precision === 'approximate'"
            @click="emit('precision', 'approximate')"
          >
            <RadiusIcon aria-hidden="true" /><strong>Neighbourhood</strong>
            <span>1 km radius</span>
          </button>
          <button
            type="button"
            class="choice"
            :class="{ 'choice--selected': draft.precision === 'very-coarse' }"
            :aria-pressed="draft.precision === 'very-coarse'"
            @click="emit('precision', 'very-coarse')"
          >
            <AreaIcon aria-hidden="true" /><strong>City</strong>
            <span>{{ VERY_COARSE_RADIUS_METERS / 1_000 }} km radius</span>
          </button>
        </div>
      </fieldset>

      <fieldset>
        <legend>Duration</legend>
        <div class="choice-grid choice-grid--three">
          <button
            v-for="option in durationOptions"
            :key="option.value"
            type="button"
            class="choice choice--compact"
            :class="{ 'choice--selected': draft.duration === option.value }"
            :aria-pressed="draft.duration === option.value"
            @click="emit('duration', option.value)"
          >
            <component
              :is="option.value === 'until-revoked' ? InfinityIcon : ClockIcon"
              aria-hidden="true"
            /><strong>{{ option.label }}</strong>
          </button>
        </div>
      </fieldset>

      <label v-if="draft.duration === 'until-revoked'" class="warning">
        <input
          type="checkbox"
          :checked="draft.untilRevokedAcknowledged"
          @change="emit('acknowledge', ($event.target as HTMLInputElement).checked)"
        />
        <span>I understand this link stays active until I stop it.</span>
      </label>

      <fieldset v-if="!returnRecipientName">
        <legend>How many viewers?</legend>
        <div class="viewer-options">
          <button
            v-for="option in viewerOptions"
            :key="option.label"
            type="button"
            class="viewer-option"
            :class="{
              'viewer-option--selected': draft.viewerCapacity === option.value,
            }"
            :aria-pressed="draft.viewerCapacity === option.value"
            @click="emit('viewers', option.value)"
          >
            <component
              :is="
                option.value === 1
                  ? PersonIcon
                  : option.value === 'unlimited'
                    ? InfinityIcon
                    : GroupIcon
              "
              aria-hidden="true"
            />{{ option.label }}
          </button>
        </div>
        <p class="field-help">
          This limits how many devices can use the link. Viewers cannot see each other.
        </p>
        <p v-if="draft.viewerCapacity !== 1" class="field-help" role="status">
          Anyone with this link and its secret code can start viewing without your approval
          {{
            draft.duration === 'until-revoked'
              ? 'until you stop sharing.'
              : 'until the link expires.'
          }}
        </p>
        <p v-if="draft.duration === 'until-revoked' && draft.viewerCapacity !== 1" class="warning">
          This link can be forwarded and has no expiry. New devices can join until you stop sharing.
        </p>
        <label v-if="draft.viewerCapacity === 1" class="warning">
          <input
            type="checkbox"
            :checked="draft.requireViewerApproval !== false"
            @change="emit('requireViewerApproval', ($event.target as HTMLInputElement).checked)"
          />
          <span
            >Approve the recipient device before sharing (recommended). Without approval, the first
            device opening the link gets access automatically and uses the only viewer slot.</span
          >
        </label>
      </fieldset>

      <p class="runtime-note">{{ runtimeNote }}</p>
      <button class="primary-action" type="button" :disabled="!canSubmit" @click="emit('submit')">
        {{ busy ? 'Creating link…' : 'Create location link' }}
      </button>
      <p v-if="error" class="warning" role="alert">{{ error }}</p>
      <p class="share-privacy-caption">
        <LockIcon aria-hidden="true" /> End-to-end encrypted. No central location storage.
      </p>
      <button
        ref="privacyButton"
        class="share-privacy-info"
        type="button"
        @click="privacyOpen = true"
      >
        More info
      </button>
    </SheetShell>
    <HelpDialog
      v-if="privacyOpen"
      title="Your location stays between devices"
      title-id="sharing-privacy-title"
      close-label="Close privacy information"
      @close="closePrivacy"
    >
      <p>
        Constellation sends location updates with <strong>end-to-end encryption</strong>. Only your
        device and the receiving devices can read them. Constellation keeps no location history on
        its servers.
      </p>
      <p>
        <strong>You choose what viewers receive:</strong> an approximate area, a very coarse area,
        or your device’s location accuracy—and how long sharing lasts.
      </p>
      <p>
        Devices connect directly when possible. When a relay helps forward the connection, it cannot
        read your encrypted location.
      </p>
      <p class="field-help">
        A receiver can still save or share what they receive. Stopping sharing prevents future
        updates.
      </p>
    </HelpDialog>
    <HelpDialog
      v-if="precisionHelpOpen"
      title="Precision choices"
      title-id="precision-help-title"
      close-label="Close precision help"
      @close="closePrecisionHelp"
    >
      <p>
        <strong>Exact</strong> shares the device-reported position and its uncertainty without added
        blurring. Device and permission accuracy still apply.
      </p>
      <p>
        <strong>Neighbourhood</strong> shares a stable approximate area with a default 1 km radius.
        It is a size label, not a named neighbourhood.
      </p>
      <p>
        <strong>City</strong> shares a stable city-sized approximate area with a minimum 20 km
        radius. It is a size label, not a named city.
      </p>
      <p class="field-help">
        Poor device accuracy can enlarge the disclosed uncertainty. Neither Neighbourhood nor City
        promises anonymity.
      </p>
    </HelpDialog>
    <HelpDialog
      v-if="nameHelpOpen"
      title="Private nicknames for sharing"
      title-id="nickname-help-title"
      close-label="Close nickname help"
      @close="closeNameHelp"
    >
      <p>
        Every new location link gets a fresh random nickname, independent of your device name and
        other links. You can edit it or roll another before creating the link.
      </p>
      <p>
        Everyone using <strong>the same link</strong> sees the same nickname. Different links get
        independent names, even when you share with the same person.
      </p>
      <p>
        Anyone granted access to the link can see this name; the initial nickname is not your
        phone's identity and is not proof of ownership. Verify unfamiliar devices using the
        four-letter comparison.
      </p>
    </HelpDialog>
  </div>
</template>

<script setup lang="ts">
import { ref, nextTick } from 'vue'
import {
  LucideDices as Dices,
  LucideRadius as RadiusIcon,
  LucideCircleDashed as AreaIcon,
  LucideCircleHelp as CircleHelpIcon,
  LucideLocateFixed as LocateIcon,
  LucideClock as ClockIcon,
  LucideInfinity as InfinityIcon,
  LucideUserRound as PersonIcon,
  LucideUsersRound as GroupIcon,
  LucideLockKeyhole as LockIcon,
} from '@lucide/vue'
import HelpDialog from './HelpDialog.vue'
import SheetShell from './SheetShell.vue'
import type { LocationPrecision, ShareDraft, ShareDuration, ViewerCapacity } from '../shareDraft.ts'
import { VERY_COARSE_RADIUS_METERS } from '../shareDraft.ts'

defineProps<{
  draft: ShareDraft
  canSubmit: boolean
  runtimeNote?: string
  returnRecipientName?: string
  busy?: boolean
  error?: string
}>()

const emit = defineEmits<{
  close: []
  submit: []
  precision: [value: LocationPrecision]
  duration: [value: ShareDuration]
  viewers: [value: ViewerCapacity]
  requireViewerApproval: [value: boolean]
  acknowledge: [value: boolean]
  name: [value: string]
  regenerateName: []
}>()

const privacyOpen = ref(false)
const privacyButton = ref<HTMLButtonElement>()
const precisionHelpOpen = ref(false)
const precisionHelpButton = ref<HTMLButtonElement>()
const nameHelpOpen = ref(false)
const nameHelpButton = ref<HTMLButtonElement>()
const closeNameHelp = async (): Promise<void> => {
  nameHelpOpen.value = false
  await nextTick()
  nameHelpButton.value?.focus()
}
const closePrecisionHelp = async (): Promise<void> => {
  precisionHelpOpen.value = false
  await nextTick()
  precisionHelpButton.value?.focus()
}
const closePrivacy = async (): Promise<void> => {
  privacyOpen.value = false
  await nextTick()
  privacyButton.value?.focus()
}

const durationOptions: readonly { label: string; value: ShareDuration }[] = [
  { label: '1 hour', value: '1h' },
  { label: '8 hours', value: '8h' },
  { label: 'Until stopped', value: 'until-revoked' },
]

const viewerOptions: readonly { label: string; value: ViewerCapacity }[] = [
  { label: '1', value: 1 },
  { label: '10', value: 10 },
  { label: '50', value: 50 },
  { label: 'No limit', value: 'unlimited' },
]
</script>

<style scoped>
.share-name {
  display: grid;
  gap: 0.45rem;
  margin-bottom: 1.3rem;
  font-size: 0.84rem;
  font-weight: 680;
}

.share-name__input {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.precision-help {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  /* A 40 px touch target around the compact circle; negative margins keep the layout. */
  width: 2.5rem;
  height: 2.5rem;
  position: relative;
  margin: -0.55rem -0.55rem -0.55rem -0.25rem;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--muted);
  vertical-align: middle;
  cursor: pointer;
}

.precision-help svg {
  box-sizing: content-box;
  width: 0.95rem;
  height: 0.95rem;
  padding: 0.2rem;
  border: 1px solid var(--border);
  border-radius: 50%;
  background: var(--control-fill);
}

.precision-help:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.share-name input {
  flex: 1;
  min-width: 0;
  min-height: 2.8rem;
  padding: 0 0.8rem;
  border: 1px solid var(--border);
  border-radius: 0.65rem;
  background: var(--control-fill);
  color: var(--text);
}
</style>

<style scoped>
.choice svg {
  width: 1.2rem;
  height: 1.2rem;
  color: var(--muted);
  margin-bottom: 0.25rem;
}
.choice--selected svg {
  color: var(--accent);
}
.viewer-option {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.3rem;
}
.viewer-option svg {
  width: 1.1rem;
  height: 1.1rem;
}
.choice--compact {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.3rem;
}
.choice--compact svg {
  margin: 0;
}
.share-privacy-caption {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.3rem;
  font-size: 0.72rem;
  font-weight: 400;
  color: var(--muted);
  margin: 0.65rem 0 0.25rem;
  text-align: center;
}
.share-privacy-caption svg {
  width: 0.9rem;
  height: 0.9rem;
  flex-shrink: 0;
}
.share-privacy-info {
  display: block;
  margin: 0 auto;
  padding: 0.4rem;
  border: 0;
  background: transparent;
  color: var(--muted);
  text-decoration: underline;
  font-size: 0.75rem;
  cursor: pointer;
}
</style>
