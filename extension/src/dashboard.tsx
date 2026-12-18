import { useCallback, useEffect, useRef, useState } from 'react';
import { fleetSlots } from './contracts';
import type { DashboardView, DockView, FleetView, PortSupply, Prediction, Reservation } from './contracts';
import { defaultCalculationSettings } from './core/calculation-settings';
import { statusLabels, time } from './core/display';
import { portSupplyStatus, emptyGame, repairProgress, anchorageCompletionGroups } from './core/recovery';
import { call, errorText, mount, useClock, useLiveView } from './ui';

type ClockMode = 'remaining' | 'absolute';
type Clock = { mode: ClockMode; now: number };
type UpcomingKind = 'fatigue' | 'anchorage' | 'expedition' | 'repair' | 'build' | 'manual';
type IconName = 'anchor' | 'clock' | 'wrench' | 'check' | 'send' | 'calendar' | 'gear';
type TargetControl = number | 'reset';
type TargetError = { control: TargetControl; message: string };

interface UpcomingItem {
  id: string;
  kind: UpcomingKind;
  badge: string;
  title: string;
  sub: string;
  endAt: number;
  targetKey: string | null;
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
  return <svg {...common}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>;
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

function ClockValue({ endAt, clock, className, label }: {
  endAt: number | null | undefined;
  clock: Clock;
  className?: string;
  label?: string;
}) {
  if (typeof endAt !== 'number' || !Number.isFinite(endAt)) {
    return <span className={className}>—</span>;
  }
  const value = formatClock(endAt, clock);
  return <time className={className} dateTime={new Date(endAt).toISOString()}
    title={label ? `${label} ${time(endAt)}` : time(endAt)} aria-label={label ? `${label} ${value}` : undefined}>
    {value}
  </time>;
}

function collectUpcomingItems(data: DashboardView, reservations: Reservation[], now: number): UpcomingItem[] {
  const items: UpcomingItem[] = [];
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
    const { firstAt, ships } = akashi.detail;
    if (akashi.state !== 'active' || firstAt === undefined || !ships?.length) continue;
    const fleetNotice = {
      kind: 'anchorage' as const,
      badge: '泊地',
      title: `第${akashi.slot}艦隊`,
      targetKey: `fleet-${akashi.slot}`,
    };
    items.push({
      ...fleetNotice,
      id: `anchorage:${akashi.slot}:start`,
      sub: '初回回復',
      endAt: firstAt,
    });
    for (const [finishAt, group] of anchorageCompletionGroups(ships, firstAt)) {
      items.push({
        ...fleetNotice,
        id: `anchorage:${akashi.slot}:${finishAt}`,
        sub: `全回復 · ${group.map(ship => ship.name).join('、')}`,
        endAt: finishAt,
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
  for (const reservation of reservations) {
    if (reservation.state === 'active' && reservation.endAt !== null) items.push({
      id: reservation.id, kind: 'manual', badge: '手動', title: reservation.name,
      sub: '手動予約', endAt: reservation.endAt, targetKey: null,
    });
  }
  return items.filter(item => item.endAt > now).sort((a, b) => a.endAt - b.endAt);
}

function condBadgeClass(cond: number) {
  if (cond >= 50) return 'cond-sparkle';
  if (cond === 49) return 'cond-normal';
  if (cond >= 30) return 'cond-tired';
  return 'cond-exhausted';
}

function Supply({ supply, disabled, resetError, onReset }: {
  supply: PortSupply;
  disabled: boolean;
  resetError?: string;
  onReset: () => void;
}) {
  const checks = [
    [supply.supplied, '燃料・弾薬の補給不足'],
    [supply.undamaged, '給糧艦が小破以上'],
    [supply.condOk, '給糧艦のcondが30未満'],
    [supply.notAway, '給糧艦が入渠または遠征中'],
  ] as const;
  const unmet = supply.placed ? checks.filter(([ok]) => !ok).map(([, label]) => label) : [supply.reason];
  return <div className="dash-supply" aria-live="polite">
    <strong>母港給糧</strong>
    <ul className="dash-checklist" aria-label="未達成項目">
      {unmet.map(label => <li key={label}>{label}</li>)}
    </ul>
    <button type="button" className="dash-supply-reset" disabled={disabled}
      data-error={Boolean(resetError)} title={resetError} onClick={onReset}>49に戻す</button>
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
  const placeholderCount = Math.max(0, 6 - ships.length);
  const gridLabel = !ships.length
    ? (isObserved ? '所属艦なし' : '艦隊未観測')
    : '艦別の耐久・condと泊地修理の見込み';

  return <div className="ship-grid" aria-label={gridLabel}>
    {ships.map(ship => {
      const repairing = byId.get(ship.id);
      const current = repairing && startAt !== undefined ? repairProgress(repairing, startAt, clock.now) : undefined;
      const nextAt = current?.nextAt ?? null;
      const next = repairing && startAt !== undefined && nextAt !== null ? repairProgress(repairing, startAt, nextAt) : undefined;
      const hpNow = current?.hpNow ?? ship.hp;
      const maxHp = ship.maxHp;
      const projectedHp = next?.hpNow;
      const increases = projectedHp !== undefined && hpNow !== undefined && projectedHp > hpNow;
      const hasCond = typeof ship.cond === 'number' && Number.isInteger(ship.cond);

      return <div key={ship.id} className={`ship-cell${increases ? ' is-healing' : ''}`}>
        <span className="ship-name" title={ship.name}>{ship.name}</span>
          <span className="ship-metrics">
            <span className="ship-hp tabular">
              <span title={current ? 'いま母港に戻った場合のHP見込み' : undefined}>{hpNow ?? '—'}</span>
              {increases && <>→<span className="hp-heal-target" title="回復見込み">{projectedHp}</span></>}
              /{maxHp ?? '—'}
            </span>
            {hasCond && <span className={`ship-cond tabular ${condBadgeClass(ship.cond!)}`} title={`cond ${ship.cond}`}>{ship.cond}</span>}
          </span>
        <div className="ship-recovery-slot">
          {nextAt !== null && <ClockValue endAt={nextAt} clock={{ ...clock, mode: 'remaining' }}
            className="ship-recovery-clock tabular" label="次にHPが1以上回復するまで" />}
        </div>
      </div>;
    })}
    {Array.from({ length: placeholderCount }, (_, index) => isObserved
      ? <div key={`empty-${index}`} className="ship-cell is-placeholder is-empty-slot" aria-hidden="true">
        <span className="ship-name">—</span>
        <span className="ship-hp tabular">—/—</span>
      </div>
      : <div key={`skeleton-${index}`} className="ship-cell is-placeholder" aria-hidden="true">
        <span className="skeleton-bar skeleton-name" />
        <span className="ship-metrics">
          <span className="skeleton-bar skeleton-hp" />
          <span className="skeleton-bar skeleton-cond" />
        </span>
      </div>)}
  </div>;
}

function FleetCard({
  fleet, repair, clock, presets, ready, busy, linked, fdiEnabled, fdiLocked, fdiManual,
  targetError, lockError, onHover, setTarget, onToggleFdiLock,
}: {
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
  targetError?: TargetError;
  lockError?: string;
  onHover: (key: string | null) => void;
  setTarget: (slot: number, target: number | null, control: TargetControl) => void;
  onToggleFdiLock: (slot: number) => void;
}) {
  const isObserved = Boolean(fleet.name || fleet.mission || fleet.ships.length);
  const isAway = (fleet.mission?.[0] ?? 0) > 0;
  const isAnchorage = !isAway && repair?.detail.anchorageEligible === true;
  const firstRepairAt = repair?.detail.firstAt;
  const isFatigue = !isAway && fleet.fatigue.state === 'active' && typeof fleet.fatigue.endAt === 'number';
  const stateClass = isAway ? 'fleet-expedition' : isAnchorage ? 'fleet-anchorage' : isFatigue ? 'fleet-fatigue' : 'fleet-standby';
  const targetErrorId = `fleet-${fleet.slot}-target-error`;
  const lockErrorId = `fleet-${fleet.slot}-lock-error`;
  const showSupply = fleet.target !== null && fleet.target > 49 &&
    fleet.minCond !== null && fleet.minCond < fleet.target && !fleet.portSupply.valid;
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
        {showCustomName && <span className="fleet-custom-name" title={fleet.name}>{fleet.name}</span>}
        {!isObserved && <span className="status-badge status-unknown">未観測</span>}
        {isObserved && isAway && <>
          <span className="status-badge status-expedition">遠征中</span>
          <span className="fleet-mission" title={fleet.missionName || '遠征中'}>
            <span>{fleet.missionName || '遠征中'}</span>
            {typeof fleet.mission?.[2] === 'number' && fleet.mission[2] > 0 && (
              <ClockValue endAt={fleet.mission[2]} clock={clock} className="fleet-mission-clock tabular" />
            )}
          </span>
        </>}
        {isObserved && !isAway && <>
          {isAnchorage && <span className="status-badge status-anchorage">泊地修理</span>}
          {isAnchorage && repair.state === 'pending' && <span className="fleet-mission">{repair.detail.reason}</span>}
          {isAnchorage && repair.endAt !== null && clock.now >= repair.endAt && <span className="fleet-mission">全快見込み・母港確認待ち</span>}
          {isFatigue && <span className="status-badge status-fatigue">疲労回復</span>}
          {!isAnchorage && !isFatigue && <span className="status-badge status-standby">待機</span>}
          {isAnchorage && firstRepairAt !== undefined && clock.now < firstRepairAt && (
            <span className="fleet-mission">
              <span>初回回復</span>
              <ClockValue endAt={firstRepairAt} clock={clock} className="fleet-meta-clock-anchorage tabular" />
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
            {presets.map(target => <button
              key={target}
              type="button"
              className="cond-pill tabular"
              aria-pressed={target === fleet.target}
              data-error={targetError?.control === target}
              aria-describedby={targetError?.control === target ? targetErrorId : undefined}
              title={targetError?.control === target ? targetError.message : undefined}
              disabled={!ready || busy}
              onClick={() => setTarget(fleet.slot, fleet.target === target ? null : target, target)}
            >{target}</button>)}
          </span>
        </div>
        <button
          type="button"
          className="cond-pill fleet-lock-button"
          data-error={Boolean(lockError)}
          aria-label={`第${fleet.slot}艦隊の手動ロック`}
          aria-pressed={fdiManual}
          aria-describedby={lockError ? lockErrorId : undefined}
          disabled={!ready || busy}
          onClick={() => onToggleFdiLock(fleet.slot)}
          title={lockError || (fdiManual ? '手動ロックを解除' : '手動ロックする')}
        >
          <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
            <use href={`icons/fluent/locks.svg#${fdiManual ? 'closed' : 'open'}`} />
          </svg>
        </button>
      </div>
    </header>

    <span className="control-status" id={targetErrorId} role="status">{targetError?.message}</span>
    <span className="control-status" id={lockErrorId} role="status">{lockError}</span>
    <div className="fleet-detail">
      <FleetShips ships={fleet.ships} repair={repair} clock={clock} isObserved={isObserved} />
      {showSupply && <Supply
        supply={fleet.portSupply}
        disabled={!ready || busy}
        resetError={targetError?.control === 'reset' ? targetError.message : undefined}
        onReset={() => setTarget(fleet.slot, 49, 'reset')}
      />}
    </div>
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
        const shortName = shipLabel === '建造艦名非表示' ? '艦名非表示' : shipLabel;
        const timeClass = complete ? 'clock-anchorage' : build ? 'clock-build' : 'clock-repair';

        return <div
          key={dock.slot}
          className={`dock-row ${rowClass}${linkKey && linkedKey === linkKey ? ' is-linked' : ''}`}
          onMouseEnter={linkKey ? () => onHover(linkKey) : undefined}
          onMouseLeave={linkKey ? () => onHover(null) : undefined}
        >
          <span className="dock-slot tabular">#{dock.slot}</span>
          <span className={`dock-state ${stateClass}`}>{label}</span>
          <span className="dock-ship" title={shipLabel}>{shortName}</span>
          {active && !complete && dock.endAt
            ? <ClockValue endAt={dock.endAt} clock={clock} className={`dock-time ${timeClass} tabular`} />
            : <span className="dock-time tabular">{complete ? '完了' : '—'}</span>}
        </div>;
      })}
    </div>
  </div>;
}

const UPCOMING_PAGE_SIZE = 4;

function UpcomingSchedule({ items, observed, clock, linkedKey, selectedKey, onHover, onSelect }: {
  items: UpcomingItem[];
  observed: boolean;
  clock: Clock;
  linkedKey: string | null;
  selectedKey: string | null;
  onHover: (key: string | null) => void;
  onSelect: (key: string) => void;
}) {
  const [requestedPage, setRequestedPage] = useState(0);
  const [reservation, setReservation] = useState<UpcomingItem | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const lastPage = Math.max(0, Math.ceil(items.length / UPCOMING_PAGE_SIZE) - 1);
  const page = Math.min(requestedPage, lastPage);
  const start = page * UPCOMING_PAGE_SIZE;
  const visible = items.slice(start, start + UPCOMING_PAGE_SIZE);
  const count = items.length ? `${start + 1}–${start + visible.length} / 全${items.length}件` : '0件';
  const changePage = useCallback((direction: number) => {
    setRequestedPage(current => Math.max(0, Math.min(lastPage, Math.min(current, lastPage) + direction)));
    onHover(null);
  }, [lastPage, onHover]);

  useEffect(() => {
    setRequestedPage(current => Math.min(current, lastPage));
  }, [lastPage]);

  useEffect(() => {
    const panel = panelRef.current;
    const list = listRef.current;
    if (!panel || !list) return;
    let swipe: { id: number; x: number; y: number } | undefined;
    let ignoreClickUntil = 0;
    let lastWheelAt = -Infinity;
    let wheelDistance = 0;
    let wheelDirection = 0;
    let wheelHandled = false;

    function startSwipe(event: PointerEvent) {
      ignoreClickUntil = 0;
      if (event.isPrimary && event.pointerType !== 'mouse') swipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
    }
    function cancelSwipe(event: PointerEvent) {
      if (swipe?.id === event.pointerId) swipe = undefined;
    }
    function finishSwipe(event: PointerEvent) {
      if (swipe?.id !== event.pointerId) return;
      const x = event.clientX - swipe.x;
      const y = event.clientY - swipe.y;
      swipe = undefined;
      if (Math.abs(x) < 36 || Math.abs(x) <= Math.abs(y)) return;
      ignoreClickUntil = performance.now() + 350;
      changePage(x < 0 ? 1 : -1);
    }
    function suppressSwipeClick(event: MouseEvent) {
      if (event.detail === 0 || performance.now() >= ignoreClickUntil) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    function scrollSchedule(event: WheelEvent) {
      if (event.ctrlKey || !lastPage) return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta) return;
      event.preventDefault();
      const now = performance.now();
      const direction = Math.sign(delta);
      if (now - lastWheelAt > 180 || direction !== wheelDirection) {
        wheelDistance = 0;
        wheelHandled = false;
      }
      lastWheelAt = now;
      wheelDirection = direction;
      if (wheelHandled) return;
      const pixelsPerUnit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? panel?.clientWidth ?? 800 : 1;
      wheelDistance += Math.abs(delta) * pixelsPerUnit;
      if (wheelDistance < 24) return;
      wheelHandled = true;
      changePage(direction);
    }
    list.addEventListener('pointerdown', startSwipe);
    list.addEventListener('pointercancel', cancelSwipe);
    list.addEventListener('pointerup', finishSwipe);
    list.addEventListener('click', suppressSwipeClick, true);
    panel.addEventListener('wheel', scrollSchedule, { passive: false });
    return () => {
      list.removeEventListener('pointerdown', startSwipe);
      list.removeEventListener('pointercancel', cancelSwipe);
      list.removeEventListener('pointerup', finishSwipe);
      list.removeEventListener('click', suppressSwipeClick, true);
      panel.removeEventListener('wheel', scrollSchedule);
    };
  }, [changePage, lastPage]);

  return <section className="pane-upcoming dash-card" aria-labelledby="upcoming-title" ref={panelRef}>
    <div className="dash-card-header">
      <span id="upcoming-title" className="dash-card-title"><Icon name="clock" size={13} /> 直近の予定</span>
      <div className="upcoming-controls" role="group" aria-label="予定のページ">
        <span className="dash-card-subtitle tabular" aria-live="polite">{count}</span>
        <button type="button" aria-label="前の予定" disabled={page === 0} onClick={() => changePage(-1)}>‹</button>
        <button type="button" aria-label="次の予定" disabled={page === lastPage} onClick={() => changePage(1)}>›</button>
      </div>
    </div>
    <div className="upcoming-list" ref={listRef} aria-label={visible.length === 0 ? '直近の予定なし' : undefined}>
      {visible.map((item, index) => <button
        key={item.id}
        type="button"
        className={`upcoming-item upcoming-${item.kind}${item.targetKey && linkedKey === item.targetKey ? ' is-linked' : ''}`}
        aria-pressed={item.targetKey ? selectedKey === item.targetKey : undefined}
        aria-haspopup={item.targetKey === null ? 'dialog' : undefined}
        title={`${item.title} ・ ${item.sub}`}
        onMouseEnter={() => onHover(item.targetKey)}
        onMouseLeave={() => onHover(null)}
        onClick={() => {
          if (item.targetKey) onSelect(item.targetKey);
          else {
            setReservation(item);
            dialogRef.current?.showModal();
          }
        }}
      >
        <span className="upcoming-row-top">
          <span className="upcoming-label-group">
            <span className={`kind-badge kind-${item.kind}`}>{item.badge}</span>
            <span className="upcoming-target-name">{item.title}</span>
          </span>
          <ClockValue endAt={item.endAt} clock={clock} className={`upcoming-clock clock-${item.kind} tabular`} />
        </span>
        <span className="upcoming-detail">
          <span className="upcoming-order tabular">{start + index + 1}番目</span>
          <span className="upcoming-sub">{item.sub}</span>
        </span>
      </button>)}
      {Array.from({ length: UPCOMING_PAGE_SIZE - visible.length }, (_, index) => (
        <div key={`upcoming-placeholder-${index}`} className="upcoming-item is-placeholder" aria-hidden="true">
          {observed ? <span className="upcoming-sub">—</span> : <>
            <span className="skeleton-bar skeleton-upcoming-title" />
            <span className="skeleton-bar skeleton-upcoming-sub" />
          </>}
        </div>
      ))}
    </div>
    <dialog ref={dialogRef} className="upcoming-dialog" aria-labelledby="upcoming-reservation-title">
      <form method="dialog">
        <h2 id="upcoming-reservation-title">手動予約</h2>
        {reservation && <><p>{reservation.title}</p><ClockValue endAt={reservation.endAt} clock={clock} /></>}
        <button type="submit">閉じる</button>
      </form>
    </dialog>
  </section>;
}

function Dashboard() {
  const { snapshot, error } = useLiveView('popup');
  const [mode, setMode] = useState<ClockMode>('remaining');
  const [busy, setBusy] = useState(false);
  const [targetErrors, setTargetErrors] = useState<Partial<Record<number, TargetError>>>({});
  const [lockErrors, setLockErrors] = useState<Partial<Record<number, string>>>({});
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [reservationsError, setReservationsError] = useState('');
  const tick = useClock();
  const data = snapshot?.data ?? initialView;
  const linkedKey = hoveredKey ?? selectedKey;
  const clock: Clock = { mode, now: snapshot ? data.now + Math.max(0, performance.now() - snapshot.receivedAt) : tick };

  useEffect(() => {
    if (!data.configured) return;
    let active = true;
    void call('manual-list', {}).then(
      result => { if (active) { setReservations(result.reservations); setReservationsError(''); } },
      error => { if (active) setReservationsError(`手動予約を取得できません。 ${errorText(error)}`); },
    );
    return () => { active = false; };
  }, [data.configured]);

  async function setTarget(slot: number, target: number | null, control: TargetControl) {
    setBusy(true);
    try {
      await call('calculation-settings', { patch: { fatigueTargets: { [slot]: target } } });
      setTargetErrors(previous => ({ ...previous, [slot]: undefined }));
    } catch (err) {
      setTargetErrors(previous => ({ ...previous, [slot]: {
        control, message: `疲労目標を保存できません。 ${errorText(err)}`,
      } }));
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
      })) as { error?: string; value?: unknown } | undefined;
      if (res?.error) throw new Error(res.error);
      if (!res || !Object.hasOwn(res, 'value')) throw new Error('拡張機能から応答がありません。');
      setLockErrors(previous => ({ ...previous, [slot]: undefined }));
    } catch (err) {
      setLockErrors(previous => ({ ...previous, [slot]: `手動ロックを変更できません。 ${errorText(err)}` }));
    } finally {
      setBusy(false);
    }
  }

  const last = data.latestReceipt;
  const observationError = error || data.error;
  const observedClock = { ...clock, mode: 'absolute' as const };
  const sendState = !snapshot ? '読み込み中' : !data.configured ? '中央サーバー未設定'
    : data.sending ? `送信待ち・送信中 ${data.sending}件`
    : last ? statusLabels[last.status] + (last.receivedAt ? ` ${formatClock(last.receivedAt, observedClock)}` : '') : '送信履歴なし';

  const upcomingItems = collectUpcomingItems(data, data.configured ? reservations : [], clock.now);

  return <main className="dashboard">
    <div className="dash-app">
      <header className="dash-topbar">
        <div className="dash-topbar-left">
          <h1>
            <span className="dash-brand-icon"><Icon name="anchor" size={17} /></span>
            <span>艦これ 終了予定通知</span>
          </h1>
          <div className="observe-status tabular" title={observationError || undefined}>
            <span className={`live-dot${data.collector ? '' : ' is-idle'}`}
              data-error={Boolean(observationError)} aria-hidden="true" />
            <span title={data.observedAt ? time(data.observedAt) : undefined}>
              {data.collector ? '観測中' : '観測待ち'} {data.observedAt ? formatClock(data.observedAt, observedClock) : '未観測'}
            </span>
            <span className="control-status" role="status">{observationError}</span>
            <span aria-hidden="true">・</span>
            <span className="sync-badge" role="status" title={last?.receivedAt ? time(last.receivedAt) : undefined}>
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
            <a href="settings.html#reservations" target="_blank" rel="noreferrer" className="dash-action-btn" title={reservationsError || undefined}><Icon name="calendar" size={13} /> 手動予約</a>
            <a href="settings.html" target="_blank" rel="noreferrer" className="dash-action-btn"><Icon name="gear" size={13} /> 設定</a>
          </nav>
        </div>
      </header>

      <div className="dash-workspace">
        <UpcomingSchedule items={upcomingItems} observed={data.observedAt !== null} clock={clock} linkedKey={linkedKey}
          selectedKey={selectedKey} onHover={setHoveredKey} onSelect={key => setSelectedKey(previous => previous === key ? null : key)} />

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
            targetError={targetErrors[fleet.slot]}
            lockError={lockErrors[fleet.slot]}
            onHover={setHoveredKey}
            setTarget={setTarget}
            onToggleFdiLock={toggleFdiLock}
          />)}
        </section>

        <aside className="pane-docks dash-card" aria-label="入渠と建造">
          <div className="dash-card-header">
            <span className="dash-card-title"><Icon name="wrench" size={14} /> DOCKS ドック状況</span>
          </div>
          <div className="dock-body">
            <DockSection title="入渠" docks={data.repair} clock={clock} linkedKey={linkedKey} onHover={setHoveredKey} />
            <DockSection title="建造" build docks={data.build} clock={clock} linkedKey={linkedKey} onHover={setHoveredKey} />
          </div>
        </aside>
      </div>
    </div>
  </main>;
}

mount(<Dashboard />);
