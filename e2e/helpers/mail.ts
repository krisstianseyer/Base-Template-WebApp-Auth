import type { APIRequestContext } from '@playwright/test';

/** Returns the newest message for `address` and the first URL matching `pattern`. */
export async function latestEmailLink(
  request: APIRequestContext,
  address: string,
  pattern: RegExp,
): Promise<string> {
  const base = process.env.E2E_MAILPIT_URL ?? 'http://localhost:16040';
  for (let attempt = 0; attempt < 20; attempt++) {
    const list = await request.get(`${base}/api/v1/messages?limit=25`);
    const payload = (await list.json()) as {
      messages?: { ID: string; To?: { Address: string }[] }[];
    };
    const match = payload.messages?.find((m) =>
      m.To?.some((to) => to.Address.toLowerCase() === address.toLowerCase()),
    );
    if (match) {
      const detail = await request.get(`${base}/api/v1/message/${match.ID}`);
      const body = await detail.text();
      const found = body.match(pattern);
      if (found) return found[0].replace(/\\u0026/g, '&').replace(/&amp;/g, '&');
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`No email with a matching link arrived for ${address}`);
}
