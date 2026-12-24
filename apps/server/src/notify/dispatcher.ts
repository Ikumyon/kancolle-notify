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
): Promise<{ sentCount: number; timersChanged: boolean; removedTimers: CentralTimer[] }> {
  const dueRows = repo.listDueDeliveries(now);
  const removedTimers: CentralTimer[] = [];
  const manual = new Set<string>();
  const started = Date.now();
  let sentCount = 0;

  for (const row of dueRows) {
    // 外部送信を待つ間に、別の予約や設定に変更されている可能性がある。
    if (!repo.isCurrent(row) || row.status !== 'pending' || row.nextTryAt > now) continue;
    const timer = repo.getTimer(row.timerId);
    const event = timer?.events.find((e) => e.id === row.eventId && e.endAt === row.eventEndAt);
    if (!timer || timer.state !== 'active' || !event) {
      repo.updateDelivery(row, 'failed');
      repo.appendDiagLog('error', 'notify:timer', '通知対象のタイマーを確認できません。', now);
      continue;
    }
    const input: DeliveryFormatInput = {
      timer: maskTimerForPublic(timer, repo.getSettings()),
      phase: event.phase,
      eventEndAt: row.eventEndAt,
      dueAt: row.dueAt,
      sentAt: now,
      attempts: row.attempts + 1,
      text: event.text,
    };
    const result = await sendToProvider(row, input, env, now, broadcastNotification);
    if (!repo.isCurrent(row)) continue;
    if (timer.kind === 'manual') manual.add(timer.id);
    if (result.ok) {
      repo.updateDelivery(row, 'sent');
      sentCount++;
      continue;
    }
    const error = result.error ?? '通知に失敗しました。';
    repo.appendDiagLog('error', `notify:${row.provider}`,
      result.uncertain ? `配信結果不明: ${error}` : error, now);
    const attempts = row.attempts + 1;
    // 応答を失った送信は相手が受け取った可能性があるため、再送は一度まで。
    const uncertain = row.uncertain || Boolean(result.uncertain);
    if (result.permanent || row.uncertain || attempts >= MAX_ATTEMPTS) {
      repo.updateDelivery(row, 'failed', attempts, row.nextTryAt, row.dueAt, uncertain);
    } else {
      const delay = Math.max(1000, result.retryAfterMs ?? computeBackoffMs(attempts));
      const next = now + Math.max(0, Date.now() - started) + delay;
      repo.updateDelivery(row, row.status, attempts, next, row.dueAt, uncertain);
    }
  }

  for (const id of manual) {
    if (repo.hasPendingDeliveriesForTimer(id)) continue;
    const timer = repo.getTimer(id);
    if (timer?.state !== 'active') continue;
    const complete: CentralTimer = {
      ...timer, state: 'complete', notifyAt: null, updatedAt: now, revision: repo.bumpRevision('manualRevision'),
    };
    repo.upsertTimer(complete);
    removedTimers.push(complete);
  }

  return { sentCount, timersChanged: removedTimers.length > 0, removedTimers };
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
  const sent = broadcastNotification({
    type: 'notification',
    kind: input.timer.kind,
    title: content.title,
    body: content.body,
    soundKind: input.timer.kind,
    occurredAt: now,
  });
  return sent > 0
    ? { ok: true }
    : { ok: false, permanent: true, error: 'Desktop が接続されていません。' };
}
