import type { CentralTimer, HistoryEntry, Settings } from '@kancolle-notify/contract';
import { formatJstTime } from './formatter.ts';
import { computeDueAt, maskTimerForPublic } from './timer.ts';

export function parseTelegramCommand(text: string): { command: string; args: string[] } | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) {
    return null;
  }
  const tokens = trimmed.split(/\s+/);
  const first = tokens[0];
  if (!first) {
    return null;
  }
  const match = /^\/([A-Za-z0-9_]+)(?:@[A-Za-z0-9_]+)?$/.exec(first);
  if (!match?.[1]) {
    return null;
  }
  return {
    command: match[1].toLowerCase(),
    args: tokens.slice(1),
  };
}

export function formatRemain(targetMs: number, now: number): string {
  const hhmm = formatJstTime(targetMs);
  const diff = targetMs - now;
  if (diff <= 0) {
    return `(完了 / ${hhmm})`;
  }
  const totalMin = Math.ceil(diff / 60_000);
  if (totalMin >= 60) {
    const hours = Math.floor(totalMin / 60);
    const mins = totalMin % 60;
    return `(あと${hours}時間${mins}分 / ${hhmm})`;
  }
  return `(あと${totalMin}分 / ${hhmm})`;
}

export function formatHelpText(): string {
  return [
    '/status 次の通知タイミング一覧',
    '/fleet 艦隊の状態を表示',
    '/dock 入渠（修理リスト）を表示',
    '/build 建造ドックの状態を表示',
    '/offset [秒数] 通知時刻の確認・変更',
    '/provider プロバイダ状態の確認・変更',
    '/test Telegram通知の送信テスト',
    '/help この案内を表示',
  ].join('\n');
}

function effectiveTimerEndAt(timer: CentralTimer, settings: Settings): number | null {
  if (timer.endAt === null) {
    return null;
  }
  return computeDueAt(timer.kind, timer.endAt, settings);
}

export function formatStatusText(
  timers: readonly CentralTimer[],
  settings: Settings,
  now: number,
): string {
  const active = timers
    .filter((t) => t.state === 'active' && t.endAt !== null)
    .map((t) => ({
      timer: maskTimerForPublic(t, settings),
      effEndAt: effectiveTimerEndAt(t, settings) ?? 0,
    }))
    .sort((a, b) => a.effEndAt - b.effEndAt);

  if (active.length === 0) {
    return '現在、通知予定はありません（待機中）';
  }

  const lines = ['【次の通知予定】'];
  for (const item of active) {
    const t = item.timer;
    if (t.kind === 'akashi') {
      const repairEvents = t.events.filter(
        (ev) => ev.phase.startsWith('repair_') && ev.endAt !== null,
      );
      if (repairEvents.length > 0) {
        for (const ev of repairEvents) {
          if (ev.endAt === null) continue;
          const eff = computeDueAt('akashi', ev.endAt, settings);
          if (eff <= now - 60_000) continue;
          const shipNames = (ev.text ?? '')
            .split('\n')
            .map((line) => line.split(':')[0]?.trim() ?? '')
            .filter(Boolean)
            .join('・');
          const title = shipNames
            ? `泊地修理 第${t.slot ?? 1}艦隊 (${shipNames})`
            : `泊地修理 第${t.slot ?? 1}艦隊`;
          lines.push(`・${title} ${formatRemain(eff, now)}`);
        }
        continue;
      }
    }
    const labelMap: Record<CentralTimer['kind'], string> = {
      expedition: `遠征 第${t.slot ?? 1}艦隊${t.name ? ` ${t.name}` : ''}`,
      repair: `入渠 第${t.slot ?? 1}ドック${t.name ? ` ${t.name}` : ''}`,
      build: `建造 第${t.slot ?? 1}ドック${t.name ? ` ${t.name}` : ''}`,
      akashi: `泊地修理 第${t.slot ?? 1}艦隊`,
      fatigue: `疲労回復 第${t.slot ?? 1}艦隊`,
      manual: `手動予約 ${t.name}`,
    };
    lines.push(`・${labelMap[t.kind]} ${formatRemain(item.effEndAt, now)}`);
  }
  return lines.join('\n');
}

export function formatFleetText(
  timers: readonly CentralTimer[],
  settings: Settings,
  now: number,
): string {
  const lines = ['【艦隊】'];
  for (const slot of [1, 2, 3, 4]) {
    const exp = timers.find(
      (t) => t.kind === 'expedition' && t.slot === slot && t.state === 'active',
    );
    if (exp && exp.endAt !== null) {
      const eff = computeDueAt('expedition', exp.endAt, settings);
      lines.push(`第${slot}艦隊: 遠征中 ${exp.name} ${formatRemain(eff, now)}`);
      continue;
    }
    const akashi = timers.find(
      (t) => t.kind === 'akashi' && t.slot === slot && t.state === 'active',
    );
    if (akashi && akashi.endAt !== null) {
      const timedEvents = akashi.events
        .filter((ev): ev is typeof ev & { endAt: number } => ev.endAt !== null)
        .map((ev) => ({
          event: ev,
          effEndAt: computeDueAt('akashi', ev.endAt, settings),
        }))
        .sort((a, b) => a.effEndAt - b.effEndAt);
      const nextEvent = timedEvents.find((item) => item.effEndAt > now);
      const displayEvent = nextEvent ?? timedEvents[timedEvents.length - 1];
      const displayEffEndAt =
        displayEvent?.effEndAt ?? computeDueAt('akashi', akashi.endAt, settings);
      const phaseLabel = displayEvent?.event.phase === 'start' ? ' (20分到達)' : '';
      lines.push(`第${slot}艦隊: 泊地修理中${phaseLabel} ${formatRemain(displayEffEndAt, now)}`);
      const detailText = displayEvent?.event.text?.trim();
      if (detailText) {
        for (const textLine of detailText.split('\n')) {
          const trimmed = textLine.trim();
          if (trimmed) {
            lines.push(`  ${trimmed}`);
          }
        }
      }
      continue;
    }
    const fatigueActive = timers.find(
      (t) => t.kind === 'fatigue' && t.slot === slot && t.state === 'active',
    );
    if (fatigueActive && fatigueActive.endAt !== null) {
      const eff = computeDueAt('fatigue', fatigueActive.endAt, settings);
      lines.push(`第${slot}艦隊: 疲労回復中 ${formatRemain(eff, now)}`);
      continue;
    }
    const fatigueComplete = timers.find(
      (t) => t.kind === 'fatigue' && t.slot === slot && t.state === 'complete',
    );
    if (fatigueComplete) {
      lines.push(`第${slot}艦隊: 待機中 (全快)`);
      continue;
    }
    lines.push(`第${slot}艦隊: 待機中`);
  }
  return lines.join('\n');
}

export function formatDockText(
  timers: readonly CentralTimer[],
  settings: Settings,
  now: number,
): string {
  const active = timers
    .filter((t) => t.kind === 'repair' && t.state === 'active' && t.endAt !== null)
    .sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));
  if (active.length === 0) {
    return '【入渠】\n全ドック空き';
  }
  const lines = ['【入渠】'];
  for (const t of active) {
    const eff = computeDueAt('repair', t.endAt ?? now, settings);
    lines.push(`第${t.slot ?? 1}ドック: ${t.name || '入渠中'} ${formatRemain(eff, now)}`);
  }
  if (active.length < 4) {
    lines.push(`（空き: ${4 - active.length}ドック）`);
  }
  return lines.join('\n');
}

export function formatBuildText(
  timers: readonly CentralTimer[],
  settings: Settings,
  now: number,
): string {
  const active = timers
    .filter((t) => t.kind === 'build' && t.state === 'active' && t.endAt !== null)
    .map((t) => maskTimerForPublic(t, settings))
    .sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));
  if (active.length === 0) {
    return '【建造】\n全建造ドック空き';
  }
  const lines = ['【建造】'];
  for (const t of active) {
    const eff = computeDueAt('build', t.endAt ?? now, settings);
    lines.push(`第${t.slot ?? 1}ドック: ${t.name || '建造中'} ${formatRemain(eff, now)}`);
  }
  return lines.join('\n');
}

export function formatProvidersText(
  settings: Settings,
  recentHistory: readonly HistoryEntry[],
): string {
  const lines = [
    '【通知プロバイダ】',
    `・discord: ${settings.providers.discord ? '有効' : '無効'}`,
    `・telegram: ${settings.providers.telegram ? '有効' : '無効'}`,
  ];
  if (recentHistory.length > 0) {
    lines.push('', '【直近の配信】');
    for (const h of recentHistory.slice(0, 3)) {
      lines.push(`・${formatJstTime(h.occurredAt)} ${h.title} (${h.channels.join(', ')})`);
    }
  }
  lines.push('', '切り替え: /provider <telegram|discord> <on|off>');
  return lines.join('\n');
}
