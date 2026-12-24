import type { CentralTimer, Settings, TimerEvent } from '@kancolle-notify/contract';
import type {
  AkashiDetail,
  FatigueDetail,
  GameState,
  ShipState,
  SupplyDiagnosis,
} from './types.ts';

const MIN_REPAIR_MS = 1_200_000;
const REPAIR_MINUTE_MS = 60_000;
const SUPPLY_SHIP_IDS = new Set([996, 1002]);
export const SUPPLY_INTERVAL_MS = 15 * 60_000;

export function hasNosaki(state: GameState, slot: number): boolean {
  return state.fleets[slot]?.ships.slice(0, 2).some((id) =>
    SUPPLY_SHIP_IDS.has(state.ships[id]?.shipId ?? 0),
  ) ?? false;
}

function minuteCeil(ms: number): number {
  return Math.ceil(ms / REPAIR_MINUTE_MS) * REPAIR_MINUTE_MS;
}

function inspectRepairSlots(
  shipId: number | undefined,
  state: GameState,
  inDockIds: Set<number>,
): number | undefined {
  if (!shipId || shipId <= 0) return 0;
  const ship = state.ships[shipId];
  if (!ship || ship.maxHp <= 0) return undefined;
  const mst = state.masterShips[ship.shipId];
  if (!mst) return undefined;
  if (mst.stype !== 19 || inDockIds.has(ship.id)) return 0;
  if (ship.nowHp * 2 <= ship.maxHp) return 0;
  let facilityCount = 0;
  for (const gid of [...ship.slots, ship.slotEx]) {
    if (gid <= 0) continue;
    const g = state.gears[gid];
    const gmst = g ? state.masterGears[g.slotitemId] : undefined;
    if (!g || !gmst) return undefined;
    if (gmst.type2 === 31) facilityCount++;
  }
  return facilityCount + (mst.ctype === 49 ? 2 : 0);
}

export function evaluateAkashiForFleet(
  slot: number,
  state: GameState,
  inDockIds: Set<number>,
  now: number = Date.now(),
): { timer: CentralTimer; detail: AkashiDetail } {
  const baseId = `akashi:${slot}`;
  const fleet = state.fleets[slot];
  if (!fleet || !state.anchoragePortKnown) {
    return {
      timer: {
        id: baseId,
        kind: 'akashi',
        slot,
        name: fleet?.name ?? `第${slot}艦隊`,
        state: 'pending',
        startAt: null,
        endAt: null,
        events: [{ id: 'start', phase: 'start', endAt: null }],
      },
      detail: { anchorageEligible: false, reason: '情報待ち', firstRecoveryAt: null, ships: [] },
    };
  }

  const away = Boolean(state.awayFleets[slot]) || fleet.mission[0] !== 0 || state.sortieFleets.includes(slot);
  if (away) {
    return {
      timer: {
        id: baseId,
        kind: 'akashi',
        slot,
        name: fleet.name,
        state: 'empty',
        startAt: null,
        endAt: null,
        events: [{ id: 'start', phase: 'start', endAt: null }],
      },
      detail: { anchorageEligible: false, reason: null, firstRecoveryAt: null, ships: [] },
    };
  }

  const firstSlots = inspectRepairSlots(fleet.ships[0], state, inDockIds);
  if (firstSlots === undefined) {
    return {
      timer: {
        id: baseId,
        kind: 'akashi',
        slot,
        name: fleet.name,
        state: 'pending',
        startAt: null,
        endAt: null,
        events: [{ id: 'start', phase: 'start', endAt: null }],
      },
      detail: { anchorageEligible: false, reason: '情報待ち', firstRecoveryAt: null, ships: [] },
    };
  }
  if (firstSlots <= 0) {
    return {
      timer: {
        id: baseId,
        kind: 'akashi',
        slot,
        name: fleet.name,
        state: 'empty',
        startAt: null,
        endAt: null,
        events: [{ id: 'start', phase: 'start', endAt: null }],
      },
      detail: { anchorageEligible: false, reason: null, firstRecoveryAt: null, ships: [] },
    };
  }

  const secondSlots = inspectRepairSlots(fleet.ships[1], state, inDockIds);
  if (secondSlots === undefined) {
    return {
      timer: {
        id: baseId,
        kind: 'akashi',
        slot,
        name: fleet.name,
        state: 'pending',
        startAt: null,
        endAt: null,
        events: [{ id: 'start', phase: 'start', endAt: null }],
      },
      detail: { anchorageEligible: false, reason: '情報待ち', firstRecoveryAt: null, ships: [] },
    };
  }
  const timeMod = secondSlots > 0 ? 0.85 : 1;
  const scanCount = firstSlots + secondSlots;

  const targets: ShipState[] = [];
  for (const sid of fleet.ships.slice(0, scanCount)) {
    const s = state.ships[sid];
    if (!s || s.maxHp <= 0) {
      return {
        timer: {
          id: baseId,
          kind: 'akashi',
          slot,
          name: fleet.name,
          state: 'pending',
          startAt: null,
          endAt: null,
          events: [{ id: 'start', phase: 'start', endAt: null }],
        },
        detail: { anchorageEligible: false, reason: '情報待ち', firstRecoveryAt: null, ships: [] },
      };
    }
    if (inDockIds.has(s.id)) continue;
    if (s.nowHp < s.maxHp && s.nowHp * 2 > s.maxHp) {
      targets.push(s);
    }
  }

  if (targets.length === 0) {
    return {
      timer: {
        id: baseId,
        kind: 'akashi',
        slot,
        name: fleet.name,
        state: 'empty',
        startAt: null,
        endAt: null,
        events: [{ id: 'start', phase: 'start', endAt: null }],
      },
      detail: { anchorageEligible: false, reason: null, firstRecoveryAt: null, ships: [] },
    };
  }

  const startAt = state.anchorageStartedAt;
  if (startAt === null || targets.some((s) => s.ndockTime <= 0)) {
    return {
      timer: {
        id: baseId,
        kind: 'akashi',
        slot,
        name: fleet.name,
        state: 'pending',
        startAt,
        endAt: null,
        events: [{ id: 'start', phase: 'start', endAt: null }],
      },
      detail: {
        anchorageEligible: true,
        reason: startAt === null ? '開始時刻待ち' : '入渠時間待ち',
        firstRecoveryAt: null,
        ships: [],
      },
    };
  }

  const firstRecoveryAt = startAt + MIN_REPAIR_MS;
  const shipDetails: AkashiDetail['ships'] = [];
  const finishGroups = new Map<number, string[]>();
  const twentyMinSummary: string[] = [];
  const elapsed = Math.floor((now - startAt) / REPAIR_MINUTE_MS) * REPAIR_MINUTE_MS;

  for (const s of targets) {
    const missing = s.maxHp - s.nowHp;
    const repairMs = Math.max(1, minuteCeil((s.ndockTime - 30_000) * timeMod));
    const tickMs = Math.ceil(repairMs / missing);
    const healedAfter = (ms: number): number =>
      ms < MIN_REPAIR_MS ? 0 : Math.min(missing, Math.max(1, Math.floor(ms / tickMs)));
    const healed = healedAfter(elapsed);
    const healedAt20 = healedAfter(MIN_REPAIR_MS);
    const finishAt =
      healedAt20 >= missing ? firstRecoveryAt : startAt + minuteCeil(tickMs * missing);
    const hpNow = s.nowHp + healed;
    const nextAt =
      healed >= missing
        ? null
        : startAt + (healed === 0 ? MIN_REPAIR_MS : minuteCeil((healed + 1) * tickMs));
    const name = state.masterShips[s.shipId]?.name ?? `艦#${s.shipId}`;
    shipDetails.push({
      shipId: s.id,
      name,
      hp: s.nowHp,
      hpNow,
      maxHp: s.maxHp,
      healedAt20,
      finishAt,
      nextAt,
    });
    twentyMinSummary.push(`${name}: +${healedAt20}`);
    if (finishAt > firstRecoveryAt) {
      const list = finishGroups.get(finishAt) ?? [];
      list.push(name);
      finishGroups.set(finishAt, list);
    }
  }

  const events: TimerEvent[] = [
    {
      id: 'start',
      phase: 'start',
      endAt: firstRecoveryAt,
      text: twentyMinSummary.join('\n').slice(0, 200),
    },
  ];

  let idx = 1;
  const sortedFinishes = [...finishGroups.entries()].sort((a, b) => a[0] - b[0]);
  for (const [finishAt, names] of sortedFinishes.slice(0, 9)) {
    const eventKey = `repair_${idx++}`;
    events.push({
      id: eventKey,
      phase: eventKey,
      endAt: finishAt,
      text: names.join('・').slice(0, 200),
    });
  }

  const maxEndAt = Math.max(...events.map((e) => e.endAt ?? firstRecoveryAt));
  return {
    timer: {
      id: baseId,
      kind: 'akashi',
      slot,
      name: fleet.name,
      state: 'active',
      startAt,
      endAt: maxEndAt,
      events,
    },
    detail: {
      anchorageEligible: true,
      reason: null,
      firstRecoveryAt,
      ships: shipDetails,
    },
  };
}

export function diagnoseSupplyShip(
  fleetShips: ShipState[],
  state: GameState,
  inDockIds: Set<number>,
  away: boolean,
): SupplyDiagnosis | null {
  for (let i = 0; i < Math.min(2, fleetShips.length); i++) {
    const s = fleetShips[i];
    if (!s || !SUPPLY_SHIP_IDS.has(s.shipId)) continue;
    const mst = state.masterShips[s.shipId];
    const maxFuel = mst?.fuelMax ?? 35;
    const maxBull = mst?.bullMax ?? 15;
    const checks = {
      placed: true,
      undamaged: s.nowHp * 4 > s.maxHp * 3,
      supplied: s.fuel >= maxFuel && s.bull >= maxBull,
      condOk: s.cond >= 30,
      notAway: !away && !inDockIds.has(s.id),
    };
    const valid =
      checks.placed && checks.undamaged && checks.supplied && checks.condOk && checks.notAway;
    return {
      valid,
      shipName: mst?.name ?? '給糧艦',
      boost: s.shipId === 1002 ? 3 : 2,
      checks,
    };
  }
  return null;
}

// 通常回復の観測時刻が更新されても、給糧の15分周期はずらさない。
function predictRecovery(
  cond: number,
  target: number,
  condAt: number,
  nextSupplyAt: number | null,
  boost: number,
): number {
  const naturalInterval = 3 * 60_000;
  let natural = condAt + naturalInterval;
  let supply = nextSupplyAt ?? Infinity;
  if (supply < condAt) {
    supply += Math.ceil((condAt - supply) / SUPPLY_INTERVAL_MS) * SUPPLY_INTERVAL_MS;
  }
  let at = condAt;
  while (cond < target) {
    at = Math.min(cond < 49 ? natural : Infinity, supply);
    if (!Number.isFinite(at)) return at;
    if (at === natural && cond < 49) {
      cond = Math.min(49, cond + 3);
      natural += naturalInterval;
    }
    if (at === supply) {
      cond = Math.min(54, cond + boost);
      supply += SUPPLY_INTERVAL_MS;
    }
  }
  return at;
}

export function evaluateFatigueForFleet(
  slot: number,
  state: GameState,
  calc: Settings['calculation'],
  inDockIds: Set<number>,
): { timer: CentralTimer; detail: FatigueDetail } {
  const fleet = state.fleets[slot];
  const slotKey = String(slot) as '1' | '2' | '3' | '4';
  const placed = hasNosaki(state, slot);
  const target = placed
    ? state.nosakiTargets[slot] ?? calc.nosakiTarget ?? calc.fatigueTarget
    : calc.fatigueTargets[slotKey] ?? calc.fatigueTarget;
  const anchor = placed ? state.portSupplyAt[slot] : undefined;
  const nextSupplyAt = anchor === undefined ? null : anchor + SUPPLY_INTERVAL_MS;
  const detail: FatigueDetail = {
    target,
    minCond: null,
    stoppedAt49: false,
    supply: null,
    nextSupplyAt,
    supplyEstimated: placed && Boolean(state.supplyEstimated[slot]),
  };
  function result(status: CentralTimer['state'], startAt: number | null = null, endAt: number | null = null) {
    const timer: CentralTimer = {
      id: `fatigue:${slot}`,
      kind: 'fatigue',
      slot,
      name: fleet?.name ?? `第${slot}艦隊`,
      state: status,
      startAt,
      endAt,
      events: [{ id: 'complete', phase: 'complete', endAt }],
    };
    return { timer, detail };
  }

  if (!fleet) return result('pending');
  if (!fleet.ships.length) return result('empty');
  const ships = fleet.ships.map((id) => state.ships[id]);
  if (!ships.every((ship): ship is ShipState => ship !== undefined)) return result('pending');
  const away = Boolean(state.awayFleets[slot]) || fleet.mission[0] !== 0 || state.sortieFleets.includes(slot);
  const supply = diagnoseSupplyShip(ships, state, inDockIds, away);
  detail.supply = supply;
  detail.minCond = Math.min(...ships.map((ship) => ship.cond));
  if (target <= 0 || away || ships.some((ship) => inDockIds.has(ship.id))) return result('empty');
  if (
    (placed ? anchor === undefined : !state.portReady) ||
    ships.some((ship) => ship.condAt === null)
  ) return result('pending');

  const naturalStart = Math.max(...ships.map((ship) => ship.condAt as number));
  const startAt = supply?.valid && anchor !== undefined ? anchor : naturalStart;
  let endAt: number | null = null;
  for (const ship of ships) {
    const receivesSupply = supply?.valid && !SUPPLY_SHIP_IDS.has(ship.shipId);
    const shipTarget = receivesSupply ? target : Math.min(target, 49);
    if (ship.cond >= shipTarget) continue;
    const at = predictRecovery(
      ship.cond,
      shipTarget,
      supply?.valid ? Math.max(startAt, ship.condAt as number) : naturalStart,
      receivesSupply ? nextSupplyAt : null,
      supply?.boost ?? 0,
    );
    if (!Number.isFinite(at)) return result('pending');
    endAt = Math.max(endAt ?? 0, at);
  }
  if (endAt === null) {
    detail.stoppedAt49 = target > 49 && !supply?.valid;
    return result('complete');
  }
  return result('active', startAt, endAt);
}
