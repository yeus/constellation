<template>
  <div class="app-downloads">
    <a
      class="app-download app-download--release"
      :href="stableReleaseUrl"
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Get app, latest stable release"
    >
      <img
        :src="appIconUrl"
        class="app-download__icon app-download__icon--app"
        alt=""
        aria-hidden="true"
      />
      <span>Get app</span>
    </a>
    <a
      class="app-download"
      :href="stableAndroidApkUrl"
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Get Android app, latest stable version"
    >
      <svg
        class="app-download__icon app-download__icon--android"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path d="M5.5 15.2V10a6.5 6.5 0 0 1 13 0v5.2h-13Z" fill="currentColor" />
        <path
          d="m7.8 5-1.5-2.3M16.2 5l1.5-2.3"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
        />
        <circle cx="9.4" cy="10.4" r=".85" fill="var(--surface-strong)" />
        <circle cx="14.6" cy="10.4" r=".85" fill="var(--surface-strong)" />
      </svg>
      <span>Get Android app</span>
    </a>
  </div>
</template>

<script setup lang="ts">
import { stableAndroidApkUrl, stableReleaseUrl } from '../platform/appLinks.ts'

const appIconUrl = `${import.meta.env.BASE_URL}icon.svg`
</script>
