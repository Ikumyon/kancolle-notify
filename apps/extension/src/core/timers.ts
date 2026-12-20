import type { CentralTimer, Settings } from '@kancolle-notify/contract';
import { evaluateAkashiForFleet, evaluateFatigueForFleet } from './recovery.ts';
import type { AkashiDetail, ComputedTimersBundle, FatigueDetail, GameState } from './types.ts';

export function computeAllTimers(
  state: GameState,
  calc: Settings['calculation'],
  now: number = Date.now(),
): ComputedTimersBundle {
  const timers: CentralTimer[] = [];
  const akashiDetails: Record<number, AkashiDetail> = {};
  const fatigueDetails: Record<number, FatigueDetail> = {};

  const inDockIds = new Set<number>();
  for (const d of Object.values(state.ndocks)) {
    if (d.state > 0 && d.shipId > 0) {
      inDockIds.add(d.shipId);
    }
  }

  // 1. 遠征 (slot 2..4)
  for (const slot of [2, 3, 4]) {
    const fleet = state.fleets[slot];
    if (!fleet) {
      timers.push({
        id: `expedition:${slot}`,
        kind: 'expedition',
        slot,
        name: `第${slot}艦隊`,
        state: 'pending',
        startAt: null,
        endAt: null,
        events: [{ id: 'complete', phase: 'complete', endAt: null }],
      });
      continue;
    }
    const [mState, mId, mEnd] = fleet.mission;
    const missionName = state.masterMissions[mId]?.name ?? (mId > 0 ? `遠征${mId}` : fleet.name);
    if (mState <= 0) {
      timers.push({
        id: `expedition:${slot}`,
        kind: 'expedition',
        slot,
        name: fleet.name,
        state: 'empty',
        startAt: null,
        endAt: null,
        events: [{ id: 'complete', phase: 'complete', endAt: null }],
      });
    } else if (mEnd > 0) {
      timers.push({
        id: `expedition:${slot}`,
        kind: 'expedition',
        slot,
        name: missionName,
        state: 'active',
        startAt: null,
        endAt: mEnd,
        events: [{ id: 'complete', phase: 'complete', endAt: mEnd }],
      });
    } else {
      timers.push({
        id: `expedition:${slot}`,
        kind: 'expedition',
        slot,
        name: missionName,
        state: 'pending',
        startAt: null,
        endAt: null,
        events: [{ id: 'complete', phase: 'complete', endAt: null }],
      });
    }
  }

  // 2. 入渠 (slot 1..4)
  for (const slot of [1, 2, 3, 4]) {
    const d = state.ndocks[slot];
    if (!d) {
      timers.push({
        id: `repair:${slot}`,
        kind: 'repair',
        slot,
        name: `第${slot}ドック`,
        state: 'pending',
        startAt: null,
        endAt: null,
        events: [{ id: 'complete', phase: 'complete', endAt: null }],
      });
      continue;
    }
    if (d.state <= 0) {
      timers.push({
        id: `repair:${slot}`,
        kind: 'repair',
        slot,
        name: `第${slot}ドック`,
        state: 'empty',
        startAt: null,
        endAt: null,
        events: [{ id: 'complete', phase: 'complete', endAt: null }],
      });
    } else {
      const ship = state.ships[d.shipId];
      const shipName = ship ? (state.masterShips[ship.shipId]?.name ?? `艦#${ship.shipId}`) : '';
      if (d.completeTime > 0) {
        timers.push({
          id: `repair:${slot}`,
          kind: 'repair',
          slot,
          name: shipName,
          state: 'active',
          startAt: null,
          endAt: d.completeTime,
          events: [{ id: 'complete', phase: 'complete', endAt: d.completeTime }],
        });
      } else {
        timers.push({
          id: `repair:${slot}`,
          kind: 'repair',
          slot,
          name: shipName,
          state: 'pending',
          startAt: null,
          endAt: null,
          events: [{ id: 'complete', phase: 'complete', endAt: null }],
        });
      }
    }
  }

  // 3. 建造 (slot 1..4)
  for (const slot of [1, 2, 3, 4]) {
    const d = state.kdocks[slot];
    if (!d) {
      timers.push({
        id: `build:${slot}`,
        kind: 'build',
        slot,
        name: `第${slot}ドック`,
        state: 'pending',
        startAt: null,
        endAt: null,
        events: [{ id: 'complete', phase: 'complete', endAt: null }],
      });
      continue;
    }
    const shipName = d.createdShipId > 0 ? (state.masterShips[d.createdShipId]?.name ?? '建造艦') : '';
    if (d.state <= 0) {
      timers.push({
        id: `build:${slot}`,
        kind: 'build',
        slot,
        name: `第${slot}ドック`,
        state: 'empty',
        startAt: null,
        endAt: null,
        events: [{ id: 'complete', phase: 'complete', endAt: null }],
      });
    } else if (d.state === 3) {
      timers.push({
        id: `build:${slot}`,
        kind: 'build',
        slot,
        name: shipName,
        state: 'complete',
        startAt: null,
        endAt: null,
        events: [{ id: 'complete', phase: 'complete', endAt: null }],
      });
    } else if (d.completeTime > 0) {
      timers.push({
        id: `build:${slot}`,
        kind: 'build',
        slot,
        name: shipName,
        state: 'active',
        startAt: null,
        endAt: d.completeTime,
        events: [{ id: 'complete', phase: 'complete', endAt: d.completeTime }],
      });
    } else {
      timers.push({
        id: `build:${slot}`,
        kind: 'build',
        slot,
        name: shipName,
        state: 'pending',
        startAt: null,
        endAt: null,
        events: [{ id: 'complete', phase: 'complete', endAt: null }],
      });
    }
  }

  // 4. 泊地修理 & 5. 疲労回復 (slot 1..4)
  for (const slot of [1, 2, 3, 4]) {
    const akashi = evaluateAkashiForFleet(slot, state, inDockIds, now);
    timers.push(akashi.timer);
    akashiDetails[slot] = akashi.detail;

    const fatigue = evaluateFatigueForFleet(slot, state, calc, inDockIds);
    timers.push(fatigue.timer);
    fatigueDetails[slot] = fatigue.detail;
  }

  return { timers, akashiDetails, fatigueDetails };
}
