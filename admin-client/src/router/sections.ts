export interface AdminSection {
  code: string;
  title: string;
  path: string;
  description: string;
}

declare module 'vue-router' {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- declaration merging needs an interface
  interface RouteMeta extends AdminSection {}
}

// Single source of truth for admin nav + routes. Mirrors server/src/routes/admin/management.ts.
export const adminSections: AdminSection[] = [
  {
    code: 'USR',
    title: 'Users',
    path: '/users',
    description: 'Accounts, MFA state, password resets, promote/demote, forced logout.',
  },
  {
    code: 'PAY',
    title: 'Payments',
    path: '/payments',
    description: 'Payment history, retries, refunds.',
  },
  {
    code: 'SUB',
    title: 'Subscriptions',
    path: '/subscriptions',
    description: 'Tier changes, pause, cancel, reactivate, comp subscriptions.',
  },
  {
    code: 'REF',
    title: 'Referrals',
    path: '/referrals',
    description: 'Referral ledger, void grants, program config (rewards, caps, stacking).',
  },
  {
    code: 'CRD',
    title: 'Credits',
    path: '/credits',
    description: 'Credit ledger — grant, revoke, comp-grant, comp-revoke.',
  },
  {
    code: 'BRD',
    title: 'Broadcast',
    path: '/broadcast',
    description: 'Send or schedule an email to all users.',
  },
  {
    code: 'LOG',
    title: 'Audit log',
    path: '/audit-log',
    description: 'Record of every admin mutation.',
  },
  {
    code: 'CFG',
    title: 'Config',
    path: '/config',
    description: 'Maintenance mode and data retention policy.',
  },
  {
    code: 'ABT',
    title: 'About',
    path: '/about',
    description: 'Template version, project details and ways to give back.',
  },
];
