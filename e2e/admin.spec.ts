import { expect, test, type Page } from '@playwright/test';
import { E2E_ADMIN_TOTP_SECRET, totp } from './helpers/codes';
import { ageAdminSessions, clearAdminTotpStep } from './helpers/db';

const ADMIN_USERNAME = process.env.E2E_ADMIN_USERNAME ?? 'e2e-admin';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? 'E2e-Admin-Passw0rd!';
const MEMBER_USERNAME = process.env.E2E_MEMBER_USERNAME ?? 'e2e-member';

test.beforeEach(async () => {
  await clearAdminTotpStep(ADMIN_USERNAME);
});

async function signIn(page: Page): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Username').fill(ADMIN_USERNAME);
  await page.getByLabel('Password').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page).toHaveURL(/\/mfa/, { timeout: 20_000 });
  await page.getByLabel('Code').fill(totp(E2E_ADMIN_TOTP_SECRET));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page).toHaveURL(/\/users/, { timeout: 20_000 });
}

test('admin journey: login, MFA, typed confirmation, step-up replay', async ({ page }) => {
  await signIn(page);

  await page.getByPlaceholder('Search username or email').fill(MEMBER_USERNAME);
  await page.getByRole('cell', { name: MEMBER_USERNAME, exact: true }).click();
  await expect(page.getByText('Emails')).toBeVisible();

  // Age the factor proof so the next mutation must clear the step-up dialog.
  await ageAdminSessions(20);

  await page.getByRole('button', { name: 'Reset MFA' }).click();
  const confirm = page.getByRole('dialog').filter({ hasText: `Reset MFA for ${MEMBER_USERNAME}?` });
  await expect(confirm).toBeVisible();
  await expect(confirm.getByRole('button', { name: 'Reset MFA' })).toBeDisabled();
  await confirm.getByLabel(/Type RESET to continue/i).fill('RESET');
  await expect(confirm.getByRole('button', { name: 'Reset MFA' })).toBeEnabled();
  await confirm.getByRole('button', { name: 'Reset MFA' }).click();

  const stepUp = page.getByRole('dialog').filter({ hasText: 'Re-verify identity' });
  await expect(stepUp).toBeVisible();
  await stepUp.getByLabel('Code').fill(totp(E2E_ADMIN_TOTP_SECRET, 30));
  await stepUp.getByRole('button', { name: 'Verify' }).click();
  await expect(stepUp).toBeHidden({ timeout: 15_000 });

  // The mutation replayed after step-up and was audit-logged.
  await page.goto('/audit-log');
  await page.getByPlaceholder('Filter by action').fill('admin.mfa_reset');
  await expect(page.getByRole('cell', { name: 'admin.mfa_reset' }).first()).toBeVisible({
    timeout: 15_000,
  });
});

test('broadcast: preview, typed SEND, schedule and cancel', async ({ page }) => {
  await signIn(page);
  await page.goto('/broadcast');

  const subject = `E2E broadcast ${Date.now()}`;
  await page.getByLabel('Subject').fill(subject);
  await page.getByLabel('Message').fill('Routine maintenance window tonight.');
  await page.getByLabel('Send time').selectOption('5');

  const sendButton = page.getByRole('button', { name: /^Send to \d+ users$/ });
  await expect(sendButton).toBeVisible({ timeout: 15_000 });
  await sendButton.click();

  const confirm = page.getByRole('dialog').filter({ hasText: 'Send broadcast' });
  await expect(confirm).toBeVisible();
  await confirm.getByLabel(/Type SEND to continue/i).fill('SEND');
  await confirm.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText(/Queued for/)).toBeVisible({ timeout: 15_000 });

  const row = page.getByRole('row').filter({ hasText: subject });
  await expect(row.getByText('scheduled')).toBeVisible();
  await row.getByRole('button', { name: 'Cancel', exact: true }).click();

  const cancel = page.getByRole('dialog').filter({ hasText: 'Cancel broadcast' });
  await cancel.getByLabel(/Type CANCEL to continue/i).fill('CANCEL');
  await cancel.getByRole('button', { name: 'Cancel broadcast' }).click();
  await expect(row.getByText('cancelled')).toBeVisible({ timeout: 15_000 });
});

test('about page: Give Back link opens Ko-fi', async ({ page }) => {
  await signIn(page);
  await page.goto('/about');

  await expect(page.getByRole('heading', { name: 'Auth Template', exact: true })).toBeVisible();
  const link = page.getByRole('link', { name: /Give Back/ });
  await expect(link).toHaveAttribute('href', 'https://ko-fi.com/krisstian');
  await expect(link).toHaveAttribute('target', '_blank');
});
