import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router';
import { refreshSession, session } from '../stores/session';
import { loadStatus, status } from '../stores/status';

const routes: RouteRecordRaw[] = [
  { path: '/', name: 'landing', component: () => import('../views/Landing.vue') },
  {
    path: '/maintenance',
    name: 'maintenance',
    component: () => import('../views/Maintenance.vue'),
  },
  {
    path: '/signin',
    name: 'signin',
    component: () => import('../views/SignIn.vue'),
    meta: { guestOnly: true },
  },
  {
    path: '/signup',
    name: 'signup',
    component: () => import('../views/SignUp.vue'),
    meta: { guestOnly: true },
  },
  {
    path: '/forgot-password',
    name: 'forgot-password',
    component: () => import('../views/ForgotPassword.vue'),
    meta: { guestOnly: true },
  },
  {
    path: '/reset-password',
    name: 'reset-password',
    component: () => import('../views/ResetPassword.vue'),
  },
  { path: '/mfa', name: 'mfa', component: () => import('../views/MfaChallenge.vue') },
  {
    path: '/verify-email',
    name: 'verify-email',
    component: () => import('../views/VerifyEmail.vue'),
  },
  {
    path: '/app',
    component: () => import('../components/AppLayout.vue'),
    meta: { requiresAuth: true },
    children: [
      { path: '', name: 'home', component: () => import('../views/app/Home.vue') },
      { path: 'credits', name: 'credits', component: () => import('../views/app/Credits.vue') },
      {
        path: 'referrals',
        name: 'referrals',
        component: () => import('../views/app/Referrals.vue'),
      },
      { path: 'billing', name: 'billing', component: () => import('../views/app/Billing.vue') },
      { path: 'account', name: 'account', component: () => import('../views/app/Account.vue') },
    ],
  },
  {
    path: '/:pathMatch(.*)*',
    name: 'not-found',
    component: () => import('../views/NotFound.vue'),
  },
];

const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior(to, _from, saved) {
    if (to.hash) return { el: to.hash, behavior: 'smooth' };
    return saved ?? { top: 0 };
  },
});

router.beforeEach(async (to) => {
  if (!session.ready) {
    await refreshSession().catch(() => {
      session.ready = true;
    });
  }

  // Maintenance gate. `loadStatus` serves the cached answer for ~30s, so this
  // costs one request per window rather than one per navigation. The redirect
  // targets only `maintenance` (and never `signin`), so it cannot loop.
  await loadStatus();
  if (status.maintenance && to.name !== 'maintenance' && to.name !== 'signin') {
    return { name: 'maintenance' };
  }
  if (!status.maintenance && to.name === 'maintenance') {
    return { name: 'landing' };
  }

  if (to.meta.requiresAuth && !session.user) {
    return { name: 'signin', query: { next: to.fullPath } };
  }
  if (to.meta.guestOnly && session.user) {
    return { name: 'home' };
  }
  return true;
});

export default router;
