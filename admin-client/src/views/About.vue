<template>
  <section class="mx-auto max-w-3xl">
    <p class="font-mono text-xs tracking-widest text-amber-text uppercase">About</p>
    <h1 class="mt-2 font-mono text-2xl font-semibold tracking-tight text-text">Auth Template</h1>
    <p class="mt-3 text-sm leading-relaxed text-text-muted">
      A reusable, security-first base for account-based web apps: username sign-in, multi-email
      accounts, MFA, Stripe billing, referrals and an isolated admin console.
    </p>

    <dl
      class="mt-8 grid gap-px overflow-hidden rounded border border-border bg-border sm:grid-cols-2"
    >
      <div class="bg-panel px-5 py-4">
        <dt class="font-mono text-xs tracking-widest text-text-muted uppercase">Version</dt>
        <dd class="mt-1 font-mono text-lg text-text">1.0.1</dd>
      </div>
      <div class="bg-panel px-5 py-4">
        <dt class="font-mono text-xs tracking-widest text-text-muted uppercase">License</dt>
        <dd class="mt-1 font-mono text-lg text-text">MIT</dd>
      </div>
      <div class="bg-panel px-5 py-4">
        <dt class="font-mono text-xs tracking-widest text-text-muted uppercase">Backend</dt>
        <dd class="mt-1 font-mono text-lg text-text">Fastify + Drizzle</dd>
      </div>
      <div class="bg-panel px-5 py-4">
        <dt class="font-mono text-xs tracking-widest text-text-muted uppercase">Frontend</dt>
        <dd class="mt-1 font-mono text-lg text-text">Vue 3 + Vite</dd>
      </div>
    </dl>

    <div class="mt-8 rounded border border-border bg-panel px-5 py-4 text-sm leading-relaxed text-text-muted">
      <p class="font-mono text-xs tracking-widest text-text-muted uppercase">Documentation</p>
      <p class="mt-2">
        Security notes, auth flows, referral design, admin isolation and deployment guides live in
        the repository docs.
      </p>
    </div>

    <footer class="mt-12 border-t border-border pt-6">
      <a
        href="https://ko-fi.com/krisstian"
        target="_blank"
        rel="noopener noreferrer"
        class="inline-flex items-center gap-2 font-mono text-sm text-text-muted underline-offset-4 transition-colors hover:text-text hover:underline"
      >
        ❤️ Give Back
      </a>
    </footer>
  </section>
</template>
