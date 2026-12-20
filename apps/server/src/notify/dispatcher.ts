import type { CentralTimer, WsNotificationMessage } from '@kancolle-notify/contract';
import {
  buildDesktopNotificationContent,
  buildDiscordEmbedPayload,
  buildTelegramHtmlText,
  type DeliveryFormatInput,
} from '../domain/formatter.ts';
import { maskTimerForPublic } from '../domain/timer.ts';
import type { Env } from '../env.ts';
import type { DeliveryRow, ServerRepository } from '../storage/repository.ts';
import { isValidDiscordWebhookUrl, sendDiscordWebhook, type ProviderSendResult } from './discord.ts';
import { isTelegramConfigured, sendTelegramHtml } from './telegram.ts';

const MAX_ATTEMPTS = 5;

function computeBackoffMs(attempts: number): number {
  return Math.min(300_000, 1000 * 2 ** Math.min(attempts, 8));
}

export async function dispatchDueDeliveries(
  repo: ServerRepository,
  env: Env,
  now: number,
  broadcastNotification: (msg: WsNotificationMessage) => number,
): Promise<{ sentCount: number; timersChanged: boolean }> {
  const dueRows = repo.listDueDeliveries(now);
  if (dueRows.length === 0) {
    return { sentCount: 0, timersChanged: false };
  }

  const settings = repo.getSettings();
  let sentCount = 0;
  let timersChanged = false;
  const completedManualTimers = new Set<string>();

  for (const row of dueRows) {
    const rawTimer = repo.getTimer(row.timerId);
    const baseTimer: CentralTimer = rawTimer ?? {
      id: row.timerId,
      kind: row.kind,
      slot: row.slot,
      name: row.name,
      state: 'active',
      startAt: null,
      endAt: row.eventEndAt,
      events: [{ id: row.eventId, phase: row.phase, endAt: row.eventEndAt }],
    };
    const maskedTimer = maskTimerForPublic(baseTimer, settings);

    const formatInput: DeliveryFormatInput = {
      timer: maskedTimer,
      phase: row.phase,
      eventEndAt: row.eventEndAt,
      dueAt: row.dueAt,
      sentAt: now,
      attempts: row.attempts + 1,
      text: row.text ?? undefined,
    };

    const result = await sendToProvider(row, formatInput, env, now, broadcastNotification);
    if (result.ok) {
      repo.markDeliverySent(row.id, now);
      sentCount++;
      const content = buildDesktopNotificationContent(formatInput);
      repo.appendHistory(
        {
          id: `${row.timerId}:${row.eventId}:${row.revision}`,
          kind: row.kind,
          title: content.title,
          body: content.body,
          occurredAt: now,
          channels: [row.provider],
        },
        now,
      );
      if (row.kind === 'manual' && row.phase === 'complete') {
        completedManualTimers.add(row.timerId);
      }
    } else {
      const nextAttempts = row.attempts + 1;
      const errMsg = result.error ?? 'delivery failed';
      repo.appendDiagLog('error', `notify:${row.provider}`, errMsg, now);
      if (result.permanent || nextAttempts >= MAX_ATTEMPTS) {
        repo.markDeliveryFailed(row.id, nextAttempts, errMsg);
      } else {
        const delay = result.retryAfterMs ?? computeBackoffMs(nextAttempts);
        repo.markDeliveryRetry(row.id, nextAttempts, now + delay, errMsg);
      }
    }
  }

  for (const timerId of completedManualTimers) {
    if (!repo.hasPendingDeliveriesForTimer(timerId)) {
      const t = repo.getTimer(timerId);
      if (t && t.state === 'active') {
        repo.upsertTimer({
          ...t,
          state: 'complete',
          notifyAt: null,
          updatedAt: now,
        });
        timersChanged = true;
      }
    }
  }

  return { sentCount, timersChanged };
}

async function sendToProvider(
  row: DeliveryRow,
  input: DeliveryFormatInput,
  env: Env,
  now: number,
  broadcastNotification: (msg: WsNotificationMessage) => number,
): Promise<ProviderSendResult> {
  if (row.provider === 'discord') {
    if (!isValidDiscordWebhookUrl(env.DISCORD_WEBHOOK_URL)) {
      return { ok: false, permanent: true, error: 'DISCORD_WEBHOOK_URL is not configured' };
    }
    return sendDiscordWebhook(env.DISCORD_WEBHOOK_URL, buildDiscordEmbedPayload(input));
  }

  if (row.provider === 'telegram') {
    if (!isTelegramConfigured(env)) {
      return { ok: false, permanent: true, error: 'Telegram is not configured' };
    }
    return sendTelegramHtml(
      env.TELEGRAM_BOT_TOKEN,
      env.TELEGRAM_CHAT_ID,
      buildTelegramHtmlText(input),
    );
  }

  // desktop (WebSocket)
  const content = buildDesktopNotificationContent(input);
  broadcastNotification({
    type: 'notification',
    kind: row.kind,
    title: content.title,
    body: content.body,
    soundKind: row.kind,
    occurredAt: now,
  });
  return { ok: true };
}
