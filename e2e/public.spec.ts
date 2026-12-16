import { expect, test } from '@playwright/test';
import { latestEmailLink } from './helpers/mail';

const PASSWORD = 'E2e-Passw0rd-Long!';

test('public journey: sign up, verify email, sign in', async ({ page, request }) => {
  const id = Date.now().toString(36);
  const username = `e2e${id}`;
  const email = `e2e-${id}@auth-template.test`;

  await page.goto('/signup');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Email').fill(email);
  await page.getByPlaceholder('12+ characters').fill(PASSWORD);
  await page.getByRole('checkbox').check();
  // The test Turnstile key solves automatically and writes the token into the
  // widget's hidden input a moment after render; submitting earlier fails.
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            document.querySelector<HTMLInputElement>('input[name="cf-turnstile-response"]')?.value ?? '',
        ),
      { timeout: 15_000, intervals: [250, 500, 1000] },
    )
    .not.toBe('');
  await page.getByRole('button', { name: 'Create account' }).click();

  await expect(page).toHaveURL(/\/verify-email/, { timeout: 20_000 });
  await expect(page.getByRole('heading', { name: 'Confirm your email' })).toBeVisible();

  const verifyUrl = await latestEmailLink(request, email, /https?:\/\/[^"'\\\s]+\/verify-email\?[^"'\\\s]+/);
  await page.goto(verifyUrl);
  await expect(page.getByText('Your email is verified.')).toBeVisible({ timeout: 15_000 });

  await page.goto('/signin');
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            document.querySelector<HTMLInputElement>('input[name="cf-turnstile-response"]')?.value ?? '',
        ),
      { timeout: 15_000, intervals: [250, 500, 1000] },
    )
    .not.toBe('');
  await page.getByLabel('Username').fill(username);
  await page.getByPlaceholder('••••••••••••').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page).toHaveURL(/\/app/, { timeout: 20_000 });
  await expect(page.getByRole('heading', { name: new RegExp(`Welcome back, ${username}`) })).toBeVisible();
});
