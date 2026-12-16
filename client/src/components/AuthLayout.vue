<script setup lang="ts">
defineProps<{
  title: string;
  subtitle?: string;
}>();
</script>

<template>
  <div class="auth-page">
    <div class="auth-split">
      <aside class="auth-aside">
        <RouterLink class="brand" to="/">
          <span class="hex">AT</span>
          <span class="brand-name"><strong>AUTH</strong></span>
        </RouterLink>

        <div class="auth-board">
          <div class="auth-board-head">
            <span>Account security</span>
            <span class="wk">Live</span>
          </div>
          <div class="auth-board-row"><span>Password</span><b>Argon2id</b></div>
          <div class="auth-board-row is-you"><span>Two-step sign-in</span><b>On</b></div>
          <div class="auth-board-row"><span>Passkeys</span><b>Ready</b></div>
        </div>

        <blockquote>One account, <span class="accent">strong security</span>, everywhere.</blockquote>
        <p class="who"><b>Auth Template</b> · accounts, billing, referrals</p>
      </aside>

      <div class="auth-main">
        <div class="auth-form">
          <h1>{{ title }}</h1>
          <p v-if="subtitle" class="sub">{{ subtitle }}</p>
          <slot />
          <div v-if="$slots.footer" class="auth-foot">
            <slot name="footer" />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
