import { useState } from 'react';
import { fleetSlots } from './contracts';
import type { DashboardView, DockView, FleetView, PortSupply, Prediction } from './contracts';
import { defaultCalculationSettings } from './core/calculation-settings';
import { statusLabels, time } from './core/display';
import { portSupplyStatus, emptyGame, repairProgress, MIN_REPAIR } from './core/recovery';
import { call, errorText, mount, useClock, useLiveView } from './ui';

type ClockMode = 'remaining' | 'absolute';
type Clock = { mode: ClockMode; now: number };
type TimerKindKey = 'fatigue' | 'anchorage' | 'expedition' | 'repair' | 'build';
type IconName = 'anchor' | 'clock' | 'wrench' | 'check' | 'send' | 'calendar' | 'gear' | 'warn' | 'x';

interface ActiveTimerItem {
  id: string;
  kind: TimerKindKey;
  badge: string;
  title: string;
  sub: string;
  endAt: number;
  targetKey: string;
}

const unknownTimer: Prediction = { state: 'pending', endAt: null, detail: { reason: '未観測' } };
const initialDocks: DockView[] = fleetSlots.map(slot => ({ slot, state: null, name: '', endAt: null }));
const initialView: DashboardView = {
  configured: false, collector: false, observedAt: null, now: 0, error: '',
  settings: defaultCalculationSettings(),
  fleets: fleetSlots.map(slot => ({
    slot, name: '', mission: null, missionName: '', minCond: null, target: null, ships: [],
    fatigue: unknownTimer, portSupply: portSupplyStatus(emptyGame()),
  })),
  repair: initialDocks, build: initialDocks, akashi: [], sending: 0,
};

function Icon({ name, size = 13 }: { name: IconName; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };
  if (name === 'anchor') {
    return <svg {...common}><circle cx="12" cy="5" r="3" /><line x1="12" y1="22" x2="12" y2="8" /><path d="M5 12H2a10 10 0 0 0 20 0h-3" /></svg>;
  }
  if (name === 'clock') {
    return <svg {...common}><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></svg>;
  }
  if (name === 'wrench') {
    return <svg {...common}><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" /></svg>;
  }
  if (name === 'check') {
    return <svg {...common}><polyline points="20 6 9 17 4 12" /></svg>;
  }
  if (name === 'send') {
    return <svg {...common}><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></svg>;
  }
  if (name === 'calendar') {
    return <svg {...common}><rect x="3" y="4" width="18" height="18" rx="2" ry="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" /></svg>;
  }
  if (name === 'gear') {
    return <svg {...common}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>;
  }
  if (name === 'warn') {
    return <svg {...common}><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" /><line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" /></svg>;
  }
  return <svg {...common}><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>;
}

function formatRemaining(endAt: number, now: number) {
  const seconds = Math.max(0, Math.ceil((endAt - now) / 1000));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor(seconds / 60) % 60;
  const s = seconds % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatClock(endAt: number | null | undefined, clock: Clock) {
  if (typeof endAt !== 'number' || !Number.isFinite(endAt)) return '—';
  if (clock.mode === 'absolute') return time(endAt).split(' ').at(-1) || time(endAt);
  return formatRemaining(endAt, clock.now);
}

function nextAnchorageTick(repair: Prediction, now: number): number | null {
  const { startAt, firstAt } = repair.detail;
  if (repair.state !== 'active' || startAt === undefined || firstAt === undefined || repair.endAt == null) return null;
  const tick = now < firstAt
    ? firstAt
    : startAt + Math.max(1, Math.floor((now - startAt) / MIN_REPAIR) + 1) * MIN_REPAIR;
  return Math.min(tick, repair.endAt);
}

function ClockValue({ endAt, clock, className }: { endAt: number | null | undefined; clock: Clock; className?: string }) {
  if (typeof endAt !== 'number' || !Number.isFinite(endAt)) {
    return <span className={className}>—</span>;
  }
  return <time className={className} dateTime={new Date(endAt).toISOString()} title={time(endAt)}>
    {formatClock(endAt, clock)}
  </time>;
}

function collectActiveTimers(data: DashboardView, clock: Clock): ActiveTimerItem[] {
  const items: ActiveTimerItem[] = [];
  for (const fleet of data.fleets) {
    const missionEnd = fleet.mission?.[2];
    if (fleet.slot >= 2 && (fleet.mission?.[0] ?? 0) > 0 && typeof missionEnd === 'number' && missionEnd > 0) {
      items.push({
        id: `expedition:${fleet.slot}`,
        kind: 'expedition',
        badge: '遠征',
        title: `第${fleet.slot}艦隊`,
        sub: fleet.missionName || '遠征中',
        endAt: missionEnd,
        targetKey: `fleet-${fleet.slot}`,
      });
    }
    if (fleet.fatigue.state === 'active' && typeof fleet.fatigue.endAt === 'number') {
      const supplyLabel = fleet.target != null && fleet.target >= 50 && fleet.portSupply.valid ? '母港給糧' : '自然回復';
      const condRange = fleet.minCond != null && fleet.target != null ? ` ${fleet.minCond} → ${fleet.target}` : '';
      items.push({
        id: `fatigue:${fleet.slot}`,
        kind: 'fatigue',
        badge: '疲労',
        title: `第${fleet.slot}艦隊`,
        sub: `${supplyLabel}${condRange}`,
        endAt: fleet.fatigue.endAt,
        targetKey: `fleet-${fleet.slot}`,
      });
    }
  }
  for (const akashi of data.akashi) {
    const nextEnd = nextAnchorageTick(akashi, clock.now);
    if (nextEnd !== null && typeof akashi.endAt === 'number') {
      items.push({
        id: `anchorage:${akashi.slot}`,
        kind: 'anchorage',
        badge: '泊地',
        title: `第${akashi.slot}艦隊`,
        sub: `次回回復（全回復 ${formatClock(akashi.endAt, clock)}）`,
        endAt: nextEnd,
        targetKey: `fleet-${akashi.slot}`,
      });
    }
  }
  for (const dock of data.repair) {
    if (dock.state !== null && dock.state > 0 && typeof dock.endAt === 'number') {
      items.push({
        id: `repair:${dock.slot}`,
        kind: 'repair',
        badge: '入渠',
        title: `#${dock.slot} ${dock.name || '修理中'}`,
        sub: `入渠ドック #${dock.slot}`,
        endAt: dock.endAt,
        targetKey: `dock-ndock-${dock.slot}`,
      });
    }
  }
  for (const dock of data.build) {
    if (dock.state !== null && dock.state > 0 && dock.state !== 3 && typeof dock.endAt === 'number') {
      items.push({
        id: `build:${dock.slot}`,
        kind: 'build',
        badge: '建造',
        title: `#${dock.slot} ${dock.name || '建造中'}`,
        sub: `建造ドック #${dock.slot}`,
        endAt: dock.endAt,
        targetKey: `dock-kdock-${dock.slot}`,
      });
    }
  }
  items.sort((a, b) => a.endAt - b.endAt);
  return items;
}

function condBadgeClass(cond: number) {
  if (cond >= 50) return 'cond-sparkle';
  if (cond === 49) return 'cond-normal';
  if (cond >= 30) return 'cond-tired';
  return 'cond-exhausted';
}

function Supply({ supply, close }: { supply: PortSupply; close?: () => void }) {
  const checks = [
    [supply.placed, supply.isKai ? '給糧艦改 1・2番艦' : '給糧艦 1・2番艦'],
    [supply.supplied, '燃料・弾薬満タン'],
    [supply.undamaged, '小破未満'],
    [supply.condOk, 'cond 30以上'],
    [supply.notAway, '非入渠・非遠征'],
  ] as const;
  return <div className="dash-supply">
    <div className="dash-supply-head">
      <span className="dash-supply-reason">
        <Icon name={supply.valid ? 'check' : 'warn'} size={12} />
        <strong>母港給糧</strong>
        <span>{supply.reason}</span>
      </span>
      {close && <button type="button" className="dash-supply-close" onClick={close} aria-label="給糧確認を閉じる">49に戻す</button>}
    </div>
    <ul className="dash-checklist">
      {checks.map(([ok, label]) => <li key={label} data-ok={ok}>
        <Icon name={ok ? 'check' : 'x'} size={11} />
        <span>{label}</span>
      </li>)}
    </ul>
  </div>;
}

function FleetShips({ ships, repair, clock, isObserved }: {
  ships: FleetView['ships'];
  repair?: Prediction;
  clock: Clock;
  isObserved: boolean;
}) {
  const repairingShips = repair?.state === 'active' ? repair.detail.ships : undefined;
  const byId = new Map(repairingShips?.map(ship => [ship.id, ship]));
  const startAt = repair?.detail.startAt;
  const nextTick = startAt === undefined ? null
    : startAt + Math.max(1, Math.floor((clock.now - startAt) / MIN_REPAIR) + 1) * MIN_REPAIR;
  const placeholderCount = Math.max(0, 6 - ships.length);
  const gridLabel = !ships.length
    ? (isObserved ? '所属艦なし' : '艦隊未観測')
    : '艦別の耐久・condと泊地修理の見込み';

  return <div className="ship-grid" aria-label={gridLabel}>
    {ships.map(ship => {
      const repairing = byId.get(ship.id);
      const current = repairing && startAt !== undefined ? repairProgress(repairing, startAt, clock.now) : undefined;
      const next = repairing && startAt !== undefined && nextTick !== null ? repairProgress(repairing, startAt, nextTick) : undefined;
      const hpNow = current?.hpNow ?? ship.hp;
      const maxHp = ship.maxHp;
      const increases = current !== undefined && next !== undefined && next.hpNow > current.hpNow;
      const hasHpBar = typeof hpNow === 'number' && typeof maxHp === 'number' && maxHp > 0;
      const nowPct = hasHpBar ? Math.max(0, Math.min(100, (hpNow / maxHp) * 100)) : 0;
      const projPct = hasHpBar && increases && next ? Math.max(nowPct, Math.min(100, (next.hpNow / maxHp) * 100)) : nowPct;
      const hasCond = typeof ship.cond === 'number' && Number.isInteger(ship.cond);

      return <div key={ship.id} className={`ship-cell${increases ? ' is-healing' : ''}`}>
        <div className="ship-cell-top">
          <span className="ship-name" title={ship.name}>{ship.name}</span>
          <span className="ship-metrics">
            {hasCond && <span className={`ship-cond tabular ${condBadgeClass(ship.cond!)}`} title={`cond ${ship.cond}`}>{ship.cond}</span>}
            <span className="ship-hp tabular">
              {hpNow ?? '—'}
              {increases && next && <>→<span className="hp-heal-target">{next.hpNow}</span></>}
              /{maxHp ?? '—'}
            </span>
          </span>
        </div>
        {hasHpBar && <div className="hp-bar">
          {increases && <div className="hp-bar-proj" style={{ width: `${projPct}%` }} />}
          <div className="hp-bar-now" style={{ width: `${nowPct}%` }} />
        </div>}
      </div>;
    })}
    {Array.from({ length: placeholderCount }, (_, index) => isObserved
      ? <div key={`empty-${index}`} className="ship-cell is-placeholder is-empty-slot" aria-hidden="true">
        <div className="ship-cell-top">
          <span className="ship-name">—</span>
          <span className="ship-hp tabular">—/—</span>
        </div>
        <div className="hp-bar" />
      </div>
      : <div key={`skeleton-${index}`} className="ship-cell is-placeholder" aria-hidden="true">
        <div className="ship-cell-top">
          <span className="skeleton-bar skeleton-name" />
          <span className="ship-metrics">
            <span className="skeleton-bar skeleton-cond" />
            <span className="skeleton-bar skeleton-hp" />
          </span>
        </div>
        <div className="hp-bar" />
      </div>)}
  </div>;
}

function FleetCard({ fleet, repair, clock, presets, ready, busy, linked, fdiEnabled, fdiLocked, fdiManual, onHover, setTarget, onToggleFdiLock }: {
  fleet: FleetView;
  repair?: Prediction;
  clock: Clock;
  presets: number[];
  ready: boolean;
  busy: boolean;
  linked: boolean;
  fdiEnabled: boolean;
  fdiLocked: boolean;
  fdiManual: boolean;
  onHover: (key: string | null) => void;
  setTarget: (slot: number, target: number | null, reset?: boolean) => void;
  onToggleFdiLock: (slot: number) => void;
}) {
  const isObserved = Boolean(fleet.name || fleet.mission || fleet.ships.length);
  const isAway = (fleet.mission?.[0] ?? 0) > 0;
  const anchorageNext = repair ? nextAnchorageTick(repair, clock.now) : null;
  const isAnchorage = !isAway && anchorageNext !== null;
  const isFatigue = !isAway && fleet.fatigue.state === 'active' && typeof fleet.fatigue.endAt === 'number';
  const stateClass = isAway ? 'fleet-expedition' : isAnchorage ? 'fleet-anchorage' : isFatigue ? 'fleet-fatigue' : 'fleet-standby';
  const choices = [...new Set([...presets, ...(fleet.target === null ? [] : [fleet.target])])];
  const showSupply = (fleet.target ?? 0) >= 50 || fleet.portSupply.placed;
  const showCustomName = Boolean(fleet.name && fleet.name !== `第${fleet.slot}艦隊`);
  const fatigueLabel = fleet.target != null && fleet.target >= 50 && fleet.portSupply.valid ? '母港給糧' : '自然回復';
  const fleetKey = `fleet-${fleet.slot}`;

  return <article
    className={`fleet-card ${stateClass}${linked ? ' is-linked' : ''}`}
    onMouseEnter={() => onHover(fleetKey)}
    onMouseLeave={() => onHover(null)}
  >
    <header className="fleet-head">
      <div className="fleet-head-left">
        <span className="fleet-name">第{fleet.slot}艦隊</span>
        {showCustomName && <span className="fleet-custom-name">{fleet.name}</span>}
        {!isObserved && <span className="status-badge status-unknown">未観測</span>}
        {isObserved && isAway && <>
          <span className="status-badge status-expedition">遠征中</span>
          <span className="fleet-mission">
            <span>{fleet.missionName || '遠征中'}</span>
            {typeof fleet.mission?.[2] === 'number' && fleet.mission[2] > 0 && (
              <ClockValue endAt={fleet.mission[2]} clock={clock} className="fleet-mission-clock tabular" />
            )}
          </span>
        </>}
        {isObserved && !isAway && <>
          {isAnchorage && <span className="status-badge status-anchorage">泊地修理</span>}
          {isFatigue && <span className="status-badge status-fatigue">疲労回復</span>}
          {!isAnchorage && !isFatigue && <span className="status-badge status-standby">待機</span>}
          {isAnchorage && (
            <span className="fleet-mission">
              <span>次回回復</span>
              <ClockValue endAt={anchorageNext} clock={clock} className="fleet-meta-clock-anchorage tabular" />
            </span>
          )}
          {isFatigue && (
            <span className="fleet-mission">
              <span>{fatigueLabel}</span>
              <ClockValue endAt={fleet.fatigue.endAt} clock={clock} className="fleet-meta-clock-fatigue tabular" />
            </span>
          )}
          {!isAnchorage && !isFatigue && fleet.ships.length > 0 && (
            <span className="fleet-mission">出撃可</span>
          )}
        </>}
        {fleet.ships.length > 0 && <span className="ship-count tabular">({fleet.ships.length}隻)</span>}
        {fdiEnabled && fdiLocked && <span className="status-badge status-fdi">FDI保護</span>}
      </div>

      <div className="fleet-head-right">
        <div className="cond-readout tabular">
          <span className="label">cond</span>
          {isFatigue && fleet.minCond != null && fleet.target != null
            ? <span className="cond-recovering">{fleet.minCond} → {fleet.target}</span>
            : <span>{fleet.minCond ?? '—'}</span>}
        </div>
        <div className="cond-targets" role="group" aria-label={`第${fleet.slot}艦隊の疲労目標`}>
          <span className="cond-targets-label">目標</span>
          <span className="cond-segment">
            {choices.map(target => <button
              key={target}
              type="button"
              className="cond-pill tabular"
              aria-pressed={target === fleet.target}
              disabled={!ready || busy}
              onClick={() => setTarget(fleet.slot, fleet.target === target ? null : target)}
            >{target}</button>)}
          </span>
        </div>
        <button
          type="button"
          className="cond-pill"
          aria-pressed={fdiManual}
          disabled={!ready || busy}
          onClick={() => onToggleFdiLock(fleet.slot)}
          title="この艦隊を手動で進発ロック"
        >{fdiManual ? 'ロック中' : 'ロック'}</button>
      </div>
    </header>

    {showSupply && <Supply
      supply={fleet.portSupply}
      close={(fleet.target ?? 0) >= 50 && !fleet.portSupply.valid && !busy
        ? () => setTarget(fleet.slot, 49, true)
        : undefined}
    />}

    <FleetShips ships={fleet.ships} repair={repair} clock={clock} isObserved={isObserved} />
  </article>;
}

function DockSection({ title, build = false, docks, clock, linkedKey, onHover }: {
  title: string;
  build?: boolean;
  docks: DockView[];
  clock: Clock;
  linkedKey: string | null;
  onHover: (key: string | null) => void;
}) {
  const openCount = docks.filter(d => d.state !== null && d.state >= 0).length;
  const activeCount = docks.filter(d => d.state !== null && d.state > 0).length;
  const countText = openCount > 0 ? `${activeCount}/${openCount}` : '—';

  return <div className="dock-group">
    <div className="dock-row-head">
      <span className="dock-title-wrap">{title}</span>
      <span className="dock-count tabular">{countText}</span>
    </div>
    <div className="dock-list">
      {docks.map(dock => {
        const active = dock.state !== null && dock.state > 0;
        const complete = build && dock.state === 3;
        let label = '修理中';
        let stateClass = 'dock-state-repair';
        let rowClass = '';
        if (dock.state === null) {
          label = '未観測';
          stateClass = 'dock-state-locked';
          rowClass = 'is-locked';
        } else if (dock.state < 0) {
          label = '未開放';
          stateClass = 'dock-state-locked';
          rowClass = 'is-locked';
        } else if (dock.state === 0) {
          label = '空き';
          stateClass = 'dock-state-empty';
          rowClass = 'is-empty';
        } else if (complete) {
          label = '完了';
          stateClass = 'dock-state-complete';
        } else if (build) {
          label = '建造中';
          stateClass = 'dock-state-build';
        }

        const linkKey = active && !complete && dock.endAt ? `dock-${build ? 'kdock' : 'ndock'}-${dock.slot}` : null;
        const shipLabel = active || complete ? (dock.name || '—') : '—';
        const timeClass = complete ? 'clock-anchorage' : build ? 'clock-build' : 'clock-repair';

        return <div
          key={dock.slot}
          className={`dock-row ${rowClass}${linkKey && linkedKey === linkKey ? ' is-linked' : ''}`}
          onMouseEnter={linkKey ? () => onHover(linkKey) : undefined}
          onMouseLeave={linkKey ? () => onHover(null) : undefined}
        >
          <span className="dock-slot tabular">#{dock.slot}</span>
          <span className={`dock-state ${stateClass}`}>{label}</span>
          <span className="dock-ship" title={shipLabel}>{shipLabel}</span>
          {active && !complete && dock.endAt
            ? <ClockValue endAt={dock.endAt} clock={clock} className={`dock-time ${timeClass} tabular`} />
            : <span className="dock-time tabular">{complete ? '完了' : '—'}</span>}
        </div>;
      })}
    </div>
  </div>;
}

function Dashboard() {
  const { snapshot, error } = useLiveView('popup');
  const [mode, setMode] = useState<ClockMode>('remaining');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [linkedKey, setLinkedKey] = useState<string | null>(null);
  const tick = useClock();
  const data = snapshot?.data ?? initialView;
  const clock: Clock = { mode, now: snapshot ? data.now + Math.max(0, performance.now() - snapshot.receivedAt) : tick };

  async function setTarget(slot: number, target: number | null, reset = false) {
    setBusy(true);
    try {
      await call('calculation-settings', { patch: { fatigueTargets: { [slot]: target } } });
      setNotice(reset ? `給糧条件未達成のため、第${slot}艦隊の目標を49に設定しました。`
        : `第${slot}艦隊の疲労目標を保存しました。`);
    } catch (err) {
      setNotice(`疲労目標を保存できません。 ${errorText(err)}`);
    } finally {
      setBusy(false);
    }
  }

  async function toggleFdiLock(slot: number) {
    setBusy(true);
    try {
      const current = data.fdi?.manualLockedFleets ?? [];
      const next = current.includes(slot) ? current.filter(id => id !== slot) : [...current, slot];
      const res = (await chrome.runtime.sendMessage({
        type: 'fdi-settings',
        patch: { manualLockedFleets: next },
      })) as { error?: string } | undefined;
      if (res?.error) throw new Error(res.error);
      setNotice(current.includes(slot) ? `第${slot}艦隊の手動ロックを解除しました。` : `第${slot}艦隊を手動ロックしました。`);
    } catch (err) {
      setNotice(`手動ロックを変更できません。 ${errorText(err)}`);
    } finally {
      setBusy(false);
    }
  }

  const last = data.latestReceipt;
  const sendState = !snapshot ? '読み込み中' : !data.configured ? '中央サーバー未設定'
    : data.sending ? `送信待ち・送信中 ${data.sending}件`
    : last ? statusLabels[last.status] + (last.receivedAt ? ' ' + time(last.receivedAt) : '') : '送信履歴なし';

  const activeTimers = collectActiveTimers(data, clock);
  const visibleTimers = activeTimers.slice(0, 4);
  const timerSubtitle = activeTimers.length > 4 ? `直近4件 / 全${activeTimers.length}件` : `${activeTimers.length}件`;

  return <main className="dashboard">
    <div className="dash-app">
      <header className="dash-topbar">
        <div className="dash-topbar-left">
          <h1>
            <span className="dash-brand-icon"><Icon name="anchor" size={17} /></span>
            <span>艦これ 終了予定通知</span>
          </h1>
          <div className="observe-status tabular">
            <span className={`live-dot${data.collector ? '' : ' is-idle'}`} aria-hidden="true" />
            <span>{data.collector ? '観測中' : '観測待ち'} {data.observedAt ? time(data.observedAt) : '未観測'}</span>
            <span aria-hidden="true">・</span>
            <span className="sync-badge" role="status">
              <span className="sync-icon"><Icon name="check" size={12} /></span>
              <span>{sendState}</span>
            </span>
          </div>
        </div>

        <div className="dash-topbar-right">
          <div className="dash-segmented" role="group" aria-label="時刻表示">
            <button type="button" aria-pressed={mode === 'remaining'} onClick={() => setMode('remaining')}>残り時間</button>
            <button type="button" aria-pressed={mode === 'absolute'} onClick={() => setMode('absolute')}>終了時刻</button>
          </div>
          <span className="dash-divider" aria-hidden="true" />
          <nav className="dash-actions" aria-label="関連画面">
            <a href="panel.html" target="_blank" rel="noreferrer" className="dash-action-btn btn-primary-soft"><Icon name="send" size={13} /> 観測・送信</a>
            <a href="settings.html#reservations" target="_blank" rel="noreferrer" className="dash-action-btn"><Icon name="calendar" size={13} /> 手動予約</a>
            <a href="settings.html" target="_blank" rel="noreferrer" className="dash-action-btn"><Icon name="gear" size={13} /> 設定</a>
          </nav>
        </div>
      </header>

      {(error || data.error) && <p className="warning" role="alert">観測情報を取得できません。 {error || data.error}</p>}
      {notice && <p className="feedback" role="status">{notice}</p>}

      <div className="dash-workspace">
        <section className="pane-timers dash-card" aria-label="稼働中タイマー">
          <div className="dash-card-header">
            <span className="dash-card-title"><Icon name="clock" size={14} /> ACTIVE TIMERS</span>
            <span className="dash-card-subtitle tabular">{timerSubtitle}</span>
          </div>
          <div className="timer-list" aria-label={visibleTimers.length === 0 ? '稼働中のタイマーなし' : undefined}>
            {visibleTimers.map(item => <div
              key={item.id}
              className={`timer-item timer-${item.kind}${linkedKey === item.targetKey ? ' is-linked' : ''}`}
              onMouseEnter={() => setLinkedKey(item.targetKey)}
              onMouseLeave={() => setLinkedKey(null)}
            >
              <div className="timer-row-top">
                <div className="timer-label-group">
                  <span className={`kind-badge kind-${item.kind}`}>{item.badge}</span>
                  <span className="timer-target-name" title={item.title}>{item.title}</span>
                </div>
                <ClockValue endAt={item.endAt} clock={clock} className={`timer-clock clock-${item.kind} tabular`} />
              </div>
              <div className="timer-sub" title={item.sub}>{item.sub}</div>
            </div>)}
            {Array.from({ length: Math.max(0, 4 - visibleTimers.length) }, (_, index) => (
              <div key={`timer-ph-${index}`} className="timer-item is-placeholder" aria-hidden="true">
                {data.observedAt ? <>
                  <div className="timer-row-top">
                    <span className="timer-target-name">—</span>
                    <span className="timer-clock tabular">—</span>
                  </div>
                  <div className="timer-sub">—</div>
                </> : <>
                  <div className="timer-row-top">
                    <span className="skeleton-bar skeleton-timer-title" />
                    <span className="skeleton-bar skeleton-timer-clock" />
                  </div>
                  <div className="timer-sub">
                    <span className="skeleton-bar skeleton-timer-sub" />
                  </div>
                </>}
              </div>
            ))}
          </div>
        </section>

        <section className="pane-fleets" aria-label="艦隊状況">
          {data.fleets.map(fleet => <FleetCard
            key={fleet.slot}
            fleet={fleet}
            repair={data.akashi.find(prediction => prediction.slot === fleet.slot)}
            clock={clock}
            ready={!!snapshot}
            busy={busy}
            presets={data.settings.fatiguePresets}
            linked={linkedKey === `fleet-${fleet.slot}`}
            fdiEnabled={data.fdi?.enabled ?? true}
            fdiLocked={Boolean(data.fdi?.lockedSlots.includes(fleet.slot))}
            fdiManual={Boolean(data.fdi?.manualLockedFleets.includes(fleet.slot))}
            onHover={setLinkedKey}
            setTarget={setTarget}
            onToggleFdiLock={toggleFdiLock}
          />)}
        </section>

        <aside className="pane-docks dash-card" aria-label="入渠と建造">
          <div className="dash-card-header">
            <span className="dash-card-title"><Icon name="wrench" size={14} /> DOCKS ドック状況</span>
          </div>
          <div className="dock-body">
            <DockSection title="入渠" docks={data.repair} clock={clock} linkedKey={linkedKey} onHover={setLinkedKey} />
            <DockSection title="建造" build docks={data.build} clock={clock} linkedKey={linkedKey} onHover={setLinkedKey} />
          </div>
        </aside>
      </div>
    </div>
  </main>;
}

mount(<Dashboard />);
