import { mergeCalculationPatch, sameTimer, type CentralTimer, type Settings, type SettingsPatch, type TimerKind, type UpdateReceipt } from '@kancolle-notify/contract';

export const TIMER_KIND_LABELS: Record<TimerKind, string> = {
  expedition: '遠征',
  repair: '入渠',
  build: '建造',
  akashi: '泊地修理',
  fatigue: '疲労回復',
  manual: '手動予約',
};

export function formatSlotLabel(kind: TimerKind, slot: number | null): string {
  if (kind === 'manual' || slot === null) {
    return '';
  }
  if (kind === 'repair' || kind === 'build') {
    return `第${slot}ドック`;
  }
  return `第${slot}艦隊`;
}

export function maskTimerForPublic(timer: CentralTimer, settings: Settings): CentralTimer {
  if (timer.kind === 'build' && settings.hideBuildName) {
    return {
      ...timer,
      name: '',
    };
  }
  return timer;
}

export function isCategoryEnabled(kind: TimerKind, settings: Settings): boolean {
  if (kind === 'manual') {
    return true;
  }
  return settings.categories[kind];
}

export function computeDueAt(kind: TimerKind, eventEndAt: number, settings: Settings): number {
  const offsetMs = kind === 'expedition' || kind === 'repair' ? settings.offsetSec * 1000 : 0;
  return eventEndAt + offsetMs;
}

export function computeTimerNotifyAt(
  timer: CentralTimer,
  settings: Settings,
  now: number,
): number | null {
  if (timer.state !== 'active' || !isCategoryEnabled(timer.kind, settings)) {
    return null;
  }
  let earliest: number | null = null;
  for (const ev of timer.events) {
    if (ev.endAt === null) {
      continue;
    }
    const dueAt = computeDueAt(timer.kind, ev.endAt, settings);
    if (dueAt > now && (earliest === null || dueAt < earliest)) {
      earliest = dueAt;
    }
  }
  return earliest;
}

export function mergeSettingsPatch(current: Settings, patch: SettingsPatch): Settings {
  return {
    offsetSec: patch.offsetSec ?? current.offsetSec,
    hideBuildName: patch.hideBuildName ?? current.hideBuildName,
    providers: {
      discord: patch.providers?.discord ?? current.providers.discord,
      telegram: patch.providers?.telegram ?? current.providers.telegram,
    },
    categories: {
      expedition: patch.categories?.expedition ?? current.categories.expedition,
      repair: patch.categories?.repair ?? current.categories.repair,
      build: patch.categories?.build ?? current.categories.build,
      akashi: patch.categories?.akashi ?? current.categories.akashi,
      fatigue: patch.categories?.fatigue ?? current.categories.fatigue,
    },
    calculation: mergeCalculationPatch(current.calculation, patch.calculation),
  };
}

type Resolution = { id: string; status: UpdateReceipt['status']; timer: CentralTimer };

export function receipt({ id, status, timer }: Resolution, settings: Settings): UpdateReceipt {
  if (status === 'rejected') return { id, status, timer: maskTimerForPublic(timer, settings) };
  return { id, status, revision: timer.revision ?? 0, notifyAt: timer.notifyAt ?? null };
}

// 再送は番号が進んでいても受領済み。異なる内容だけを枠の更新番号で判定する。
export function resolveTimerUpdate(
  current: CentralTimer | null, incoming: CentralTimer, settings: Settings, now: number,
): Resolution | null {
  const id = incoming.id;
  if (current && sameTimer(current, incoming, false)) {
    return { id, status: 'duplicate', timer: current };
  }
  const revision = current?.revision ?? 0;
  if (incoming.revision !== revision) {
    return current ? { id, status: 'rejected', timer: current } : null;
  }
  return {
    id, status: 'accepted',
    timer: {
      ...incoming, revision: revision + 1, updatedAt: now,
      notifyAt: computeTimerNotifyAt(incoming, settings, now),
    },
  };
}
