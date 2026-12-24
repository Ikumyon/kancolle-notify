export interface ProviderSendResult {
  ok: boolean;
  permanent?: boolean;
  uncertain?: boolean;
  retryAfterMs?: number;
  error?: string;
  messageId?: string;
}

const DISCORD_WEBHOOK_RE = /^https:\/\/discord\.com\/api\/webhooks\/\d+\/[A-Za-z0-9._-]+$/;

export function isValidDiscordWebhookUrl(url?: string): url is string {
  if (!url) return false;
  if (!DISCORD_WEBHOOK_RE.test(url)) return false;
  try {
    const parsed = new URL(url);
    return !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export async function sendDiscordWebhook(
  webhookUrl: string,
  payload: unknown,
): Promise<ProviderSendResult> {
  try {
    const res = await fetch(webhookUrl, {
      redirect: 'error',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.status === 200 || res.status === 204) {
      return { ok: true };
    }
    const permanent = res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404;
    let retryAfterMs: number | undefined;
    if (res.status === 429) {
      const header = res.headers.get('Retry-After');
      if (header && !Number.isNaN(Number(header))) {
        retryAfterMs = Math.ceil(Number(header) * 1000);
      }
      try {
        const json = (await res.json()) as { retry_after?: number };
        if (typeof json.retry_after === 'number') {
          retryAfterMs = Math.ceil(json.retry_after * 1000);
        }
      } catch {
        // ignore body parse error
      }
    }
    return {
      ok: false,
      permanent,
      retryAfterMs,
      error: `Discord HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      permanent: false,
      uncertain: true,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function sendDiscordTest(webhookUrl: string): Promise<ProviderSendResult> {
  return sendDiscordWebhook(webhookUrl, {
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: 'テスト通知',
        description: '艦これ通知の Discord Webhook テスト送信に成功しました。',
        color: 0x3498db,
      },
    ],
  });
}
