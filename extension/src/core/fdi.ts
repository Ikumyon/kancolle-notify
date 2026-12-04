import type { CalculationSettings, TimerState } from '../contracts';
import type { Game } from './game';
import { targetFor } from './recovery';

export type FdiScreen = 'unknown' | 'port' | 'sortie' | 'expedition' | 'other';

export interface FdiSettings {
  enabled: boolean;
  guardAnchorageRepair: boolean;
  guardFatigue: boolean;
  manualLockedFleets: number[];
}

export interface FdiFleetAlert {
  deckId: number;
  deckName: string;
  reasons: string[];
}

export interface FdiEvaluation {
  shouldBlock: boolean;
  screen: FdiScreen;
  alerts: FdiFleetAlert[];
  lockedSlots: number[];
}

export const DEFAULT_FDI_SETTINGS: FdiSettings = {
  enabled: true,
  guardAnchorageRepair: true,
  guardFatigue: true,
  manualLockedFleets: [],
};

export function normalizeFdiSettings(raw?: Partial<FdiSettings>): FdiSettings {
  return {
    enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_FDI_SETTINGS.enabled,
    guardAnchorageRepair:
      typeof raw?.guardAnchorageRepair === 'boolean'
        ? raw.guardAnchorageRepair
        : DEFAULT_FDI_SETTINGS.guardAnchorageRepair,
    guardFatigue:
      typeof raw?.guardFatigue === 'boolean' ? raw.guardFatigue : DEFAULT_FDI_SETTINGS.guardFatigue,
    manualLockedFleets: Array.isArray(raw?.manualLockedFleets)
      ? raw!.manualLockedFleets.filter((n) => Number.isInteger(n) && n >= 1 && n <= 4)
      : [],
  };
}

export function nextFdiScreen(
  prevScreen: FdiScreen,
  api: string
): { screen: FdiScreen; resetDismissed: boolean } {
  if (api === 'api_port/port') return { screen: 'port', resetDismissed: true };
  if (api === 'api_get_member/mapinfo') return { screen: 'sortie', resetDismissed: true };
  if (api === 'api_get_member/mission') return { screen: 'expedition', resetDismissed: true };
  if (api === 'api_req_map/start' || api === 'api_req_mission/start') {
    return { screen: 'other', resetDismissed: true };
  }
  return { screen: prevScreen, resetDismissed: false };
}

export function evaluateFdi(
  game: Game,
  timers: Record<string, { state: TimerState; endAt?: number | null }>,
  calcSettings: CalculationSettings,
  screen: FdiScreen,
  dismissedForScreen: boolean,
  settings: FdiSettings
): FdiEvaluation {
  const manualSet = new Set(settings.manualLockedFleets);
  const alerts: FdiFleetAlert[] = [];
  const lockedSlots: number[] = [];

  for (const slot of [1, 2, 3, 4]) {
    const fleet = game.fleets[slot];
    const shipIds = (fleet?.api_ship || []).filter((id) => id > 0);
    const onExpedition = Boolean(fleet?.api_mission?.[0] && fleet.api_mission[0] !== 0);
    const reasons: string[] = [];

    // 1. 泊地修理（本体 akashi タイマーと完全連動）
    if (settings.guardAnchorageRepair && !onExpedition && slot <= 2) {
      const akashiTimer = timers[`akashi:${slot}`];
      if (akashiTimer?.state === 'active') {
        reasons.push('泊地修理中');
      }
    }

    // 2. 疲労抜き（本体の疲労回復目標・fatigue タイマーと完全連動）
    if (settings.guardFatigue && !onExpedition) {
      const fatigueTimer = timers[`fatigue:${slot}`];
      if (fatigueTimer?.state === 'active') {
        const target = targetFor(calcSettings, slot);
        const conds = shipIds
          .map((id) => game.ships[id]?.api_cond)
          .filter((c): c is number => Number.isInteger(c));
        const minCond = conds.length ? Math.min(...conds) : null;
        reasons.push(
          minCond !== null && target !== null
            ? `疲労回復中（cond ${minCond} → ${target}）`
            : '疲労回復中'
        );
      }
    }

    // 3. 手動ロック
    if (manualSet.has(slot)) {
      reasons.push('手動ロック中');
    }

    if (reasons.length > 0) {
      lockedSlots.push(slot);
      alerts.push({
        deckId: slot,
        deckName: fleet?.api_name || `第${slot}艦隊`,
        reasons,
      });
    }
  }

  const inDepartureScreen = screen === 'sortie' || screen === 'expedition';
  const shouldBlock = Boolean(
    settings.enabled && inDepartureScreen && alerts.length > 0 && !dismissedForScreen
  );

  return {
    shouldBlock,
    screen,
    alerts,
    lockedSlots,
  };
}
