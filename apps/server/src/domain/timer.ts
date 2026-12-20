import type { CentralTimer, Settings, SettingsPatch, TimerKind } from '@kancolle-notify/contract';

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
    calculation: {
      fatigueTarget: patch.calculation?.fatigueTarget ?? current.calculation.fatigueTarget,
      fatiguePresets: patch.calculation?.fatiguePresets ?? current.calculation.fatiguePresets,
      fatigueTargets: {
        '1':
          patch.calculation?.fatigueTargets?.['1'] !== undefined
            ? patch.calculation.fatigueTargets['1']
            : current.calculation.fatigueTargets['1'],
        '2':
          patch.calculation?.fatigueTargets?.['2'] !== undefined
            ? patch.calculation.fatigueTargets['2']
            : current.calculation.fatigueTargets['2'],
        '3':
          patch.calculation?.fatigueTargets?.['3'] !== undefined
            ? patch.calculation.fatigueTargets['3']
            : current.calculation.fatigueTargets['3'],
        '4':
          patch.calculation?.fatigueTargets?.['4'] !== undefined
            ? patch.calculation.fatigueTargets['4']
            : current.calculation.fatigueTargets['4'],
      },
    },
  };
}
