import { createRouter, createWebHistory, type RouteMeta, type RouteRecordRaw } from 'vue-router';
import { adminSections } from './sections';
import { refreshSession, session } from '../stores/session';

// Real views land here as they're built; everything else stays a stub.
const sectionComponents: Partial<Record<string, () => Promise<unknown>>> = {
  USR: () => import('../views/Users.vue'),
  PAY: () => import('../views/Payments.vue'),
  SUB: () => import('../views/Subscriptions.vue'),
  REF: () => import('../views/Referrals.vue'),
  CRD: () => import('../views/Credits.vue'),
  BRD: () => import('../views/Broadcast.vue'),
  LOG: () => import('../views/AuditLog.vue'),
  CFG: () => import('../views/Config.vue'),
  ABT: () => import('../views/About.vue'),
};

const routes: RouteRecordRaw[] = [
  { path: '/login', name: 'login', component: () => import('../views/Login.vue') },
  { path: '/mfa', name: 'mfa', component: () => import('../views/MfaChallenge.vue') },
  { path: '/change-password', name: 'change-password', component: () => import('../views/ChangePassword.vue') },
  { path: '/enroll-mfa', name: 'enroll-mfa', component: () => import('../views/EnrollMfa.vue') },
  { path: '/', redirect: '/users' },
  ...adminSections.map(
    (section): RouteRecordRaw => ({
      path: section.path,
      name: section.code,
      component: sectionComponents[section.code] ?? (() => import('../views/SectionStub.vue')),
      meta: section as RouteMeta,
    }),
  ),
  { path: '/:pathMatch(.*)*', name: 'not-found', component: () => import('../views/NotFound.vue') },
];

const router = createRouter({
  history: createWebHistory(),
  routes,
});

const authRoutes = new Set(['login', 'mfa', 'change-password', 'enroll-mfa']);

router.beforeEach(async (to) => {
  if (!session.ready) await refreshSession();
  const status = session.status;

  if (!status) return to.name === 'login' || to.name === 'mfa' ? true : { name: 'login' };
  if (status.mustChangePassword) return to.name === 'change-password' ? true : { name: 'change-password' };
  if (!status.mfaEnrolled) return to.name === 'enroll-mfa' ? true : { name: 'enroll-mfa' };
  if (authRoutes.has(String(to.name))) return { path: '/' };
  return true;
});

export default router;
