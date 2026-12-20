import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { FleetState, GameState, ShipState } from '../../core/types.ts';
import {
  formatJstDateTime,
  formatRemaining,
  formatTargetTime,
  syncStatusLabel,
} from '../../ui/format.ts';
import { sendBgMessage, useClock, useExtensionView } from '../../ui/hooks.ts';
import '../../ui/styles.css';

interface UpcomingItem {
  id: string;
  kind: 'expedition' | 'repair' | 'build' | 'akashi' | 'fatigue' | 'manual';
  kindLabel: string;
  target: string;
  sub: string;
  endAt: number;
  linkKey: string | null;
}

const MIN_REPAIR_MS = 1_200_000;
const REPAIR_MINUTE_MS = 60_000;

function condMeta(cond: number): { cls: string; prefix: string } {
  if (cond >= 50) return { cls: 'cond-sparkle', prefix: '✨' };
  if (cond >= 40) return { cls: 'cond-normal', prefix: '' };
  if (cond >= 30) return { cls: 'cond-tired', prefix: '⚠' };
  return { cls: 'cond-exhausted', prefix: '⚠' };
}

function hpClass(nowHp: number, maxHp: number): string {
  const ratio = nowHp / Math.max(1, maxHp);
  if (ratio > 0.75) return 'hp-high';
  if (ratio > 0.5) return 'hp-mid';
  if (ratio > 0.25) return 'hp-low';
  return 'hp-crit';
}

function hasSecondRepairShip(fleet: FleetState | undefined, state: GameState, inDockIds: Set<number>): boolean {
  const secondId = fleet?.ships[1];
  if (!secondId || inDockIds.has(secondId)) return false;
  const ship = state.ships[secondId];
  if (!ship) return false;
  const mst = state.masterShips[ship.shipId];
  if (!mst || mst.stype !== 19 || ship.nowHp * 2 <= ship.maxHp) return false;
  if (mst.ctype === 49) return true;
  return [...ship.slots, ship.slotEx].some((gid) => {
    if (gid <= 0) return false;
    const g = state.gears[gid];
    return g ? state.masterGears[g.slotitemId]?.type2 === 31 : false;
  });
}

function computeAkashiCellProgress(
  ship: ShipState,
  startAt: number | null | undefined,
  timeMod: number,
  now: number,
): { hpNow: number; projectedHp: number | null; nextAt: number | null } | null {
  if (startAt === null || startAt === undefined || ship.ndockTime <= 0 || ship.nowHp >= ship.maxHp) {
    return null;
  }
  const missing = ship.maxHp - ship.nowHp;
  const repairMs = Math.max(1, Math.ceil(((ship.ndockTime - 30_000) * timeMod) / REPAIR_MINUTE_MS) * REPAIR_MINUTE_MS);
  const tickMs = Math.ceil(repairMs / missing);
  const elapsed = Math.max(0, Math.floor((now - startAt) / REPAIR_MINUTE_MS) * REPAIR_MINUTE_MS);
  const healedAfter = (ms: number) =>
    ms < MIN_REPAIR_MS ? 0 : Math.min(missing, Math.max(1, Math.floor(ms / tickMs)));
  const healedNow = healedAfter(elapsed);
  const hpNow = ship.nowHp + healedNow;
  const nextAt =
    healedNow >= missing
      ? null
      : startAt +
        (healedNow === 0
          ? MIN_REPAIR_MS
          : Math.ceil(((healedNow + 1) * tickMs) / REPAIR_MINUTE_MS) * REPAIR_MINUTE_MS);
  const nextElapsed =
    nextAt !== null ? Math.floor((nextAt - startAt) / REPAIR_MINUTE_MS) * REPAIR_MINUTE_MS : elapsed;
  const projectedHp = nextAt !== null ? ship.nowHp + healedAfter(nextElapsed) : null;
  return { hpNow, projectedHp, nextAt };
}

function PopupApp() {
  const { snapshot } = useExtensionView();
  const now = useClock(1000);
  const [page, setPage] = useState(0);
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [dialogItem, setDialogItem] = useState<UpcomingItem | null>(null);

  const upcomingPanelRef = useRef<HTMLDivElement>(null);
  const upcomingListRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  const linkedKey = hoveredKey ?? selectedKey;

  const upcoming = useMemo<UpcomingItem[]>(() => {
    if (!snapshot) return [];
    const list: UpcomingItem[] = [];
    for (const t of snapshot.timers) {
      if (t.state !== 'active') continue;
      if (t.kind === 'akashi') {
        const akashiShips = t.slot ? snapshot.akashiDetails[t.slot]?.ships ?? [] : [];
        const fallbackNames = akashiShips.map((s) => s.name).join('・');
        for (const ev of t.events) {
          if (ev.endAt && ev.endAt > now) {
            const eventText = ev.text ? ev.text.replace(/\n+/g, ' / ') : fallbackNames;
            const sub =
              ev.phase === 'start'
                ? eventText
                  ? `20分修理 · ${eventText}`
                  : '20分修理'
                : eventText
                  ? `全快 · ${eventText}`
                  : '全快';
            list.push({
              id: `${t.id}:${ev.id}`,
              kind: 'akashi',
              kindLabel: '泊地',
              target: `第${t.slot}艦隊`,
              sub,
              endAt: ev.endAt,
              linkKey: `fleet:${t.slot}`,
            });
          }
        }
      } else if (t.endAt && t.endAt > now) {
        if (t.kind === 'expedition') {
          list.push({
            id: t.id,
            kind: 'expedition',
            kindLabel: '遠征',
            target: `第${t.slot}艦隊`,
            sub: t.name || '遠征中',
            endAt: t.endAt,
            linkKey: `fleet:${t.slot}`,
          });
        } else if (t.kind === 'repair') {
          list.push({
            id: t.id,
            kind: 'repair',
            kindLabel: '入渠',
            target: `#${t.slot}`,
            sub: t.name || '入渠中',
            endAt: t.endAt,
            linkKey: `ndock:${t.slot}`,
          });
        } else if (t.kind === 'build') {
          const name = snapshot.cloudSettings.hideBuildName ? '艦名非表示' : t.name || '建造中';
          list.push({
            id: t.id,
            kind: 'build',
            kindLabel: '建造',
            target: `#${t.slot}`,
            sub: name,
            endAt: t.endAt,
            linkKey: `kdock:${t.slot}`,
          });
        } else {
          list.push({
            id: t.id,
            kind: 'fatigue',
            kindLabel: '疲労',
            target: `第${t.slot}艦隊`,
            sub: t.name || '疲労回復',
            endAt: t.endAt,
            linkKey: `fleet:${t.slot}`,
          });
        }
      }
    }
    for (const m of snapshot.manualTimers) {
      if (m.state === 'active' && m.endAt && m.endAt > now) {
        list.push({
          id: m.id,
          kind: 'manual',
          kindLabel: '手動',
          target: '予約',
          sub: m.name,
          endAt: m.endAt,
          linkKey: null,
        });
      }
    }
    return list.sort((a, b) => a.endAt - b.endAt);
  }, [snapshot, now]);

  const pageCount = Math.max(1, Math.ceil(upcoming.length / 4));
  const lastPage = pageCount - 1;
  const safePage = Math.min(page, lastPage);
  const pageStart = safePage * 4;
  const pageItems = upcoming.slice(pageStart, pageStart + 4);

  const changePage = useCallback(
    (direction: number) => {
      setPage((prev) => Math.max(0, Math.min(lastPage, Math.min(prev, lastPage) + direction)));
      setHoveredKey(null);
    },
    [lastPage],
  );

  useEffect(() => {
    setPage((prev) => Math.min(prev, lastPage));
  }, [lastPage]);

  // マウスホイール（縦/横、180ms デバウンス＋24px 閾値）および左右ドラッグ／スワイプ（左ドラッグ＋タッチ両対応、36px以上＋350ms誤クリック抑止）
  useEffect(() => {
    const panel = upcomingPanelRef.current;
    const list = upcomingListRef.current;
    if (!panel || !list) return;

    let swipe: { id: number; x: number; y: number } | undefined;
    let ignoreClickUntil = 0;
    let lastWheelAt = -Infinity;
    let wheelDistance = 0;
    let wheelDirection = 0;
    let wheelHandled = false;

    function onPointerDown(event: PointerEvent) {
      ignoreClickUntil = 0;
      if (!event.isPrimary) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      swipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
    }

    function onPointerCancel(event: PointerEvent) {
      if (swipe?.id === event.pointerId) {
        swipe = undefined;
      }
    }

    function onPointerUp(event: PointerEvent) {
      if (swipe?.id !== event.pointerId) return;
      const dx = event.clientX - swipe.x;
      const dy = event.clientY - swipe.y;
      swipe = undefined;
      if (Math.abs(dx) < 36 || Math.abs(dx) <= Math.abs(dy)) return;
      ignoreClickUntil = performance.now() + 350;
      if (lastPage > 0) {
        changePage(dx < 0 ? 1 : -1);
      }
    }

    function suppressSwipeClick(event: MouseEvent) {
      if (event.detail === 0 || performance.now() >= ignoreClickUntil) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }

    function onWheel(event: WheelEvent) {
      if (event.ctrlKey || lastPage <= 0) return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta) return;
      event.preventDefault();
      const ts = performance.now();
      const direction = Math.sign(delta);
      if (ts - lastWheelAt > 180 || direction !== wheelDirection) {
        wheelDistance = 0;
        wheelHandled = false;
      }
      lastWheelAt = ts;
      wheelDirection = direction;
      if (wheelHandled) return;
      const pixelsPerUnit =
        event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? (panel?.clientWidth ?? 800) : 1;
      wheelDistance += Math.abs(delta) * pixelsPerUnit;
      if (wheelDistance < 24) return;
      wheelHandled = true;
      changePage(direction);
    }

    list.addEventListener('pointerdown', onPointerDown);
    list.addEventListener('click', suppressSwipeClick, true);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    panel.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      list.removeEventListener('pointerdown', onPointerDown);
      list.removeEventListener('click', suppressSwipeClick, true);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      panel.removeEventListener('wheel', onWheel);
    };
  }, [changePage, lastPage, snapshot !== null]);

  const inDockIds = useMemo(() => {
    const ids = new Set<number>();
    if (!snapshot) return ids;
    for (const d of Object.values(snapshot.gameState.ndocks)) {
      if (d.state > 0 && d.shipId > 0) ids.add(d.shipId);
    }
    return ids;
  }, [snapshot]);

  if (!snapshot) {
    return <div className="popup-page">読み込み中...</div>;
  }

  const openRepairCount = [1, 2, 3, 4].filter((s) => {
    const d = snapshot.gameState.ndocks[s];
    return d !== undefined && d.state >= 0;
  }).length;
  const activeRepairCount = [1, 2, 3, 4].filter((s) => {
    const d = snapshot.gameState.ndocks[s];
    return d !== undefined && d.state > 0;
  }).length;

  const openBuildCount = [1, 2, 3, 4].filter((s) => {
    const d = snapshot.gameState.kdocks[s];
    return d !== undefined && d.state >= 0;
  }).length;
  const activeBuildCount = [1, 2, 3, 4].filter((s) => {
    const d = snapshot.gameState.kdocks[s];
    return d !== undefined && d.state > 0;
  }).length;

  const upcomingCountText = upcoming.length
    ? `${pageStart + 1}–${pageStart + pageItems.length} / 全${upcoming.length}件`
    : '0件';

  return (
    <div className="popup-page">
      <div className="popup-topbar">
        <div className="popup-topbar-left">
          <span className="popup-topbar-title">艦これ 終了予定通知</span>
          <span className={`badge ${snapshot.collectorActive ? 'badge-ok' : 'badge-warn'}`}>
            {snapshot.collectorActive ? '観測中' : '観測待ち'}
          </span>
          <span
            className={`badge ${
              snapshot.syncStatus === 'confirmed'
                ? 'badge-ok'
                : snapshot.syncStatus === 'failed'
                  ? 'badge-err'
                  : 'badge-warn'
            }`}
          >
            {snapshot.connected ? syncStatusLabel(snapshot.syncStatus) : '未設定'}
          </span>
          {snapshot.lastObservedAt && (
            <span className="muted">{formatJstDateTime(snapshot.lastObservedAt)}</span>
          )}
        </div>
        <div className="popup-topbar-right">
          <div className="popup-segmented">
            <button
              type="button"
              className={snapshot.timeMode === 'remain' ? 'active' : ''}
              onClick={() => void sendBgMessage({ type: 'set-time-mode', mode: 'remain' })}
            >
              残り時間
            </button>
            <button
              type="button"
              className={snapshot.timeMode === 'end' ? 'active' : ''}
              onClick={() => void sendBgMessage({ type: 'set-time-mode', mode: 'end' })}
            >
              終了時刻
            </button>
          </div>
          <a className="popup-link-btn" href="devtools-panel.html" target="_blank" rel="noreferrer">
            観測
          </a>
          <a
            className="popup-link-btn"
            href="options.html#reservations"
            target="_blank"
            rel="noreferrer"
          >
            予約
          </a>
          <a className="popup-link-btn" href="options.html" target="_blank" rel="noreferrer">
            設定
          </a>
        </div>
      </div>

      <section ref={upcomingPanelRef} className="popup-upcoming" aria-label="直近の予定">
        <div className="popup-upcoming-head">
          <strong>直近の予定</strong>
          <div className="row" style={{ gap: 5 }}>
            <span className="muted tabular">{upcomingCountText}</span>
            <button type="button" disabled={safePage <= 0} onClick={() => changePage(-1)}>
              &lt;
            </button>
            <span className="muted tabular">
              {safePage + 1}/{pageCount}
            </span>
            <button type="button" disabled={safePage >= lastPage} onClick={() => changePage(1)}>
              &gt;
            </button>
          </div>
        </div>
        <div ref={upcomingListRef} className="upcoming-grid">
          {[0, 1, 2, 3].map((idx) => {
            const item = pageItems[idx];
            if (!item) {
              return (
                <div key={`empty-${idx}`} className="upcoming-card is-placeholder">
                  <div className="upcoming-card-sub">
                    {idx === 0 && upcoming.length === 0 ? '予定なし' : '-'}
                  </div>
                </div>
              );
            }
            const isLinked = Boolean(item.linkKey && linkedKey === item.linkKey);
            const isSelected = Boolean(item.linkKey && selectedKey === item.linkKey);
            return (
              <button
                key={item.id}
                type="button"
                className={`upcoming-card kind-${item.kind} ${isLinked ? 'is-linked' : ''}`}
                aria-pressed={item.linkKey ? isSelected : undefined}
                aria-haspopup={item.linkKey === null ? 'dialog' : undefined}
                title={`${item.kindLabel} ${item.target} ・ ${item.sub}`}
                onMouseEnter={() => setHoveredKey(item.linkKey)}
                onMouseLeave={() => setHoveredKey(null)}
                onClick={() => {
                  if (item.linkKey) {
                    setSelectedKey((prev) => (prev === item.linkKey ? null : item.linkKey));
                  } else {
                    setDialogItem(item);
                    dialogRef.current?.showModal();
                  }
                }}
              >
                <div className="upcoming-card-top">
                  <span className="upcoming-card-kind">
                    {item.kindLabel} {item.target}
                  </span>
                  <span className="upcoming-card-time">
                    {formatTargetTime(item.endAt, now, snapshot.timeMode)}
                  </span>
                </div>
                <div className="upcoming-card-detail">
                  <span className="upcoming-order tabular">{pageStart + idx + 1}番目</span>
                  <span className="upcoming-card-sub">{item.sub}</span>
                </div>
              </button>
            );
          })}
        </div>
        <dialog ref={dialogRef} className="upcoming-dialog" aria-labelledby="upcoming-dialog-title">
          <form method="dialog">
            <h3 id="upcoming-dialog-title" style={{ margin: 0 }}>
              手動予約の詳細
            </h3>
            {dialogItem && (
              <div className="upcoming-dialog-body">
                <div>
                  <strong>{dialogItem.sub}</strong>
                </div>
                <div className="muted">
                  終了予定: {formatJstDateTime(dialogItem.endAt)}（残り{' '}
                  {formatRemaining(dialogItem.endAt, now)}）
                </div>
              </div>
            )}
            <button type="submit" className="active">
              閉じる
            </button>
          </form>
        </dialog>
      </section>

      <div className="popup-workspace">
        <div className="fleet-pane">
          {[1, 2, 3, 4].map((slot) => {
            const fleet = snapshot.gameState.fleets[slot];
            const isObserved = Boolean(
              fleet && (fleet.name || fleet.ships.length > 0 || fleet.mission[0] !== 0),
            );
            const isAway =
              Boolean(snapshot.gameState.awayFleets[slot]) || (fleet?.mission[0] ?? 0) > 0;
            const exp = snapshot.timers.find((t) => t.id === `expedition:${slot}`);
            const akashi = snapshot.timers.find((t) => t.id === `akashi:${slot}`);
            const akashiDetail = snapshot.akashiDetails[slot];
            const fatigue = snapshot.timers.find((t) => t.id === `fatigue:${slot}`);
            const fatigueDetail = snapshot.fatigueDetails[slot];
            const isLocked = snapshot.fdiSettings.manualLockedFleets.includes(slot);
            const slotKey = String(slot) as '1' | '2' | '3' | '4';
            const currentTarget = snapshot.cloudSettings.calculation.fatigueTargets[slotKey];
            const effectiveTarget =
              fatigueDetail?.target ??
              currentTarget ??
              snapshot.cloudSettings.calculation.fatigueTarget;
            const fleetLinkKey = `fleet:${slot}`;

            const missionName =
              exp?.name ||
              (fleet?.mission[1]
                ? snapshot.gameState.masterMissions[fleet.mission[1]]?.name
                : '') ||
              '遠征中';
            const missionEndAt = exp?.endAt ?? (fleet?.mission[2] && fleet.mission[2] > 0 ? fleet.mission[2] : null);

            const isExpedition = isAway || exp?.state === 'active';
            const isAnchorage = !isExpedition && Boolean(akashiDetail?.anchorageEligible);
            const isFatigue = !isExpedition && fatigue?.state === 'active' && Boolean(fatigue.endAt);

            const stateClass = isExpedition
              ? 'state-expedition'
              : isAnchorage
                ? 'state-akashi'
                : isFatigue
                  ? 'state-fatigue'
                  : '';

            const akashiShipMap = new Set(akashiDetail?.ships.map((s) => s.shipId) ?? []);
            const timeMod = hasSecondRepairShip(fleet, snapshot.gameState, inDockIds) ? 0.85 : 1;

            const showSupplyWarning =
              isObserved &&
              !isExpedition &&
              effectiveTarget > 49 &&
              (fatigueDetail?.minCond === null ||
                fatigueDetail?.minCond === undefined ||
                fatigueDetail.minCond < effectiveTarget) &&
              !fatigueDetail?.supply?.valid;

            const supplyReasons: string[] = [];
            if (showSupplyWarning) {
              const sup = fatigueDetail?.supply;
              if (!sup) {
                supplyReasons.push('給糧艦が1・2番艦に未配置');
              } else {
                if (!sup.checks.undamaged) supplyReasons.push('給糧艦が小破以上');
                if (!sup.checks.supplied) supplyReasons.push('燃料・弾薬の補給不足');
                if (!sup.checks.condOk) supplyReasons.push('給糧艦cond30未満');
                if (!sup.checks.notAway) supplyReasons.push('給糧艦が入渠/遠征中');
              }
            }

            const hasSeventh = (fleet?.ships.length ?? 0) > 6;
            const slotIndices = hasSeventh ? [0, 1, 2, 3, 4, 5, 6] : [0, 1, 2, 3, 4, 5];

            return (
              <div
                key={slot}
                className={`fleet-card ${stateClass} ${linkedKey === fleetLinkKey ? 'is-linked' : ''}`}
                onMouseEnter={() => setHoveredKey(fleetLinkKey)}
                onMouseLeave={() => setHoveredKey(null)}
              >
                <div className="fleet-head">
                  <div className="fleet-head-left">
                    <span className="fleet-title">
                      第{slot}艦隊 {fleet?.name && fleet.name !== `第${slot}艦隊` ? fleet.name : ''}
                    </span>
                    {!isObserved && <span className="badge">未観測</span>}
                    {isObserved && isExpedition && (
                      <>
                        <span className="badge badge-accent">遠征中</span>
                        <span className="fleet-mission-name" title={missionName}>
                          {missionName}
                        </span>
                        {missionEndAt && (
                          <span className="fleet-clock-accent tabular">
                            {formatTargetTime(missionEndAt, now, snapshot.timeMode)}
                          </span>
                        )}
                      </>
                    )}
                    {isObserved && !isExpedition && isAnchorage && (
                      <span className="badge badge-ok">
                        泊地{' '}
                        {akashi?.state === 'active' && akashi.endAt
                          ? formatTargetTime(akashi.endAt, now, snapshot.timeMode)
                          : akashiDetail?.reason ?? '待機'}
                      </span>
                    )}
                    {isObserved && !isExpedition && isFatigue && fatigue?.endAt && (
                      <span className="badge badge-warn">
                        疲労 {formatTargetTime(fatigue.endAt, now, snapshot.timeMode)}
                      </span>
                    )}
                    {isObserved && !isExpedition && !isAnchorage && !isFatigue && (
                      <span className="badge">待機</span>
                    )}
                    {snapshot.fdiEvaluation.lockedSlots.includes(slot) && (
                      <span className="badge badge-warn">FDI</span>
                    )}
                  </div>
                  <div className="fleet-head-right">
                    <div className="cond-flow">
                      {fatigueDetail?.minCond !== null && fatigueDetail?.minCond !== undefined && (
                        <>
                          {(() => {
                            const meta = condMeta(fatigueDetail.minCond);
                            return (
                              <span
                                className={`cond-pill ${meta.cls}`}
                                title={`最小コンディション: ${fatigueDetail.minCond} / 目標: ${fatigueDetail.target}`}
                              >
                                {meta.prefix}
                                {fatigueDetail.minCond}
                              </span>
                            );
                          })()}
                          <span className="cond-arrow">→</span>
                        </>
                      )}
                      <div className="cond-segment">
                        {snapshot.cloudSettings.calculation.fatiguePresets.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            className={currentTarget === preset ? 'active' : ''}
                            title={`疲労回復の目標コンディションを ${preset} に設定`}
                            onClick={() => {
                              const nextVal = currentTarget === preset ? null : preset;
                              void sendBgMessage({
                                type: 'patch-cloud-settings',
                                patch: { calculation: { fatigueTargets: { [slotKey]: nextVal } } },
                              });
                            }}
                          >
                            {preset}
                          </button>
                        ))}
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`fleet-lock-btn ${isLocked ? 'active' : ''}`}
                      title={isLocked ? '手動ロック中' : '手動ロック'}
                      onClick={() => {
                        const next = isLocked
                          ? snapshot.fdiSettings.manualLockedFleets.filter((s) => s !== slot)
                          : [...snapshot.fdiSettings.manualLockedFleets, slot];
                        void sendBgMessage({
                          type: 'fdi-settings',
                          patch: { manualLockedFleets: next },
                        });
                      }}
                    >
                      {isLocked ? '🔒' : '🔓'}
                    </button>
                  </div>
                </div>

                <div className={`fleet-ships ${hasSeventh ? 'has-seventh' : ''}`}>
                  {slotIndices.map((idx) => {
                    const sid = fleet?.ships[idx];
                    const ship = sid ? snapshot.gameState.ships[sid] : undefined;
                    const mst = ship ? snapshot.gameState.masterShips[ship.shipId] : undefined;
                    if (!ship) {
                      return (
                        <div key={idx} className="fleet-ship-cell is-empty">
                          <span className="hp-text">-</span>
                        </div>
                      );
                    }

                    const meta = condMeta(ship.cond);
                    const isRepairTarget =
                      isAnchorage && akashi?.state === 'active' && akashiShipMap.has(ship.id);
                    const akashiProg = isRepairTarget
                      ? computeAkashiCellProgress(ship, akashi?.startAt, timeMod, now)
                      : null;
                    const displayHp = akashiProg?.hpNow ?? ship.nowHp;
                    const hpPct = Math.max(
                      0,
                      Math.min(100, Math.round((displayHp / Math.max(1, ship.maxHp)) * 100)),
                    );
                    const shipName = mst?.name ?? `艦#${ship.shipId}`;

                    return (
                      <div
                        key={ship.id}
                        className={`fleet-ship-cell ${akashiProg ? 'is-healing' : ''}`}
                      >
                        <div className="fleet-ship-top">
                          <span className="fleet-ship-name" title={shipName}>
                            {shipName}
                          </span>
                          <span
                            className={`cond-pill ${meta.cls}`}
                            title={`コンディション: ${ship.cond}`}
                          >
                            {meta.prefix}
                            {ship.cond}
                          </span>
                        </div>
                        <div className="fleet-ship-hp">
                          <div className="hp-bar-track">
                            <div
                              className={`hp-bar-fill ${hpClass(displayHp, ship.maxHp)}`}
                              style={{ width: `${hpPct}%` }}
                            />
                          </div>
                          <span className="hp-text">
                            {akashiProg && akashiProg.projectedHp !== null && akashiProg.projectedHp > displayHp ? (
                              <>
                                {displayHp}→<span className="hp-heal-target">{akashiProg.projectedHp}</span>/{ship.maxHp}
                              </>
                            ) : (
                              `${displayHp}/${ship.maxHp}`
                            )}
                          </span>
                          {akashiProg?.nextAt && (
                            <span
                              className="ship-heal-cd tabular"
                              title={`次回HP回復: ${formatJstDateTime(akashiProg.nextAt)}`}
                            >
                              {formatRemaining(akashiProg.nextAt, now)}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {showSupplyWarning && (
                  <div className="fleet-supply-warn">
                    <span className="fleet-supply-label">母港給糧不足:</span>
                    <span className="fleet-supply-reasons" title={supplyReasons.join(' / ')}>
                      {supplyReasons.join('・')}
                    </span>
                    <button
                      type="button"
                      className="fleet-supply-reset"
                      onClick={() =>
                        void sendBgMessage({
                          type: 'patch-cloud-settings',
                          patch: { calculation: { fatigueTargets: { [slotKey]: 49 } } },
                        })
                      }
                    >
                      49に戻す
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="dock-pane">
          <div className="dock-group">
            <div className="dock-group-head">
              <span>入渠ドック</span>
              <span className="muted tabular">
                {openRepairCount > 0 ? `${activeRepairCount}/${openRepairCount}` : '—'}
              </span>
            </div>
            {[1, 2, 3, 4].map((slot) => {
              const dock = snapshot.gameState.ndocks[slot];
              const t = snapshot.timers.find((x) => x.id === `repair:${slot}`);
              const isObserved = dock !== undefined;
              const isLocked = isObserved && dock.state < 0;
              const isEmpty = isObserved && dock.state === 0;
              const isActive = isObserved && dock.state > 0;
              const dockLinkKey = isActive ? `ndock:${slot}` : null;

              const badgeText = !isObserved
                ? '未観測'
                : isLocked
                  ? '未開放'
                  : isEmpty
                    ? '空き'
                    : '入渠';

              return (
                <div
                  key={slot}
                  className={`dock-row ${!isObserved || isLocked ? 'is-locked' : isEmpty ? 'is-empty' : ''} ${
                    dockLinkKey && linkedKey === dockLinkKey ? 'is-linked' : ''
                  }`}
                  onMouseEnter={dockLinkKey ? () => setHoveredKey(dockLinkKey) : undefined}
                  onMouseLeave={dockLinkKey ? () => setHoveredKey(null) : undefined}
                >
                  <span className="dock-row-slot">#{slot}</span>
                  <span className={`badge ${isActive ? 'badge-accent' : ''}`}>{badgeText}</span>
                  <span className="dock-row-name">{isActive ? t?.name || '入渠中' : '-'}</span>
                  <span className="dock-row-time tabular">
                    {isActive && t?.endAt ? formatTargetTime(t.endAt, now, snapshot.timeMode) : '-'}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="dock-group">
            <div className="dock-group-head">
              <span>建造ドック</span>
              <span className="muted tabular">
                {openBuildCount > 0 ? `${activeBuildCount}/${openBuildCount}` : '—'}
              </span>
            </div>
            {[1, 2, 3, 4].map((slot) => {
              const dock = snapshot.gameState.kdocks[slot];
              const t = snapshot.timers.find((x) => x.id === `build:${slot}`);
              const isObserved = dock !== undefined;
              const isLocked = isObserved && dock.state < 0;
              const isEmpty = isObserved && dock.state === 0;
              const isComplete = isObserved && dock.state === 3;
              const isActive = isObserved && dock.state > 0 && !isComplete;
              const dockLinkKey = isActive ? `kdock:${slot}` : null;

              const badgeText = !isObserved
                ? '未観測'
                : isLocked
                  ? '未開放'
                  : isEmpty
                    ? '空き'
                    : isComplete
                      ? '完了'
                      : '建造';

              const name =
                isActive || isComplete
                  ? snapshot.cloudSettings.hideBuildName
                    ? '艦名非表示'
                    : t?.name || '建造中'
                  : '-';

              return (
                <div
                  key={slot}
                  className={`dock-row ${!isObserved || isLocked ? 'is-locked' : isEmpty ? 'is-empty' : ''} ${
                    dockLinkKey && linkedKey === dockLinkKey ? 'is-linked' : ''
                  }`}
                  onMouseEnter={dockLinkKey ? () => setHoveredKey(dockLinkKey) : undefined}
                  onMouseLeave={dockLinkKey ? () => setHoveredKey(null) : undefined}
                >
                  <span className="dock-row-slot">#{slot}</span>
                  <span
                    className={`badge ${
                      isComplete ? 'badge-ok' : isActive ? 'badge-accent' : ''
                    }`}
                  >
                    {badgeText}
                  </span>
                  <span className="dock-row-name">{name}</span>
                  <span className="dock-row-time tabular">
                    {isActive && t?.endAt
                      ? formatTargetTime(t.endAt, now, snapshot.timeMode)
                      : isComplete
                        ? '完了'
                        : '-'}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<PopupApp />);
