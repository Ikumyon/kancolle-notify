import type { ComputedTimersBundle, FdiAlert, FdiEvaluation, FdiScreen, FdiSettings, GameState } from './types.ts';

export const HEAVY_DAMAGE_REASON = '大破艦あり';

export const DEFAULT_FDI_SETTINGS: FdiSettings = {
  enabled: true,
  guardAnchorageRepair: true,
  guardFatigue: true,
  manualLockedFleets: [],
};

export function nextFdiScreen(
  current: FdiScreen,
  api: string,
): { screen: FdiScreen; resetDismissed: boolean } {
  if (api === 'api_port/port') {
    return { screen: 'port', resetDismissed: true };
  }
  if (api === 'api_get_member/mapinfo') {
    return { screen: 'sortie', resetDismissed: true };
  }
  if (api === 'api_get_member/mission') {
    return { screen: 'expedition', resetDismissed: true };
  }
  if (api === 'api_req_map/start' || api === 'api_req_mission/start') {
    return { screen: 'other', resetDismissed: true };
  }
  return { screen: current, resetDismissed: false };
}

export function evaluateFdi(
  state: GameState,
  bundle: ComputedTimersBundle,
  settings: FdiSettings,
  screen: FdiScreen,
  dismissedForScreen: boolean,
): FdiEvaluation {
  const inDockIds = new Set<number>();
  for (const d of Object.values(state.ndocks)) {
    if (d.state > 0 && d.shipId > 0) {
      inDockIds.add(d.shipId);
    }
  }

  const lockedSlots: number[] = [];
  const alerts: FdiAlert[] = [];

  for (const slot of [1, 2, 3, 4]) {
    const fleet = state.fleets[slot];
    const deckName = fleet?.name ?? `第${slot}艦隊`;
    const onExpedition = Boolean(state.awayFleets[slot]) || (fleet?.mission[0] ?? 0) !== 0;
    const reasons: string[] = [];

    const akashiTimer = bundle.timers.find((t) => t.id === `akashi:${slot}`);
    const akashiDetail = bundle.akashiDetails[slot];
    if (settings.guardAnchorageRepair && !onExpedition && akashiDetail?.anchorageEligible) {
      if (akashiTimer?.state === 'active') {
        reasons.push('泊地修理中');
      } else {
        reasons.push(`泊地修理（${akashiDetail.reason ?? '待機中'}）`);
      }
    }

    const fatigueTimer = bundle.timers.find((t) => t.id === `fatigue:${slot}`);
    const fatigueDetail = bundle.fatigueDetails[slot];
    if (settings.guardFatigue && !onExpedition && fatigueTimer?.state === 'active') {
      if (fatigueDetail && fatigueDetail.minCond !== null && fatigueDetail.target !== null) {
        reasons.push(`疲労回復中（cond ${fatigueDetail.minCond} → ${fatigueDetail.target}）`);
      } else {
        reasons.push('疲労回復中');
      }
    }

    if (settings.manualLockedFleets.includes(slot)) {
      reasons.push('手動ロック中');
    }

    if (!onExpedition && fleet) {
      const hasHeavyDamage = fleet.ships.some((sid) => {
        const s = state.ships[sid];
        return s !== undefined && s.nowHp > 0 && s.maxHp > 0 && s.nowHp * 4 <= s.maxHp && !inDockIds.has(s.id);
      });
      if (hasHeavyDamage) {
        reasons.push(HEAVY_DAMAGE_REASON);
      }
    }

    if (screen === 'expedition' && slot >= 2 && !onExpedition && fleet) {
      const needsSupply = fleet.ships.some((sid) => {
        const s = state.ships[sid];
        if (!s) return false;
        const mst = state.masterShips[s.shipId];
        if (!mst) return false;
        return s.fuel < mst.fuelMax || s.bull < mst.bullMax;
      });
      if (needsSupply) {
        reasons.push('補給不足の艦あり');
      }
    }

    if (reasons.length > 0) {
      lockedSlots.push(slot);
      if (!(screen === 'expedition' && slot === 1)) {
        alerts.push({ deckId: slot, deckName, reasons });
      }
    }
  }

  const shouldBlock =
    settings.enabled &&
    (screen === 'sortie' || screen === 'expedition') &&
    alerts.length > 0 &&
    !dismissedForScreen;

  return {
    screen,
    dismissed: dismissedForScreen,
    lockedSlots,
    alerts,
    shouldBlock,
  };
}
