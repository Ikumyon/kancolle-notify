import type { CentralTimer } from '@kancolle-notify/contract';
import type { ComputedTimersBundle, ExtensionViews, FdiEvaluation, GameState, ReservationSyncStatus } from './types.ts';
import type { Runtime } from '../storage/idb.ts';
import type { ExtensionLocalConfig } from '../storage/config.ts';

// ポップアップの艦隊表示に関係しない予備艦とマスターを転送しない。
function fleetState(game: GameState): GameState {
  const view = {
    ...game, ships: {}, gears: {}, masterGears: {}, masterMissions: {}, masterShips: {},
  } as GameState;
  for (const fleet of Object.values(game.fleets)) {
    const mission = game.masterMissions[fleet.mission[1]];
    if (mission) view.masterMissions[mission.id] = mission;
    for (const id of fleet.ships) {
      const ship = game.ships[id];
      if (!ship) continue;
      view.ships[id] = ship;
      const master = game.masterShips[ship.shipId];
      if (master) view.masterShips[master.id] = master;
      for (const gearId of [...ship.slots, ship.slotEx]) {
        const gear = game.gears[gearId];
        if (!gear) continue;
        view.gears[gearId] = gear;
        const type = game.masterGears[gear.slotitemId];
        if (type) view.masterGears[type.id] = type;
      }
    }
  }
  return view;
}

export function buildView(
  view: keyof ExtensionViews, runtime: Runtime, cfg: ExtensionLocalConfig, bundle: ComputedTimersBundle,
  fdi: FdiEvaluation, collectorActive: boolean, collectorError: string | null,
): ExtensionViews[keyof ExtensionViews] {
  const { game, slots, session } = runtime;
  const { serverUrl, cloudSettings, fdiSettings, timeMode } = cfg;
  const connected = Boolean(serverUrl && cfg.deviceToken);
  const initialized = connected && session.initialized;
  const manualTimers = runtime.manual.filter(t => t.state === 'active' && (t.endAt ?? 0) > Date.now());
  const items = Object.values(slots);
  const pendingCount = items.filter(s => s.sending || s.next).length;
  const conflict = items.some(s => s.conflict);
  const syncError = session.error ?? (conflict ? '他の端末の変更を保持しています。対象枠の再観測を待っています。' : null);
  const settings = { connected, initialized, serverUrl, cloudSettings, fdiSettings, manualTimers, syncError };
  if (view === 'settings') return settings;
  const syncStatus: ReservationSyncStatus = session.error ? (session.retryAt ? 'retrying' : 'failed')
    : !initialized ? 'unconfirmed' : items.some(s => s.sending) ? 'sending' : pendingCount ? 'queued'
    : conflict ? 'unconfirmed' : 'confirmed';
  const timerStatuses: Record<string, ReservationSyncStatus> = {};
  for (const timer of bundle.timers) {
    const slot = slots[timer.id];
    timerStatuses[timer.id] = slot?.sending || slot?.next ? syncStatus :
      !initialized || slot?.conflict || timer.state === 'pending' ? 'unconfirmed' : 'confirmed';
  }
  const timers = bundle.timers;
  const panel = { connected, collectorActive, collectorError, lastObservedAt: game.lastObservedAt,
    pendingCount, syncError, syncStatus, timerStatuses, timers };
  if (view === 'panel') return { ...panel, hideBuildName: cloudSettings.hideBuildName };
  const notificationTimers: CentralTimer[] | null = initialized
    ? items.flatMap(s => s.current ? [s.current] : []).concat(manualTimers) : null;
  return { ...settings, ...panel, notificationTimers, akashiDetails: bundle.akashiDetails,
    fatigueDetails: bundle.fatigueDetails, gameState: fleetState(game), fdiEvaluation: fdi, timeMode };
}
