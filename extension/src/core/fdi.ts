import type { CalculationSettings, TimerDetail, TimerState } from '../contracts';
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

function isBelowSupplyCapacity(amount: number | undefined, capacity: number | undefined): boolean {
  return amount !== undefined && capacity !== undefined &&
    Number.isSafeInteger(amount) && amount >= 0 &&
    Number.isSafeInteger(capacity) && capacity > 0 && amount < capacity;
}

export function evaluateFdi(
  game: Game,
  timers: Record<string, { state: TimerState; endAt?: number | null; detail?: TimerDetail }>,
  calcSettings: CalculationSettings,
  screen: FdiScreen,
  dismissedForScreen: boolean,
  settings: FdiSettings
): FdiEvaluation {
  const manualSet = new Set(settings.manualLockedFleets);
  const repairDocks = Object.values(game.repair);
  const alerts: FdiFleetAlert[] = [];
  const lockedSlots: number[] = [];

  for (const slot of [1, 2, 3, 4]) {
    const fleet = game.fleets[slot];
    const shipIds = (fleet?.api_ship || []).filter((id) => id > 0);
    const onExpedition = Boolean(fleet?.api_mission?.[0] && fleet.api_mission[0] !== 0);
    const reasons: string[] = [];

    const anchorage = timers[`akashi:${slot}`];
    if (settings.guardAnchorageRepair && !onExpedition && anchorage?.detail?.anchorageEligible) {
      reasons.push(anchorage.state === 'active' ? '泊地修理中' : `泊地修理（${anchorage.detail.reason}）`);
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

    // 4. 大破（KC3改の艦隊判定に合わせ、入渠中とHP 0の艦を除外）
    const hasHeavilyDamagedShip = !onExpedition && shipIds.some((id) => {
      const ship = game.ships[id];
      if (!ship) return false;
      const { api_nowhp: hp, api_maxhp: maxHp } = ship;
      return Number.isSafeInteger(hp) && hp > 0 &&
        Number.isSafeInteger(maxHp) && maxHp > 0 && hp * 4 <= maxHp &&
        !repairDocks.some((dock) => dock.api_state > 0 && dock.api_ship_id === id);
    });
    if (hasHeavilyDamagedShip) {
      reasons.push('大破艦あり');
    }

    // 5. 遠征前の補給（燃料または弾薬が満タン未満）
    const eligibleForExpeditionSupplyCheck = screen === 'expedition' && slot >= 2 && !onExpedition;
    const hasUnsuppliedShip = eligibleForExpeditionSupplyCheck && shipIds.some((id) => {
      const ship = game.ships[id];
      if (!ship) return false;
      const master = game.shipMasters[ship.api_ship_id];
      return isBelowSupplyCapacity(ship.api_fuel, master?.api_fuel_max) ||
        isBelowSupplyCapacity(ship.api_bull, master?.api_bull_max);
    });
    if (hasUnsuppliedShip) {
      reasons.push('補給不足の艦あり');
    }

    if (reasons.length > 0) {
      lockedSlots.push(slot);
      if (screen === 'expedition' && slot === 1) continue;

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
