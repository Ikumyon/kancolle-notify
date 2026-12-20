import type { CentralTimer } from '@kancolle-notify/contract';
import { formatSlotLabel, TIMER_KIND_LABELS } from './timer.ts';

export interface DeliveryFormatInput {
  timer: CentralTimer;
  phase: string;
  eventEndAt: number;
  dueAt: number;
  sentAt: number;
  attempts: number;
  text?: string;
}

const jstDateTimeFormatter = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const jstTimeFormatter = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatJstDateTime(ms: number): string {
  return jstDateTimeFormatter.format(new Date(ms));
}

export function formatJstTime(ms: number): string {
  return jstTimeFormatter.format(new Date(ms));
}

export function deliveryStyle(input: {
  dueAt: number;
  eventEndAt: number;
  sentAt: number;
  attempts: number;
}): { label: string; color: number } {
  if (input.attempts > 1 || input.sentAt - input.dueAt > 60_000) {
    return { label: '遅延', color: 0xe74c3c };
  }
  if (input.dueAt < input.eventEndAt) {
    return { label: '事前通知', color: 0x2ecc71 };
  }
  return { label: '予定通知', color: 0x3498db };
}

export function formatPlainText(input: DeliveryFormatInput): string {
  const style = deliveryStyle(input);
  const kindLabel = TIMER_KIND_LABELS[input.timer.kind];
  const slotLabel = formatSlotLabel(input.timer.kind, input.timer.slot);
  const headerParts = [`【${style.label}】${kindLabel}`];
  if (slotLabel) {
    headerParts.push(slotLabel);
  }
  if (input.timer.name) {
    headerParts.push(input.timer.name);
  }
  const lines: string[] = [headerParts.join(' ').trim()];

  if (input.timer.kind === 'akashi') {
    if (input.phase === 'start') {
      lines.push('最初の20分が経過する見込みです');
      if (input.text) {
        lines.push(input.text);
      }
    } else {
      lines.push(input.text ? `${input.text} 全回復の見込みです` : '艦隊の全回復見込みです');
    }
  } else if (input.timer.kind === 'fatigue') {
    lines.push('目標condへの回復見込みです');
  } else {
    lines.push('終了予定のお知らせです');
  }

  const end = input.dueAt || input.eventEndAt;
  if (end > 0) {
    lines.push(`予定時刻: ${formatJstDateTime(end)}`);
  }

  return lines.join('\n');
}

export function buildDiscordEmbedPayload(input: DeliveryFormatInput): {
  allowed_mentions: { parse: string[] };
  embeds: Array<{ title: string; description: string; color: number }>;
} {
  const style = deliveryStyle(input);
  const description = formatPlainText(input).slice(0, 4000);
  return {
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: style.label,
        description,
        color: style.color,
      },
    ],
  };
}

export function buildTelegramHtmlText(input: DeliveryFormatInput): string {
  return `<b>艦これ通知</b>\n${escapeHtml(formatPlainText(input))}`;
}

export function buildDesktopNotificationContent(input: DeliveryFormatInput): {
  title: string;
  body: string;
} {
  const style = deliveryStyle(input);
  const kindLabel = TIMER_KIND_LABELS[input.timer.kind];
  const slotLabel = formatSlotLabel(input.timer.kind, input.timer.slot);
  const titleParts = [`[${style.label}] ${kindLabel}`];
  if (slotLabel) {
    titleParts.push(slotLabel);
  }
  const title = titleParts.join(' ');
  const body = formatPlainText(input);
  return { title, body };
}
