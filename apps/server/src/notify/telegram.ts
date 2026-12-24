import type { Env } from '../env.ts';
import type { ProviderSendResult } from './discord.ts';

export function isTelegramConfigured(
  env: Env,
): env is Env & { TELEGRAM_BOT_TOKEN: string; TELEGRAM_CHAT_ID: string } {
  return Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID);
}

export async function sendTelegramHtml(
  botToken: string,
  chatId: string,
  htmlText: string,
): Promise<ProviderSendResult> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      redirect: 'error',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: htmlText,
        parse_mode: 'HTML',
      }),
    });
    const body = (await res.json().catch(() => null)) as {
      ok?: boolean;
      result?: { message_id?: number };
      description?: string;
      error_code?: number;
      parameters?: { retry_after?: number };
    } | null;

    if (res.ok && body?.ok) {
      return {
        ok: true,
        messageId: body.result?.message_id !== undefined ? String(body.result.message_id) : 'ok',
      };
    }

    const code = body?.error_code ?? res.status;
    const permanent = code === 400 || code === 401 || code === 403 || code === 404;
    const retryAfterMs =
      typeof body?.parameters?.retry_after === 'number'
        ? body.parameters.retry_after * 1000
        : undefined;

    return {
      ok: false,
      permanent,
      uncertain: res.ok && !body,
      retryAfterMs,
      error: `HTTP ${res.status}: ${body?.description ?? '不明'} (エラーコード: ${code})`,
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

export async function sendTelegramTest(
  botToken: string,
  chatId: string,
): Promise<ProviderSendResult> {
  return sendTelegramHtml(
    botToken,
    chatId,
    '<b>【テスト通知】</b>\n艦これ通知の能動的API送信テストに成功しました！',
  );
}
