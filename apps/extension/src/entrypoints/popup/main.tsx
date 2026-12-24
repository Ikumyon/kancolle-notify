import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ExtensionViewSnapshot, FleetState, GameState, ShipState } from '../../core/types.ts';
import {
  formatJstDateTime,
  formatRemaining,
  formatTargetTime,
  syncStatusLabel,
} from '../../ui/format.ts';
import { sendBgMessage, useClock, useExtensionView } from '../../ui/hooks.ts';
import { hasNosaki } from '../../core/game.ts';
import { upcomingNotifications } from '../../core/notifications.ts';
import './popup.css';

const MIN_REPAIR_MS = 1_200_000;
const REPAIR_MINUTE_MS = 60_000;

function condMeta(cond: number): { cls: string; prefix: string } {
  if (cond >= 50) return { cls: 'cond-sparkle', prefix: '✦ ' };
  if (cond >= 40) return { cls: 'cond-normal', prefix: '' };
  if (cond >= 30) return { cls: 'cond-tired', prefix: '疲 ' };
  return { cls: 'cond-exhausted', prefix: '疲 ' };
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

type Detail = { label: string; text: string; slot?: number; warn?: boolean };

function Docks({ view, now, linked, open }: {
  view: ExtensionViewSnapshot;
  now: number;
  linked: string | null;
  open: (detail: Detail) => void;
}) {
  return (
    <section className="docks">
      {(['repair', 'build'] as const).map(kind => {
        const build = kind === 'build';
        const docks = build ? view.gameState.kdocks : view.gameState.ndocks;
        const slots = [1, 2, 3, 4];
        const count = slots.filter(i => (docks[i]?.state ?? -1) >= 0).length;
        const used = slots.filter(i => (docks[i]?.state ?? -1) > 0).length;
        const title = build ? '建造' : '入渠';
        return (
          <article key={kind}>
            <header><strong>{title}ドック</strong><small>{count ? used + '/' + count : '—'}</small></header>
            {slots.map(i => {
              const state = docks[i]?.state;
              const timer = view.timers.find(t => t.id === kind + ':' + i);
              const done = build && state === 3;
              const active = state !== undefined && state > 0;
              const status = state === undefined ? '未観測' : state < 0 ? '未開放' :
                state === 0 ? '空き' : done ? '完了' : title + '中';
              const name = build && view.cloudSettings.hideBuildName ? '艦名非表示' : timer?.name || status;
              const key = (build ? 'kdock:' : 'ndock:') + i;
              return (
                <button key={i} disabled={!active} className={'dock' + (linked === key ? ' linked' : '')}
                  onClick={() => open({ label: title + ' #' + i, text: name + '　' + status })}>
                  <small>#{i}</small><span className={active ? 'ok' : ''}>{status}</span>
                  <span className="name">{active && name !== status ? name : ''}</span>
                  <time>{active && !done && timer?.endAt ? formatTargetTime(timer.endAt, now, view.timeMode) : ''}</time>
                </button>
              );
            })}
          </article>
        );
      })}
    </section>
  );
}

function PopupApp() {
  const { snapshot } = useExtensionView('popup');
  const now = useClock(1000);
  const [page, setPage] = useState(0);
  const [linkedKey, setLinkedKey] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const upcomingPanelRef = useRef<HTMLDivElement>(null);
  const upcomingListRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const open = (info: Detail) => {
    setDetail(info);
    dialogRef.current?.showModal();
  };
  const upcoming = useMemo(() => snapshot ? upcomingNotifications(snapshot, now) : [], [snapshot, now]);
  const pageCount = Math.max(1, Math.ceil(upcoming.length / 4));
  const lastPage = pageCount - 1;
  const safePage = Math.min(page, lastPage);
  const pageStart = safePage * 4;
  const pageItems = upcoming.slice(pageStart, pageStart + 4);

  const changePage = useCallback(
    (direction: number) => {
      setPage((prev) => Math.max(0, Math.min(lastPage, Math.min(prev, lastPage) + direction)));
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
  const { gameState, cloudSettings, timeMode } = snapshot;
  const calc = cloudSettings.calculation;
  const clock = (at: number) => formatTargetTime(at, now, timeMode);
  const targetFor = (slot: number) => snapshot.fatigueDetails[slot]?.target ?? calc.fatigueTarget;
  const changeTarget = (slot: number, target: number | null) => {
    if (hasNosaki(gameState, slot)) {
      void sendBgMessage({ type: 'set-nosaki-target', slot, target });
    } else {
      void sendBgMessage({
        type: 'patch-cloud-settings',
        patch: { calculation: { fatigueTargets: { [slot]: target } } },
      });
    }
    dialogRef.current?.close();
  };
  const presets = (slot: number) => calc.fatiguePresets.map((value, index) => (
    <button key={index} aria-pressed={targetFor(slot) === value}
      onClick={() => changeTarget(slot, targetFor(slot) === value ? null : value)}>
      {value}
    </button>
  ));
  const dialogSlot = detail?.slot;
  return (
    <main>
      <header className="toolbar">
        <strong>艦これ通知</strong>
        <span className={snapshot.collectorActive ? 'ok' : 'warn'}>
          {snapshot.collectorActive ? '観測中' : '観測待ち'}
        </span>
        <span className={snapshot.syncStatus === 'failed' ? 'bad' : ''}>
          {snapshot.connected ? syncStatusLabel(snapshot.syncStatus) : '未接続'}
        </span>
        {snapshot.lastObservedAt && <small>最終観測 {formatJstDateTime(snapshot.lastObservedAt)}</small>}
        <div className="tools">
          {(['remain', 'end'] as const).map(mode => (
            <button key={mode} aria-pressed={timeMode === mode}
              onClick={() => void sendBgMessage({ type: 'set-time-mode', mode })}>
              {mode === 'remain' ? '残り時間' : '時刻'}
            </button>
          ))}
        </div>
        <a href="devtools-panel.html" target="_blank" rel="noreferrer">観測</a>
        <a href="options.html#reservations" target="_blank" rel="noreferrer">予約</a>
        <a href="options.html" target="_blank" rel="noreferrer">設定</a>
      </header>
      <section className="upcoming" ref={upcomingPanelRef} aria-label="直近の通知">
        <button disabled={!safePage} aria-label="前の予定" onClick={() => changePage(-1)}>‹</button>
        <div className="events" ref={upcomingListRef}>
          {!upcoming.length && <span className="empty">
            {!snapshot.connected ? '未接続' : snapshot.notificationTimers === null ? '通知予定を未取得' : '通知予定なし'}
          </span>}
          {pageItems.map(item => (
            <button key={item.id} className="event" onClick={() => {
              setLinkedKey(item.link);
              open({ label: item.title, text: item.description.replace(/\s+/g, ' ') + '\n通知 ' +
                formatTargetTime(item.notifyAt, now, 'end') + (item.estimated ? '（推定）' : '') +
                '\n終了 ' + formatJstDateTime(item.endAt) + '（残り ' + formatRemaining(item.endAt, now) + '）' });
            }}>
              <span>{item.title}</span><time>{clock(item.notifyAt)}</time>
              <small>{item.estimated ? '推定 · ' : ''}{item.description}</small>
            </button>
          ))}
        </div>
        <small>{safePage + 1}/{pageCount}</small>
        <button disabled={safePage >= lastPage} aria-label="次の予定" onClick={() => changePage(1)}>›</button>
      </section>
      <section className="fleets">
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
            const slotIndices = (fleet?.ships.length ?? 0) > 6 ? [0, 1, 2, 3, 4, 5, 6] : [0, 1, 2, 3, 4, 5];
            const effectiveTarget = targetFor(slot);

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

            const nextSupply = fatigueDetail?.supply?.valid ? fatigueDetail.nextSupplyAt : null;
            const supplyTime = nextSupply && (nextSupply > now ? clock(nextSupply) : '母港確認');
            const status = !isObserved ? '未観測' :
              isExpedition ? (missionEndAt ? '遠征 ' + clock(missionEndAt) : '出撃中') :
              showSupplyWarning ? '給糧不足' :
              supplyTime ? (fatigueDetail?.supplyEstimated ? '推定給糧 ' : '給糧 ') + supplyTime :
              isAnchorage ? '泊地 ' + (akashi?.endAt ? clock(akashi.endAt) : akashiDetail?.reason ?? '待機') :
              isFatigue && fatigue?.endAt ? '疲労 ' + clock(fatigue.endAt) : '待機';
            const title = '第' + slot + '艦隊';
            const fdi = snapshot.fdiEvaluation.lockedSlots.includes(slot);
            const details = () => open({
              slot, label: title, warn: showSupplyWarning,
              text: [
                fleet?.name !== title && fleet?.name,
                status, isExpedition && missionName, supplyReasons.join('・'),
                supplyTime && !status.includes('給糧') && '次回給糧 ' + supplyTime,
                isFatigue && !status.startsWith('疲労') && fatigue?.endAt && '疲労回復 ' + clock(fatigue.endAt),
                isAnchorage && akashi?.endAt && '泊地修理 ' + clock(akashi.endAt),
                fatigueDetail?.minCond != null && '最低Cond ' + fatigueDetail.minCond,
                fdi && 'FDI ロック中',
              ].filter(Boolean).join('\n'),
            });
            return (
              <article key={slot} className={linkedKey === 'fleet:' + slot ? 'linked' : ''}>
                <header className="fleet-head">
                  <button className="summary" onClick={details}>
                    <strong>{title}</strong>
                    {fdi && <b className="warn">FDI</b>}
                    <span className={showSupplyWarning || isFatigue && !supplyTime ? 'warn' : 'accent'}>{status}</span>
                  </button>
                  <div className="tools">
                    {!calc.fatiguePresets.includes(effectiveTarget) && (
                      <button aria-pressed={true} aria-label={title + 'の目標と詳細'} onClick={details}>
                        {effectiveTarget}
                      </button>
                    )}
                    {presets(slot)}
                    <button aria-label={title + 'の手動ロック'} aria-pressed={isLocked} onClick={() => {
                      const manualLockedFleets = isLocked
                        ? snapshot.fdiSettings.manualLockedFleets.filter(s => s !== slot)
                        : [...snapshot.fdiSettings.manualLockedFleets, slot];
                      void sendBgMessage({ type: 'fdi-settings', patch: { manualLockedFleets } });
                    }}>
                      <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="2">
                        <path d={'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0' + (isLocked ? 'v3' : '') + ' M12 14v3'} />
                      </svg>
                    </button>
                  </div>
                </header>
                  {slotIndices.map((idx) => {
                    const sid = fleet?.ships[idx];
                    const ship = sid ? snapshot.gameState.ships[sid] : undefined;
                    const mst = ship ? snapshot.gameState.masterShips[ship.shipId] : undefined;
                    if (!ship) return <div className="ship" key={idx}><small>{idx+1}</small></div>;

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
                    const level = hpClass(displayHp, ship.maxHp);
                    const damage = level === 'hp-crit' ? '大破' : level === 'hp-low' ? '中破' :
                      level === 'hp-mid' ? '小破' : '';
                    const heal = akashiProg?.projectedHp;
                    const hp = displayHp + (heal && heal > displayHp ? '→' + heal : '') + '/' + ship.maxHp;
                    const next = akashiProg?.nextAt;
                    return (
                      <button key={ship.id} className={'ship ' + level} onClick={() => open({
                        label: shipName,
                        text: [title, damage, '耐久 ' + hp, 'Cond ' + ship.cond,
                          next && '次回HP回復 ' + formatJstDateTime(next)].filter(Boolean).join('　'),
                      })}>
                        <small>{idx + 1}</small>
                        <span className="name">{shipName}</span>
                        <span className="condition">{damage || (next ? clock(next) : '')}</span>
                        <span className="bar"><i style={{width: hpPct + '%'}} /></span>
                        <span className="hp">{hp}</span>
                        <b className={meta.cls}>{meta.prefix}{ship.cond}</b>
                      </button>
                    );
                  })}
              </article>
            );
          })}
      </section>
      <Docks view={snapshot} now={now} linked={linkedKey} open={open} />
      <dialog ref={dialogRef} aria-labelledby="detail-title">
        <strong id="detail-title">{detail?.label}</strong>
        <p>{detail?.text}</p>
        {dialogSlot !== undefined && <>
          <p>目標Cond　{targetFor(dialogSlot)}</p>
          <div className="targets">
            {presets(dialogSlot)}
            <button onClick={() => changeTarget(dialogSlot, null)}>既定に戻す</button>
            {detail?.warn && <button onClick={() => changeTarget(dialogSlot, 49)}>49に戻す</button>}
          </div>
        </>}
        <form method="dialog"><button>閉じる</button></form>
      </dialog>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<PopupApp />);
