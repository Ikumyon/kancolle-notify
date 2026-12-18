import { observationRows } from './parser';
import type { CalculationSettings, PortSupply, Prediction, RepairProgress, RepairShip } from '../contracts';
import type { ApiData, Fleet, Game, Observation, ShipMaster, MissionMaster, GearMaster, Gear } from './game';

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const num = (o: Observation, key: string) => Number(o.request[key]);
export const emptyGame = (): Game => ({ ships: {}, fleets: {}, repair: {}, build: {}, gears: {}, shipMasters: {}, missionMasters: {}, gearMasters: {}, portReady: false, away: {},
  anchorageStartedAt: null, anchoragePortKnown: false, sortieFleets: [], combinedFleet: false, portSupplyAt: {} });
export function applyGameObservation(g: Game, o: Observation, observationAt = o.responseDate ?? o.observedAt) {
  const rows = observationRows(o.api, structuredClone(o.response)), at = o.responseDate;
  const port = o.api === 'api_port/port';
  const resetRecovery = /^(api_req_(map|sortie|battle_midnight|practice|combined_battle|kaisou)\/)/.test(o.api) ||
    ['api_req_hensei/change', 'api_req_hensei/preset_select', 'api_req_nyukyo/start', 'api_req_nyukyo/speedchange',
      'api_req_mission/start', 'api_req_mission/result', 'api_req_kousyou/destroyship', 'api_req_kousyou/remodel_slot',
      'api_req_kousyou/destroyitem2', 'api_req_member/itemuse_cond'].includes(o.api);
  if (resetRecovery || !at && !o.api.startsWith('api_start2')) { g.portReady = false; g.portSupplyAt = {}; }
  const preset = o.api === 'api_req_hensei/preset_select';
  const presetSlot = num(o, 'api_deck_id');
  if (preset && g.anchorageStartedAt === null && hasRepairFlagship(g, g.fleets[presetSlot]) === true) {
    g.anchorageStartedAt = observationAt;
  }
  for (const key of ['shipMasters', 'missionMasters', 'gearMasters', 'gears'] as const) if (Array.isArray(rows[key])) {
    if (key === 'gears' && ['api_get_member/slot_item', 'api_get_member/require_info', 'api_req_member/require_info'].includes(o.api)) g[key] = {};
    for (const row of rows[key]) if (positive(row.api_id)) (g[key] as Record<number, ShipMaster | MissionMaster | GearMaster | Gear>)[row.api_id] = row;
  }
  const previousShips = g.ships;
  if (port && Array.isArray(rows.ships) || o.api === 'api_get_member/ship2') g.ships = {};
  if (Array.isArray(rows.ships)) for (const row of rows.ships) {
    if (!positive(row.api_id)) continue;
    const old = previousShips[row.api_id];
    g.ships[row.api_id] = { ...old, ...row, condAt: row.api_cond === undefined ? old?.condAt ?? null
      : at && old?.api_cond === row.api_cond && g.portReady ? old.condAt : at };
  }
  const previousDocks = g.repair;
  for (const key of ['fleets', 'repair', 'build'] as const) if (Array.isArray(rows[key])) {
    if (port || ['api_get_member/deck', 'api_get_member/ndock', 'api_get_member/kdock'].includes(o.api)) g[key] = {};
    for (const row of rows[key]) if (positive(row.api_id) && row.api_id <= 4) {
      g[key][row.api_id] = { ...g[key][row.api_id], ...row };
      if (key === 'fleets' && 'api_mission' in row && row.api_mission) g.away[row.api_id] = row.api_mission[0] !== 0;
    }
  }
  if (o.api === 'api_get_member/ndock' && Array.isArray(rows.repair)) {
    for (const dock of rows.repair) {
      const previous = previousDocks[dock.api_id];
      if (previous?.api_state > 0 && positive(previous.api_ship_id) &&
          (dock.api_state <= 0 || dock.api_ship_id !== previous.api_ship_id)) applyDockedRepair(g, previous.api_ship_id);
    }
  }
  if (o.api === 'api_req_hensei/change') {
    const f = g.fleets[num(o, 'api_id')], index = num(o, 'api_ship_idx'), id = num(o, 'api_ship_id');
    if (f?.api_ship && (id === -2 || Number.isInteger(index) && index >= 0 && index < 7)) {
      const affected = new Set([f]);
      if (id === -2) f.api_ship = f.api_ship.slice(0, 1);
      else if (id === -1) f.api_ship.splice(index, 1);
      else if (id > 0) {
        const old = f.api_ship[index] || -1;
        for (const other of Object.values(g.fleets)) {
          const i = other.api_ship?.indexOf(id) ?? -1;
          if (i >= 0 && other.api_ship) {
            if (other !== f && old <= 0) other.api_ship.splice(i, 1);
            else other.api_ship[i] = old;
            affected.add(other);
          }
        }
        f.api_ship[index] = id;
      }
      if ([...affected].some(fleet => hasRepairFlagship(g, fleet) === true)) g.anchorageStartedAt = observationAt;
    }
  }
  if (preset && Array.isArray(rows.fleets)) {
    const selected = g.fleets[presetSlot]?.api_ship?.filter(positive);
    if (selected?.length) {
      for (const fleet of Object.values(g.fleets)) {
        if (fleet.api_id !== presetSlot && fleet.api_ship?.some(id => selected.includes(id))) {
          fleet.api_ship = fleet.api_ship.filter(id => !selected.includes(id));
        }
      }
    }
  }
  const d = o.response.api_data as ApiData | undefined, id = num(o, 'api_deck_id');
  if (o.api === 'api_req_hensei/combined' && Number.isInteger(num(o, 'api_combined_type'))) {
    g.combinedFleet = num(o, 'api_combined_type') > 0;
  }
  if (o.api === 'api_req_map/start' && Number.isInteger(id) && id >= 1 && id <= 4) {
    g.away[id] = true;
    g.sortieFleets = id === 1 && g.combinedFleet ? [1, 2] : [id];
  }
  if (port && Array.isArray(rows.ships) && Array.isArray(rows.fleets) && Array.isArray(rows.repair)) {
    g.anchoragePortKnown = true;
    g.sortieFleets = [];
    if (typeof d?.api_combined_flag === 'number') g.combinedFleet = d.api_combined_flag > 0;
    if (g.anchorageStartedAt !== null && observationAt - g.anchorageStartedAt >= MIN_REPAIR) {
      const flagships = Object.values(g.fleets).map(fleet => hasRepairFlagship(g, fleet));
      if (flagships.includes(true)) g.anchorageStartedAt = observationAt;
      else if (flagships.every(flagship => flagship === false)) g.anchorageStartedAt = null;
    }
  }
  if (port && at && Array.isArray(rows.ships) && Array.isArray(rows.fleets) && Array.isArray(rows.repair)) {
    g.portReady = true;
    for (const f of rows.fleets) {
      const ps = portSupplyStatus(g, f);
      if (ps.valid) {
        const condChanged = f.api_ship?.some(id => previousShips[id] && previousShips[id]?.api_cond !== g.ships[id]?.api_cond);
        if (!g.portSupplyAt[f.api_id] || condChanged) g.portSupplyAt[f.api_id] = at;
      } else {
        delete g.portSupplyAt[f.api_id];
      }
    }
  }
  if (o.api === 'api_req_mission/start' && id >= 2 && id <= 4) {
    g.fleets[id] = { ...g.fleets[id], api_id: id, api_mission: [1, num(o, 'api_mission_id'), d?.api_complatetime || 0] };
    g.away[id] = true;
  }
  if (o.api === 'api_req_mission/return_instruction' && id >= 2 && id <= 4) {
    g.fleets[id] = { ...g.fleets[id], api_id: id, api_mission: Array.isArray(d?.api_mission) ? [...d.api_mission] : [1, 0, 0] };
  }
  if (o.api === 'api_req_mission/result' && id >= 2 && id <= 4) {
    g.fleets[id] = { ...g.fleets[id], api_id: id, api_mission: [0, 0, 0] }; g.away[id] = false;
  }
  for (const [kind, prefix, field] of [['repair', 'api_req_nyukyo/', 'api_ndock_id'], ['build', 'api_req_kousyou/', 'api_kdock_id']] as const) {
    const slot = num(o, field);
    if (!Number.isInteger(slot) || slot < 1 || slot > 4) continue;
    const start = kind === 'repair' ? 'start' : 'createship', speed = kind === 'repair' ? 'speedchange' : 'createship_speedchange';
    if (o.api === prefix + start || o.api === prefix + speed) {
      const subject = num(o, 'api_ship_id') || g[kind][slot]?.api_ship_id || 0;
      const repairMs = g.ships[subject]?.api_ndock_time;
      const complete = o.api === prefix + speed || num(o, 'api_highspeed') === 1 ||
        kind === 'repair' && positive(repairMs) && repairMs <= 60000;
      g[kind][slot] = { api_id: slot, api_state: complete ? kind === 'repair' ? 0 : 3 : kind === 'repair' ? 1 : 2,
        api_ship_id: subject, api_complete_time: !complete && kind === 'repair' && at && positive(repairMs) ? at + repairMs : 0 };
      if (kind === 'repair' && complete) applyDockedRepair(g, subject);
    }
    if (kind === 'build' && o.api === prefix + 'getship' && !Array.isArray(rows.build)) g.build[slot] = { api_id: slot, api_state: 0, api_complete_time: 0 };
  }
  return rows;
}

function applyDockedRepair(game: Game, id: number) {
  const ship = game.ships[id];
  if (ship && positive(ship.api_maxhp)) {
    ship.api_nowhp = ship.api_maxhp;
    ship.api_ndock_time = 0;
  }
}
export const FATIGUE_CYCLE = 180000;
const SUPPLY_SHIP_IDS = [996, 1002];

export function portSupplyStatus(game: Game, fleet?: Fleet): PortSupply {
  const ids = fleet?.api_ship?.filter(id => id > 0) || [];
  if (!ids.length) {
    return {
      placed: false, supplied: false, undamaged: false, condOk: false, notAway: false,
      valid: false, boost: 0, shipId: null, isKai: false, reason: '所属艦なし'
    };
  }
  let supplyShip = null, supplyMaster = null;
  for (let i = 0; i < Math.min(2, ids.length); i++) {
    const s = game.ships[ids[i]];
    const m = game.shipMasters[s?.api_ship_id];
    if (SUPPLY_SHIP_IDS.includes(s?.api_ship_id)) {
      supplyShip = s;
      supplyMaster = m;
      break;
    }
  }
  if (!supplyShip) {
    return {
      placed: false, supplied: false, undamaged: false, condOk: false, notAway: false,
      valid: false, boost: 0, shipId: null, isKai: false, reason: '給糧艦未配置'
    };
  }
  const placed = true;
  const maxFuel = supplyMaster?.api_fuel_max ?? 35;
  const maxBull = supplyMaster?.api_bull_max ?? 15;
  const supplied = Number.isFinite(supplyShip.api_fuel) && Number.isFinite(supplyShip.api_bull)
    ? (supplyShip.api_fuel >= maxFuel && supplyShip.api_bull >= maxBull)
    : false;
  const undamaged = (supplyShip.api_nowhp * 4 > supplyShip.api_maxhp * 3);
  const condOk = (supplyShip.api_cond >= 30);
  const docked = Object.values(game.repair || {}).some(d => d.api_state > 0 && d.api_ship_id === supplyShip.api_id);
  const away = Boolean(game.away?.[fleet?.api_id ?? 0] || fleet?.api_mission?.[0] !== 0);
  const notAway = !docked && !away;

  const valid = placed && supplied && undamaged && condOk && notAway;
  const isKai = supplyShip.api_ship_id === 1002;
  const boost = isKai ? 3 : 2;
  let reason = '給糧艦稼働中';
  if (!placed) reason = '給糧艦未配置';
  else if (!undamaged) reason = '給糧艦が小破以上（要修復）';
  else if (!supplied) reason = '給糧艦の補給不足（燃料・弾薬）';
  else if (!condOk) reason = '給糧艦の疲労（cond30未満）';
  else if (!notAway) reason = '給糧艦が入渠または遠征中';

  return {
    placed, supplied, undamaged, condOk, notAway,
    valid, boost, shipId: supplyShip.api_id, isKai, reason
  };
}

export function fatigueFor(game: Game, fleet: Fleet | undefined, target: number | null): Prediction {
  const pending: Prediction = { state: 'pending', endAt: null, detail: { reason: '母港の情報待ち', target } };
  if (target === null) return { ...pending, detail: { reason: '目標未設定', target } };
  const ids = fleet?.api_ship?.filter(id => id > 0);
  if (!fleet || !ids) return pending;
  if (!ids.length) return { state: 'empty', endAt: null, detail: { target } };
  if (!game.portReady || game.away[fleet.api_id] || fleet.api_mission?.[0] !== 0) return pending;
  const ships = ids.map(id => game.ships[id]);
  if (ships.some(s => !s || !Number.isInteger(s.api_cond) || s.api_cond < 0 || s.api_cond > 100 || !s.condAt || Object.values(game.repair).some(d => d.api_state > 0 && d.api_ship_id === s.api_id))) return pending;

  const minCond = Math.min(...ships.map(s => s.api_cond));
  const portSupply = portSupplyStatus(game, fleet);
  if (minCond >= target) return { state: 'complete', endAt: null, detail: { minCond, target, portSupply } };

  const baseAt = Math.max(...ships.map(s => s.condAt ?? 0));
  const startAt = (portSupply.valid && game.portSupplyAt?.[fleet.api_id]) ? game.portSupplyAt[fleet.api_id] : baseAt;
  const simShips = ships.map(s => ({
    id: s.api_id,
    isSupplyShip: s.api_id === portSupply.shipId,
    cond: s.api_cond,
    shipTarget: !portSupply.valid ? Math.min(target, 49) : (s.api_id === portSupply.shipId ? Math.min(target, 49) : target)
  }));

  if (simShips.every(s => s.cond >= s.shipTarget)) {
    return { state: 'complete', endAt: null, detail: { startAt, minCond, target, portSupply, stoppedAt49: !portSupply.valid && target > 49 } };
  }

  let elapsedMinutes = 0;
  let reached = false;
  const STEP_MIN = 3;
  const MAX_MINUTES = 360;

  while (elapsedMinutes < MAX_MINUTES) {
    elapsedMinutes += STEP_MIN;
    for (const s of simShips) {
      if (s.cond < 49) s.cond = Math.min(49, s.cond + 3);
    }
    if (portSupply.valid && (elapsedMinutes % 15 === 0)) {
      for (const s of simShips) {
        if (!s.isSupplyShip && s.cond < 54) s.cond = Math.min(54, s.cond + portSupply.boost);
      }
    }
    if (simShips.every(s => s.cond >= s.shipTarget)) {
      reached = true;
      break;
    }
  }

  const endAt = reached ? startAt + elapsedMinutes * 60 * 1000 : null;
  return {
    state: reached ? 'active' : 'pending',
    endAt,
    detail: {
      startAt,
      minCond,
      target,
      cycleMs: FATIGUE_CYCLE,
      portSupply,
      simMinutes: elapsedMinutes,
      stoppedAt49: !portSupply.valid && target > 49
    }
  };
}

export const MIN_REPAIR = 1200000;
const REPAIR_MINUTE = 60000;

export function repairProgress(ship: RepairShip, startAt: number, now: number) {
  const missing = ship.maxHp - ship.hp;
  const minuteCeil = (ms: number) => Math.ceil(ms / REPAIR_MINUTE) * REPAIR_MINUTE;
  const repairMs = Math.max(1, minuteCeil((ship.repairMs - 30000) * (ship.timeMod ?? 1)));
  const tickMs = Math.ceil(repairMs / missing);
  const elapsed = Math.floor((now - startAt) / REPAIR_MINUTE) * REPAIR_MINUTE;
  const healedAfter = (ms: number) => ms < MIN_REPAIR ? 0 : Math.min(missing, Math.max(1, Math.floor(ms / tickMs)));
  const healed = healedAfter(elapsed);
  const healedAt20 = healedAfter(MIN_REPAIR);
  const finishAt = startAt + (healedAt20 === missing ? MIN_REPAIR : minuteCeil(tickMs * missing));
  const nextAt = healed === missing ? null : startAt + (healed === 0
    ? MIN_REPAIR
    : minuteCeil((healed + 1) * tickMs));
  return { ...ship, finishAt, healedAt20, hpNow: ship.hp + healed, nextAt };
}

export function anchorageCompletionGroups(ships: RepairProgress[], firstAt: number) {
  const grouped = new Map<number, RepairProgress[]>();
  for (const ship of ships) {
    if (ship.finishAt <= firstAt) continue;
    const group = grouped.get(ship.finishAt);
    if (group) group.push(ship);
    else grouped.set(ship.finishAt, [ship]);
  }
  return [...grouped].sort(([a], [b]) => a - b);
}

function repairFacilities(game: Game, ship: Game['ships'][number]): number | undefined {
  if (!Array.isArray(ship.api_slot)) return undefined;
  let count = 0;
  for (const id of [...ship.api_slot, ship.api_slot_ex ?? -1].filter(positive)) {
    const gear = game.gears[id], type = game.gearMasters[gear?.api_slotitem_id]?.api_type?.[2];
    if (type === undefined) return undefined;
    if (type === 31) count++;
  }
  return count;
}

function isRepairShip(game: Game, id: number | undefined): boolean | undefined {
  if (!positive(id)) return false;
  const ship = game.ships[id], master = game.shipMasters[ship?.api_ship_id];
  if (!ship || !master) return undefined;
  if (master.api_stype !== 19) return false;
  if (master.api_ctype === 49) return true;
  const facilities = repairFacilities(game, ship);
  return facilities === undefined || facilities === 0 && master.api_ctype === undefined ? undefined : facilities > 0;
}

function hasRepairFlagship(game: Game, fleet?: Fleet): boolean | undefined {
  return fleet?.api_ship ? isRepairShip(game, fleet.api_ship[0]) : undefined;
}

export function akashiFor(game: Game, fleet: Fleet | undefined, now: number): Prediction {
  const pending: Prediction = { state: 'pending', endAt: null, detail: { reason: '母港・艦情報待ち' } };
  const empty: Prediction = { state: 'empty', endAt: null, detail: {} };
  if (!fleet?.api_ship) return pending;
  if (game.sortieFleets.includes(fleet.api_id) || game.away[fleet.api_id] || (fleet.api_mission?.[0] ?? 0) !== 0) return empty;
  if (!game.anchoragePortKnown) return pending;
  const docked = (id: number) => Object.values(game.repair).some(d => d.api_state > 0 && d.api_ship_id === id);
  const shipSlots = (id: number | undefined) => {
    if (!positive(id)) return 0;
    const ship = game.ships[id], master = game.shipMasters[ship?.api_ship_id];
    if (!ship || !master) return undefined;
    if (master.api_stype !== 19 || docked(id)) return 0;
    if (!Number.isSafeInteger(ship.api_nowhp) || !positive(ship.api_maxhp)) return undefined;
    if (ship.api_nowhp * 2 <= ship.api_maxhp) return 0;
    const facilities = repairFacilities(game, ship);
    if (facilities === undefined || master.api_ctype === undefined) return undefined;
    return facilities + (master.api_ctype === 49 ? 2 : 0);
  };
  const firstSlots = shipSlots(fleet.api_ship[0]);
  if (firstSlots === undefined) return pending;
  if (!firstSlots) return empty;
  const secondSlots = shipSlots(fleet.api_ship[1]);
  if (secondSlots === undefined) return pending;
  const tandem = isRepairShip(game, fleet.api_ship[1]);
  if (tandem === undefined) return pending;
  const timeMod = tandem ? 0.85 : 1;
  const targets: RepairShip[] = [];
  for (const id of fleet.api_ship.slice(0, firstSlots + secondSlots).filter(positive)) {
    if (docked(id)) continue;
    const ship = game.ships[id];
    if (!ship || !Number.isSafeInteger(ship.api_nowhp) || !positive(ship.api_maxhp)) return pending;
    if (ship.api_nowhp * 2 <= ship.api_maxhp || ship.api_nowhp >= ship.api_maxhp) continue;
    targets.push({ id, name: game.shipMasters[ship.api_ship_id]?.api_name || `艦ID ${id}`,
      hp: ship.api_nowhp, maxHp: ship.api_maxhp, repairMs: ship.api_ndock_time, timeMod });
  }
  if (!targets.length) return empty;
  const startAt = game.anchorageStartedAt;
  const anchorageEligible = true;
  if (startAt === null || targets.some(ship => !positive(ship.repairMs))) {
    return { ...pending, detail: { anchorageEligible, reason: startAt === null ? '開始時刻未確認' : '修理時間未確認' } };
  }
  const ships = targets.map(ship => repairProgress(ship, startAt, now));
  return { state: 'active', endAt: Math.max(...ships.map(ship => ship.finishAt)),
    detail: { anchorageEligible, startAt, firstAt: startAt + MIN_REPAIR, cycleMs: MIN_REPAIR, timeMod, ships } };
}

export function targetFor(settings: CalculationSettings, slot: number) {
  return Object.hasOwn(settings.fatigueTargets, slot) ? settings.fatigueTargets[slot] : settings.fatigueTarget;
}
