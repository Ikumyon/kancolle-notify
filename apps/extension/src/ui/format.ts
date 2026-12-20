import type { ReservationSyncStatus } from '../core/types.ts';

const jstTimeFmt = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const jstDateTimeFmt = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatRemaining(endAt: number, now: number): string {
  const diff = Math.max(0, endAt - now);
  const totalSec = Math.floor(diff / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatEndTime(endAt: number): string {
  return jstTimeFmt.format(new Date(endAt));
}

export function formatJstDateTime(ms: number): string {
  return jstDateTimeFmt.format(new Date(ms));
}

export function formatTargetTime(endAt: number, now: number, mode: 'remain' | 'end'): string {
  return mode === 'remain' ? formatRemaining(endAt, now) : formatEndTime(endAt);
}

export function syncStatusLabel(status: ReservationSyncStatus): string {
  switch (status) {
    case 'confirmed':
      return '予約済み';
    case 'queued':
      return '送信待ち';
    case 'sending':
      return '送信中';
    case 'retrying':
      return '再送待ち';
    case 'failed':
      return '登録失敗';
    case 'unconfirmed':
      return '未確認';
  }
}
