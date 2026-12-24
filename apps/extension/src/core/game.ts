import { hasNosaki, SUPPLY_INTERVAL_MS } from './recovery.ts';
export { hasNosaki };
import type {
  DockState,
  FleetState,
  GameState,
  GearState,
  MasterGear,
  MasterMission,
  MasterShip,
  ObservedApi,
  ShipState,
} from './types.ts';

export function createInitialGameState(): GameState {
  return {
    ships: {},
    fleets: {},
    ndocks: {},
    kdocks: {},
    gears: {},
    masterShips: {},
    masterMissions: {},
    masterGears: {},
    awayFleets: {},
    sortieFleets: [],
    combinedFleet: 0,
    portReady: false,
    anchoragePortKnown: false,
    anchorageStartedAt: null,
    portSupplyAt: {},
    supplyEstimated: {},
    nosakiTargets: {},
    lastObservedAt: null,
    lastApi: null,
  };
}

function asNum(val: unknown, fallback = 0): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function asStr(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

function asNumArray(val: unknown): number[] {
  return Array.isArray(val) ? val.filter((x): x is number => typeof x === 'number') : [];
}

function parseShip(raw: unknown, prev: ShipState | undefined, condTime: number | null, portReady: boolean): ShipState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = asNum(r['api_id'], 0);
  if (id <= 0) return null;
  const cond = asNum(r['api_cond'], prev?.cond ?? 49);
  const condAt =
    portReady && prev && prev.cond === cond && prev.condAt !== null
      ? prev.condAt
      : condTime;
  return {
    id,
    shipId: asNum(r['api_ship_id'], prev?.shipId ?? 0),
    nowHp: asNum(r['api_nowhp'], prev?.nowHp ?? 0),
    maxHp: asNum(r['api_maxhp'], prev?.maxHp ?? 0),
    cond,
    condAt,
    ndockTime: asNum(r['api_ndock_time'], prev?.ndockTime ?? 0),
    slots: Array.isArray(r['api_slot']) ? asNumArray(r['api_slot']) : prev?.slots ?? [],
    slotEx: asNum(r['api_slot_ex'], prev?.slotEx ?? 0),
    fuel: asNum(r['api_fuel'], prev?.fuel ?? 0),
    bull: asNum(r['api_bull'], prev?.bull ?? 0),
  };
}

function parseFleet(raw: unknown, fleets: GameState['fleets']): FleetState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = asNum(r['api_id'], 0);
  if (id <= 0 || id > 4) return null;
  const m = asNumArray(r['api_mission']);
  const previous = fleets[id];
  if (m.length < 3 && !previous) return null;
  return {
    id,
    name: asStr(r['api_name'], previous?.name ?? `第${id}艦隊`),
    ships: Array.isArray(r['api_ship']) ? asNumArray(r['api_ship']).filter((sid) => sid > 0) : previous?.ships ?? [],
    mission: m.length < 3 ? previous!.mission : [m[0]!, m[1]!, m[2]!],
  };
}

function parseDock(raw: unknown): DockState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = asNum(r['api_id'], 0);
  if (id <= 0 || id > 4 || !Number.isInteger(r['api_state'])) return null;
  return {
    id,
    state: asNum(r['api_state'], 0),
    shipId: asNum(r['api_ship_id'], 0),
    createdShipId: asNum(r['api_created_ship_id'], 0),
    completeTime: asNum(r['api_complete_time'], 0),
  };
}

function parseGear(raw: unknown): GearState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = asNum(r['api_id'], 0);
  if (id <= 0) return null;
  return {
    id,
    slotitemId: asNum(r['api_slotitem_id'], 0),
  };
}

function isRepairShip(ship: ShipState | undefined, state: GameState): boolean | undefined {
  if (!ship) return undefined;
  const mst = state.masterShips[ship.shipId];
  if (!mst) return undefined;
  if (mst.stype !== 19) return false;
  if (ship.nowHp * 2 <= ship.maxHp) return false;
  if (mst.ctype === 49) return true;
  let hasUnknownGear = false;
  for (const gid of [...ship.slots, ship.slotEx]) {
    if (gid <= 0) continue;
    const gear = state.gears[gid];
    const gmst = gear ? state.masterGears[gear.slotitemId] : undefined;
    if (!gear || !gmst) {
      hasUnknownGear = true;
      continue;
    }
    if (gmst.type2 === 31) return true;
  }
  return hasUnknownGear ? undefined : false;
}

function hasRepairFlagship(state: GameState, fleet: FleetState | undefined): boolean | undefined {
  if (!fleet) return undefined;
  const flagId = fleet.ships[0];
  if (!flagId) return false;
  return isRepairShip(state.ships[flagId], state);
}

function hasAnyRepairFlagship(state: GameState): boolean {
  for (const fleet of Object.values(state.fleets)) {
    if (hasRepairFlagship(state, fleet) === true) {
      return true;
    }
  }
  return false;
}

export function applyGameObservation(prev: GameState, obs: ObservedApi): GameState {
  const obsAt = obs.responseDate ?? obs.observedAt;
  const next: GameState = {
    ...prev,
    ships: { ...prev.ships },
    fleets: { ...prev.fleets },
    ndocks: { ...prev.ndocks },
    kdocks: { ...prev.kdocks },
    gears: { ...prev.gears },
    awayFleets: { ...prev.awayFleets },
    portSupplyAt: { ...prev.portSupplyAt },
    supplyEstimated: { ...prev.supplyEstimated },
    nosakiTargets: { ...prev.nosakiTargets },
    lastObservedAt: obsAt,
    lastApi: obs.api,
  };

  const { api, data, arrays, params } = obs;

  if (!obs.responseDate && !api.startsWith('api_start2')) {
    next.portReady = false;
  }

  // マスターデータ更新
  if (data) {
    if (Array.isArray(data['api_mst_ship'])) {
      const mShips: Record<number, MasterShip> = { ...prev.masterShips };
      for (const raw of data['api_mst_ship']) {
        if (!raw || typeof raw !== 'object') continue;
        const r = raw as Record<string, unknown>;
        const id = asNum(r['api_id'], 0);
        if (id > 0) {
          mShips[id] = {
            id,
            name: asStr(r['api_name'], ''),
            stype: asNum(r['api_stype'], 0),
            ctype: asNum(r['api_ctype'], 0),
            fuelMax: asNum(r['api_fuel_max'], 35),
            bullMax: asNum(r['api_bull_max'], 15),
          };
        }
      }
      next.masterShips = mShips;
    }
    if (Array.isArray(data['api_mst_mission'])) {
      const mMissions: Record<number, MasterMission> = { ...prev.masterMissions };
      for (const raw of data['api_mst_mission']) {
        if (!raw || typeof raw !== 'object') continue;
        const r = raw as Record<string, unknown>;
        const id = asNum(r['api_id'], 0);
        if (id > 0) {
          mMissions[id] = { id, name: asStr(r['api_name'], `遠征${id}`) };
        }
      }
      next.masterMissions = mMissions;
    }
    if (Array.isArray(data['api_mst_slotitem'])) {
      const mGears: Record<number, MasterGear> = { ...prev.masterGears };
      for (const raw of data['api_mst_slotitem']) {
        if (!raw || typeof raw !== 'object') continue;
        const r = raw as Record<string, unknown>;
        const id = asNum(r['api_id'], 0);
        const types = asNumArray(r['api_type']);
        if (id > 0) {
          mGears[id] = { id, type2: types[2] ?? 0 };
        }
      }
      next.masterGears = mGears;
    }
  }

  // 艦・艦隊・ドック・装備の配列抽出
  const shipList: unknown[] = [];
  if (data && Array.isArray(data['api_ship'])) shipList.push(...data['api_ship']);
  if (data && Array.isArray(data['api_ship_data'])) shipList.push(...data['api_ship_data']);
  if (api === 'api_get_member/ship2' && arrays?.['main']) shipList.push(...arrays['main']);
  if (api === 'api_req_kousyou/getship' && data?.['api_ship']) shipList.push(data['api_ship']);
  if (api === 'api_req_kaisou/powerup' && data?.['api_ship']) shipList.push(data['api_ship']);
  if (api === 'api_req_kaisou/marriage' && data) shipList.push(data);
  if (api === 'api_req_kaisou/slot_exchange_index' && data?.['api_ship_data']) {
    shipList.push(data['api_ship_data']);
  }
  if (api === 'api_req_kaisou/slot_deprive' && data?.['api_ship_data']) {
    const sd = data['api_ship_data'] as Record<string, unknown>;
    if (sd['api_set_ship']) shipList.push(sd['api_set_ship']);
    if (sd['api_unset_ship']) shipList.push(sd['api_unset_ship']);
  }

  const isPort = api === 'api_port/port';
  const isFullShips =
    (isPort && Array.isArray(data?.['api_ship'])) ||
    (api === 'api_get_member/ship2' && Array.isArray(arrays?.['main']));
  if (isFullShips) {
    next.ships = {};
  }

  for (const rawShip of shipList) {
    if (!rawShip || typeof rawShip !== 'object') continue;
    const existing = prev.ships[asNum((rawShip as Record<string, unknown>)['api_id'])];
    const parsed = parseShip(
      rawShip,
      existing,
      obsAt,
      isPort || prev.portReady || api === 'api_req_hokyu/charge',
    );
    if (parsed) next.ships[parsed.id] = parsed;
  }

  const fleetList: unknown[] = [];
  if (data && Array.isArray(data['api_deck_port'])) fleetList.push(...data['api_deck_port']);
  if (data && Array.isArray(data['api_deck_data'])) fleetList.push(...data['api_deck_data']);
  if (api === 'api_get_member/deck' && arrays?.['main']) fleetList.push(...arrays['main']);
  if (arrays?.['api_data_deck']) fleetList.push(...arrays['api_data_deck']);
  if (api === 'api_req_hensei/preset_select' && data) fleetList.push(data);

  const isFullFleets =
    (isPort && Array.isArray(data?.['api_deck_port'])) ||
    (api === 'api_get_member/deck' && Array.isArray(arrays?.['main'])) ||
    (api === 'api_get_member/ship2' && Array.isArray(arrays?.['api_data_deck']));
  if (isFullFleets) {
    next.fleets = {};
    next.awayFleets = {};
  }

  for (const rawFleet of fleetList) {
    const f = parseFleet(rawFleet, prev.fleets);
    if (f) {
      next.fleets[f.id] = f;
      next.awayFleets[f.id] = f.mission[0] > 0;
    }
  }

  const ndockList: unknown[] = [];
  if (data && Array.isArray(data['api_ndock'])) ndockList.push(...data['api_ndock']);
  if (api === 'api_get_member/ndock' && arrays?.['main']) ndockList.push(...arrays['main']);
  const isFullNdocks =
    (isPort && Array.isArray(data?.['api_ndock'])) ||
    (api === 'api_get_member/ndock' && Array.isArray(arrays?.['main']));
  if (isFullNdocks) {
    next.ndocks = {};
  }

  for (const rawDock of ndockList) {
    const d = parseDock(rawDock);
    if (d) {
      const prevDock = prev.ndocks[d.id];
      if (prevDock && prevDock.state > 0 && (d.state <= 0 || d.shipId !== prevDock.shipId)) {
        const healedShip = next.ships[prevDock.shipId];
        if (healedShip) {
          next.ships[prevDock.shipId] = {
            ...healedShip,
            nowHp: healedShip.maxHp,
            ndockTime: 0,
          };
        }
      }
      next.ndocks[d.id] = d;
    }
  }

  const kdockList: unknown[] = [];
  if (data && Array.isArray(data['api_kdock'])) kdockList.push(...data['api_kdock']);
  if (api === 'api_get_member/kdock' && arrays?.['main']) kdockList.push(...arrays['main']);
  const isFullKdocks =
    (isPort && Array.isArray(data?.['api_kdock'])) ||
    ((api === 'api_get_member/kdock' ||
      api === 'api_get_member/require_info' ||
      api === 'api_req_member/require_info') &&
      kdockList.length > 0);
  if (isFullKdocks) {
    next.kdocks = {};
  }

  for (const rawDock of kdockList) {
    const d = parseDock(rawDock);
    if (d) next.kdocks[d.id] = d;
  }

  const gearList: unknown[] = [];
  if (data && Array.isArray(data['api_slot_item'])) gearList.push(...data['api_slot_item']);
  if (api === 'api_get_member/slot_item' && arrays?.['main']) gearList.push(...arrays['main']);
  if (api === 'api_req_kousyou/createitem' && data) {
    if (data['api_slot_item']) gearList.push(data['api_slot_item']);
    if (Array.isArray(data['api_get_items'])) gearList.push(...data['api_get_items']);
  }
  if (api === 'api_req_kousyou/remodel_slot' && data?.['api_after_slot']) {
    gearList.push(data['api_after_slot']);
  }
  const isFullGears =
    (api === 'api_get_member/slot_item' && Array.isArray(arrays?.['main'])) ||
    ((api === 'api_get_member/require_info' || api === 'api_req_member/require_info') &&
      Array.isArray(data?.['api_slot_item']));
  if (isFullGears) {
    next.gears = {};
  }

  for (const rawGear of gearList) {
    const g = parseGear(rawGear);
    if (g) next.gears[g.id] = g;
  }

  // 通常の編成操作で実際に触れた艦隊だけ給糧時計を再始動する。
  const changedFleets = new Set<number>();
  // API 別の状態遷移
  if (isPort && shipList.length > 0 && fleetList.length > 0 && ndockList.length > 0) {
    next.anchoragePortKnown = true;
    next.sortieFleets = [];
    if (typeof data?.['api_combined_flag'] === 'number') {
      next.combinedFleet = data['api_combined_flag'] > 0 ? data['api_combined_flag'] : 0;
    }
    const flagships = Object.values(next.fleets).map((f) => hasRepairFlagship(next, f));
    if (next.anchorageStartedAt === null) {
      if (flagships.includes(true)) {
        next.anchorageStartedAt = obsAt;
      }
    } else if (obsAt - next.anchorageStartedAt >= 1_200_000) {
      if (flagships.includes(true)) {
        next.anchorageStartedAt = obsAt;
      } else if (flagships.every((v) => v === false)) {
        next.anchorageStartedAt = null;
      }
    }
    if (obs.responseDate) {
      next.portReady = true;
    }
  } else if (
    api.startsWith('api_req_map/') ||
    api.startsWith('api_req_sortie/') ||
    api.startsWith('api_req_battle_midnight/') ||
    api.startsWith('api_req_practice/') ||
    api.startsWith('api_req_combined_battle/') ||
    api.startsWith('api_req_kaisou/') ||
    api === 'api_req_member/itemuse_cond' ||
    api === 'api_req_kousyou/destroyship' ||
    api === 'api_req_kousyou/destroyitem2' ||
    api === 'api_req_kousyou/remodel_slot'
  ) {
    next.portReady = false;
    if (api === 'api_req_map/start') {
      const deckId = Number(params['api_deck_id'] ?? 0);
      if (deckId >= 1 && deckId <= 4) {
        const targets = deckId === 1 && next.combinedFleet > 0 ? [1, 2] : [deckId];
        for (const fid of targets) {
          next.awayFleets[fid] = true;
          if (!next.sortieFleets.includes(fid)) {
            next.sortieFleets = [...next.sortieFleets, fid];
          }
        }
      }
    }
  }

  if (api === 'api_req_hensei/combined') {
    const combinedType = Number(params['api_combined_type']);
    if (Number.isInteger(combinedType) && combinedType >= 0) {
      next.combinedFleet = combinedType;
    }
  }

  if (api === 'api_req_mission/start') {
    const deckId = Number(params['api_deck_id'] ?? 0);
    const completeTime = asNum(data?.['api_complatetime'], 0);
    const missionId = Number(params['api_mission_id'] ?? 0);
    if (deckId >= 2 && deckId <= 4) {
      next.awayFleets[deckId] = true;
      const f = next.fleets[deckId];
      if (f) {
        next.fleets[deckId] = {
          ...f,
          mission: [1, missionId || f.mission[1], completeTime],
        };
      }
    }
    next.portReady = false;
  } else if (api === 'api_req_mission/return_instruction') {
    const deckId = Number(params['api_deck_id'] ?? 0);
    const m = asNumArray(data?.['api_mission']);
    if (deckId >= 2 && deckId <= 4 && m.length >= 3) {
      const f = next.fleets[deckId];
      if (f) {
        next.fleets[deckId] = { ...f, mission: [m[0] ?? 0, m[1] ?? 0, m[2] ?? 0] };
        next.awayFleets[deckId] = (m[0] ?? 0) > 0;
      }
    }
  } else if (api === 'api_req_mission/result') {
    const deckId = Number(params['api_deck_id'] ?? 0);
    if (deckId >= 2 && deckId <= 4) {
      next.awayFleets[deckId] = false;
      const f = next.fleets[deckId];
      if (f) {
        next.fleets[deckId] = { ...f, mission: [0, 0, 0] };
      }
    }
    next.portReady = false;
  } else if (api === 'api_req_nyukyo/start' || api === 'api_req_nyukyo/speedchange') {
    const ndockId = Number(params['api_ndock_id'] ?? 0);
    const shipId = Number(params['api_ship_id'] ?? 0) || prev.ndocks[ndockId]?.shipId || 0;
    const highspeed = params['api_highspeed'] === '1';
    const ship = next.ships[shipId];
    const instant =
      api === 'api_req_nyukyo/speedchange' ||
      highspeed ||
      (ship !== undefined && ship.ndockTime > 0 && ship.ndockTime <= 60_000);
    if (ndockId >= 1 && ndockId <= 4) {
      if (instant) {
        next.ndocks[ndockId] = { id: ndockId, state: 0, shipId: 0, createdShipId: 0, completeTime: 0 };
        if (ship) {
          next.ships[shipId] = { ...ship, nowHp: ship.maxHp, ndockTime: 0 };
        }
      } else if (ship && obs.responseDate) {
        next.ndocks[ndockId] = {
          id: ndockId,
          state: 1,
          shipId,
          createdShipId: 0,
          completeTime: obs.responseDate + ship.ndockTime,
        };
      }
    }
    next.portReady = false;
  } else if (api === 'api_req_kousyou/createship' || api === 'api_req_kousyou/createship_speedchange') {
    const kdockId = Number(params['api_kdock_id'] ?? 0);
    const highspeed = params['api_highspeed'] === '1';
    if (kdockId >= 1 && kdockId <= 4) {
      const complete = api === 'api_req_kousyou/createship_speedchange' || highspeed;
      const existing = next.kdocks[kdockId];
      next.kdocks[kdockId] = {
        id: kdockId,
        state: complete ? 3 : 2,
        shipId: existing?.shipId ?? 0,
        createdShipId: existing?.createdShipId ?? 0,
        completeTime: complete ? 0 : existing?.completeTime ?? 0,
      };
    }
  } else if (api === 'api_req_hensei/change') {
    next.portReady = false;
    const deckId = Number(params['api_id'] ?? 0);
    const shipIdx = Number(params['api_ship_idx'] ?? NaN);
    const shipId = Number(params['api_ship_id'] ?? NaN);
    const targetFleet = next.fleets[deckId];
    if (
      targetFleet &&
      (shipId === -2 || (Number.isInteger(shipIdx) && shipIdx >= 0 && shipIdx < 7))
    ) {
      changedFleets.add(deckId);
      if (shipId === -2) {
        next.fleets[deckId] = { ...targetFleet, ships: targetFleet.ships.slice(0, 1) };
      } else if (shipId === -1) {
        const ships = [...targetFleet.ships];
        if (shipIdx < ships.length) {
          ships.splice(shipIdx, 1);
        }
        next.fleets[deckId] = { ...targetFleet, ships };
      } else if (shipId > 0) {
        const ships = [...targetFleet.ships];
        const oldShipId = ships[shipIdx] ?? -1;
        for (const [otherIdStr, otherFleet] of Object.entries(next.fleets)) {
          const otherId = Number(otherIdStr);
          const foundIdx = otherFleet.ships.indexOf(shipId);
          if (foundIdx < 0) continue;
          changedFleets.add(otherId);
          if (otherId === deckId) {
            if (oldShipId > 0) {
              ships[foundIdx] = oldShipId;
            } else {
              ships.splice(foundIdx, 1);
            }
          } else {
            const otherShips = [...otherFleet.ships];
            if (oldShipId > 0) {
              otherShips[foundIdx] = oldShipId;
            } else {
              otherShips.splice(foundIdx, 1);
            }
            next.fleets[otherId] = { ...otherFleet, ships: otherShips };
          }
        }
        const finalIdx = Math.min(shipIdx, ships.length);
        if (finalIdx < ships.length) {
          ships[finalIdx] = shipId;
        } else {
          ships.push(shipId);
        }
        next.fleets[deckId] = { ...targetFleet, ships: ships.filter((sid) => sid > 0) };
      }
      if ([...changedFleets].some((fid) => hasRepairFlagship(next, next.fleets[fid]) === true)) {
        next.anchorageStartedAt = obsAt;
      }
    }
  } else if (api === 'api_req_hensei/preset_select') {
    next.portReady = false;
    const presetDeckId =
      Number(params['api_deck_id'] ?? 0) ||
      fleetList.map((raw) => parseFleet(raw, prev.fleets)?.id).find((id): id is number => id !== undefined) ||
      0;
    const selectedFleet = next.fleets[presetDeckId];
    if (selectedFleet && selectedFleet.ships.length > 0) {
      const selectedSet = new Set(selectedFleet.ships);
      for (const [otherIdStr, otherFleet] of Object.entries(next.fleets)) {
        const otherId = Number(otherIdStr);
        if (otherId === presetDeckId) continue;
        if (otherFleet.ships.some((sid) => selectedSet.has(sid))) {
          next.fleets[otherId] = {
            ...otherFleet,
            ships: otherFleet.ships.filter((sid) => !selectedSet.has(sid)),
          };
        }
      }
    }
    if (next.anchorageStartedAt === null && hasAnyRepairFlagship(next)) {
      next.anchorageStartedAt = obsAt;
    }
  }

  // 給糧の可否と目標は予約の条件。時計と一時目標の寿命は配置で決まる。
  for (const slot of [1, 2, 3, 4]) {
    if (!hasNosaki(next, slot)) {
      delete next.portSupplyAt[slot];
      delete next.supplyEstimated[slot];
      delete next.nosakiTargets[slot];
      continue;
    }
    const start = next.portSupplyAt[slot];
    const presetStart = api === 'api_req_hensei/preset_select' && start === undefined;
    const portStart = isPort && (start === undefined || obsAt - start > SUPPLY_INTERVAL_MS);
    if (changedFleets.has(slot) || presetStart || portStart) {
      next.portSupplyAt[slot] = obsAt;
      next.supplyEstimated[slot] = (isPort && start === undefined) || obs.responseDate === null;
    }
  }
  return next;
}
