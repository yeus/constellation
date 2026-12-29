<template>
  <span class="own-position-marker" aria-hidden="true">me</span>
</template>

<style scoped>
/* A solid double-ringed disc: same size as the outlined peer avatars, but clearly not one of them. */
.own-position-marker {
  display: inline-grid;
  width: 2.35rem;
  height: 2.35rem;
  flex: 0 0 auto;
  place-items: center;
  box-sizing: border-box;
  border: 2px solid var(--own-position-color);
  border-radius: 50%;
  background: var(--own-position-color);
  box-shadow: inset 0 0 0 1.5px #fff;
  color: var(--own-position-ink);
  font-size: 0.8rem;
  font-weight: 700;
  line-height: 1;
}
</style>
