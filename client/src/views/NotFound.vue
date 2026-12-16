<script setup lang="ts">
import SiteHeader from '../components/SiteHeader.vue';
</script>

<template>
  <div>
    <SiteHeader />
    <section class="wrap" style="padding: 80px 0">
      <p class="kicker">404</p>
      <h1 class="display" style="font-size: clamp(calc(40px * var(--text-scale, 1)), 6vw, calc(72px * var(--text-scale, 1))); margin: 12px 0">
        That page<br />isn't <span class="accent">here</span>.
      </h1>
      <p class="hero-sub">
        The link may be old, or the page may have moved. Head back to the home page.
      </p>
      <div class="hero-actions" style="margin-top: 24px">
        <RouterLink class="btn btn-red" to="/">Back to home</RouterLink>
        <RouterLink class="btn btn-ghost" to="/signin">Sign in</RouterLink>
      </div>
    </section>
  </div>
</template>
