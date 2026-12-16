<script setup lang="ts">
import { computed } from 'vue';
import { RouterLink } from 'vue-router';
import { useAsync } from '@auth-template/shared/vue';
import type { PlanSummary } from '@auth-template/shared';
import SiteHeader from '../components/SiteHeader.vue';
import { api } from '../lib/api';
import { formatMoney, formatPrice } from '../lib/format';
import { session } from '../stores/session';

// Public landing page. Marketing copy lives here; plan prices and names come
// from the billing catalogue so an admin change shows up without a deploy.
const features = [
  {
    title: 'Username-first accounts',
    body: 'Argon2id password hashing, session rotation, lockouts and breached-password checks.',
    icon: ['M12 3l7 4v5c0 5-3 7.5-7 9-4-1.5-7-4-7-9V7Z', 'm9 12 2 2 4-4'],
  },
  {
    title: 'Multi-email identities',
    body: 'Add, verify and promote email addresses without creating a second account.',
    icon: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z', 'M22 21v-2a4 4 0 0 0-3-3.9'],
  },
  {
    title: 'MFA that fits',
    body: 'TOTP, passkeys, email OTP and recovery codes, with step-up for sensitive actions.',
    icon: ['M3 11h18v10H3z', 'M8 11V7a4 4 0 0 1 8 0v4', 'M12 15v2'],
  },
  {
    title: 'Stripe billing',
    body: 'Checkout, subscriptions, invoices and idempotent webhooks wired to a plan catalogue.',
    icon: ['M2 6h20v13H2z', 'M2 11h20', 'M6 15h4'],
  },
  {
    title: 'Referrals and credits',
    body: 'Attribution, hold periods, caps and a ledger your admin team can audit.',
    icon: ['M4 7h16M4 12h16M4 17h10', 'M17 14l2 2 4-4'],
  },
  {
    title: 'Isolated admin',
    body: 'Host-guarded console with typed confirmations, an audit log and full CLI parity.',
    icon: ['M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6'],
  },
];

const security = [
  { rank: 1, control: 'Password', state: 'Argon2id' },
  { rank: 2, control: 'Two-step sign-in', state: 'On' },
  { rank: 3, control: 'Passkeys', state: 'Ready' },
  { rank: 4, control: 'Recovery codes', state: '8 left' },
  { rank: 5, control: 'Verified email', state: 'Confirmed' },
];

const invoices = [
  { rank: 1, item: 'Invoice #1042', amount: '$10.00', status: 'Paid' },
  { rank: 2, item: 'Invoice #1017', amount: '$10.00', status: 'Paid' },
  { rank: 3, item: 'Invoice #0993', amount: '$20.00', status: 'Paid' },
];

// Marketing bullets are ours; names and prices come from the billing catalogue.
const PLAN_COPY: Record<string, { desc: string; features: string[]; cta: string }> = {
  free: {
    desc: 'For evaluating the template and small projects.',
    features: [
      '1 project',
      '1 seat',
      'Core auth flows',
      'Email verification',
      'Community support',
    ],
    cta: 'Get started',
  },
  pro: {
    desc: 'For teams shipping a production product.',
    features: [
      '10 projects',
      '5 seats',
      'TOTP, passkeys and email OTP',
      'Stripe subscriptions',
      'Referral and credit ledger',
      'Priority support',
    ],
    cta: 'Choose Pro',
  },
  business: {
    desc: 'For organizations that need more room.',
    features: [
      '100 projects',
      '50 seats',
      'Everything in Pro',
      'Audit log and admin console',
      'Dedicated support',
    ],
    cta: 'Choose Business',
  },
};

const PLANS_ORDER = ['free', 'pro', 'business'] as const;

const plansData = useAsync(() => api.get<{ plans: PlanSummary[] }>('/billing/plans'));
const program = useAsync(
  () =>
    api.get<{ program: { creditAmountCents: number; holdDays: number } }>('/referrals/program'),
);

const plans = computed(() => {
  const catalogue = plansData.data.value?.plans ?? [];
  return PLANS_ORDER.map((code) => {
    const plan = catalogue.find((p) => p.code === code);
    const copy = PLAN_COPY[code]!;
    return {
      code,
      tier: plan?.name ?? code.charAt(0).toUpperCase() + code.slice(1),
      price: plan ? (plan.priceCents === null ? 'Free' : formatPrice(plan.priceCents)) : '—',
      suffix: code === 'free' ? 'forever' : '/ month',
      desc: copy.desc,
      features: copy.features,
      cta: copy.cta,
      featured: code === 'pro',
    };
  });
});

const referralNote = computed(() => {
  const amount = program.data.value?.program.creditAmountCents;
  if (!amount) return '';
  return `Invite a friend: earn ${formatMoney(amount)} in credit when they subscribe.`;
});

interface FooterLink {
  label: string;
  to?: string;
  href?: string;
}

const footer: { head: string; links: FooterLink[] }[] = [
  {
    head: 'Product',
    links: [
      { label: 'Features', to: '/#features' },
      { label: 'Screenshots', to: '/#screenshots' },
      { label: 'Pricing', to: '/#pricing' },
    ],
  },
  {
    head: 'Account',
    links: [
      { label: 'Sign in', to: '/signin' },
      { label: 'Create account', to: '/signup' },
      { label: 'Billing', to: '/app/billing' },
    ],
  },
  {
    head: 'Project',
    links: [
      {
        label: 'GitHub repository',
        href: 'https://github.com/krisstianseyer/Base-Template-WebApp-Auth',
      },
      {
        label: 'Security policy',
        href: 'https://github.com/krisstianseyer/Base-Template-WebApp-Auth/blob/master/SECURITY.md',
      },
      {
        label: 'Report an issue',
        href: 'https://github.com/krisstianseyer/Base-Template-WebApp-Auth/issues',
      },
    ],
  },
];
</script>

<template>
  <div>
    <SiteHeader />

    <section class="hero">
      <div class="wrap">
        <div>
          <h1 class="display">
            Start<br />
            secure.<br />
            <span class="accent">Ship</span><br />
            faster.
          </h1>
          <p class="hero-sub">
            Auth Template is a production-minded starting point for account-based web apps:
            username sign-in, verified email, multi-factor auth, Stripe subscriptions, referrals
            and an isolated admin console — already wired end to end.
          </p>
          <div class="hero-actions">
            <RouterLink class="btn btn-red" to="/signup">
              Start for free
              <svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="m9 5 7 7-7 7" /></svg>
            </RouterLink>
            <a class="btn btn-ghost" href="#screenshots">See the app</a>
          </div>

          <div class="hero-stats">
            <div class="stat"><b>4</b><span>Two-step methods</span></div>
            <div class="stat"><b>3</b><span>Billing tiers</span></div>
            <div class="stat"><b>MIT</b><span>Open source</span></div>
          </div>
        </div>

        <figure class="hero-card">
          <div class="hero-card-head">
            <span class="live-dot"></span>
            <span class="t">Account security</span>
            <span class="w">Live</span>
          </div>
          <h3>Your account</h3>
          <table class="mini-table">
            <thead>
              <tr><th>#</th><th>Control</th><th style="text-align: right">State</th></tr>
            </thead>
            <tbody>
              <tr v-for="row in security" :key="row.rank" :class="{ leader: row.rank === 1 }">
                <td class="rank">{{ row.rank }}</td>
                <td>{{ row.control }}</td>
                <td class="pts">{{ row.state }}</td>
              </tr>
            </tbody>
          </table>
          <div class="hero-card-foot">
            <span class="t">Included: Stripe webhooks, jobs and a CLI</span>
            <span class="when">wired</span>
          </div>
        </figure>
      </div>
    </section>

    <section id="features" class="features">
      <div class="wrap">
        <div class="section-head">
          <div>
            <span class="kicker">Features</span>
            <h2 class="display">Built for<br /><span class="accent">real</span> apps</h2>
          </div>
          <p>Everything an account-based product needs — auth, billing, referrals and an admin console — without stitching together fragile pieces.</p>
        </div>

        <div class="feature-grid">
          <article v-for="feature in features" :key="feature.title" class="feature">
            <div class="feature-icon">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                <path v-for="d in feature.icon" :key="d" :d="d" />
              </svg>
            </div>
            <h3>{{ feature.title }}</h3>
            <p>{{ feature.body }}</p>
          </article>
        </div>
      </div>
    </section>

    <section id="screenshots" class="shots">
      <div class="wrap">
        <div class="shots-head">
          <div>
            <span class="kicker">Screenshots</span>
            <h2 class="display">See it in<br /><span class="accent">action</span></h2>
          </div>
        </div>

        <figure class="browser">
          <div class="browser-bar"><i></i><i></i><i></i><span class="url">app.example.com</span></div>
          <div class="shot-app">
            <div class="shot-rail">
              <span class="hex">AT</span>
              <span class="rail-btn is-active" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M3 10.5 12 3l9 7.5V21H3Z" /></svg>
              </span>
              <span class="rail-btn" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="9" cy="8" r="3.2" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 5.5a3 3 0 0 1 0 5.6M18 20a6 6 0 0 0-2-4.5" /></svg>
              </span>
              <span class="rail-btn" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" /></svg>
              </span>
            </div>
            <div class="shot-main">
              <div class="shot-top">
                <span class="wordmark">AUTH TEMPLATE</span>
                <span class="plan-state">Pro plan · Active</span>
                <span class="avatar">JD</span>
              </div>
              <div class="shot-body">
                <div class="shot-kicker">Billing overview</div>
                <div class="shot-title-row">
                  <h4 class="shot-title">Pro subscription — monthly</h4>
                  <span class="badge-live">Active</span>
                </div>
                <table class="shot-table">
                  <thead>
                    <tr><th>#</th><th>Invoice</th><th style="text-align: right">Amount</th><th style="text-align: right">Status</th></tr>
                  </thead>
                  <tbody>
                    <tr v-for="row in invoices" :key="row.rank" :class="{ leader: row.rank === 1 }">
                      <td class="rank">{{ row.rank }}</td>
                      <td>{{ row.item }}</td>
                      <td class="num">{{ row.amount }}</td>
                      <td class="delta up">{{ row.status }}</td>
                    </tr>
                  </tbody>
                </table>
                <div class="shot-next">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" stroke-width="1.8"><path d="m13 2-9 12h7l-1 8 9-12h-7l1-8Z" /></svg>
                  <div>
                    <div class="lbl">Next invoice</div>
                    <div class="evt">Pro plan renewal</div>
                  </div>
                  <span class="when">in 12 days</span>
                </div>
              </div>
            </div>
          </div>
        </figure>

        <div class="shot-caption">
          <strong>Customer account</strong>
          <span>Plan, invoices and credit at a glance — the same data the admin console uses.</span>
        </div>

        <ol class="shot-tabs">
          <li class="is-active"><b>01</b><span>Account dashboard</span></li>
          <li><b>02</b><span>Billing and invoices</span></li>
          <li><b>03</b><span>Security and MFA</span></li>
          <li><b>04</b><span>Admin console</span></li>
        </ol>
      </div>
    </section>

    <section id="pricing" class="pricing">
      <div class="wrap">
        <div class="section-head">
          <div>
            <span class="kicker">Pricing</span>
            <h2 class="display">Choose your<br /><span class="accent">plan</span></h2>
          </div>
          <p>Clear pricing. Change or cancel at any time — prices come from the admin catalogue.</p>
        </div>

        <div class="plans">
          <article v-for="plan in plans" :key="plan.code" class="plan" :class="{ 'is-featured': plan.featured }">
            <span v-if="plan.featured" class="plan-tag">Most popular</span>
            <span class="plan-tier">{{ plan.tier }}</span>
            <div class="plan-price-row">
              <span class="plan-price">{{ plan.price }}</span>
              <span class="plan-suffix">{{ plan.suffix }}</span>
            </div>
            <p class="plan-desc">{{ plan.desc }}</p>
            <div class="plan-hr"></div>
            <ul>
              <li v-for="line in plan.features" :key="line">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="m4 12 5 5L20 6" /></svg>
                {{ line }}
              </li>
            </ul>
            <RouterLink
              class="btn"
              :class="plan.featured ? 'btn-red' : 'btn-ghost'"
              :to="session.user ? '/app/billing' : '/signup'"
            >{{ plan.cta }}</RouterLink>
          </article>
        </div>

        <p v-if="plansData.error.value" class="plans-note form-error">
          Prices could not be loaded right now. Try again in a moment.
        </p>
        <p v-if="referralNote" class="plans-note">{{ referralNote }}</p>
        <p class="plans-note">Prices in USD.</p>
      </div>
    </section>

    <section class="cta-band">
      <div class="wrap">
        <div>
          <h2 class="display">Ready to build on a solid base?</h2>
          <p>Join today. No credit card required.</p>
        </div>
        <RouterLink class="btn" to="/signup">
          Sign up free
          <svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="m9 5 7 7-7 7" /></svg>
        </RouterLink>
      </div>
    </section>

    <footer class="site-footer">
      <div class="wrap">
        <div class="footer-grid">
          <div class="footer-brand">
            <RouterLink class="brand" to="/">
              <span class="hex">AT</span>
              <span class="brand-name"><strong>AUTH</strong></span>
            </RouterLink>
            <p>A reusable base for account-based web apps: authentication, billing, referrals and admin operations.</p>
          </div>

          <div v-for="column in footer" :key="column.head" class="footer-col">
            <h4>{{ column.head }}</h4>
            <ul>
              <li v-for="link in column.links" :key="link.label">
                <RouterLink v-if="link.to" :to="link.to">{{ link.label }}</RouterLink>
                <a v-else :href="link.href" target="_blank" rel="noopener noreferrer">{{ link.label }}</a>
              </li>
            </ul>
          </div>
        </div>

        <div class="footer-bottom">
          <span>© 2026 Auth Template. Released under the MIT License.</span>
          <span>Built with Vue, Fastify, Drizzle and Stripe.</span>
        </div>
      </div>
    </footer>
  </div>
</template>
