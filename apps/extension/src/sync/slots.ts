import { sameTimer, type CentralTimer, type TimerBatchResponse } from '@kancolle-notify/contract';
import type { GameState } from '../core/types.ts';

export type Change = CentralTimer & { revision: number };
export interface Slot {
  current?: CentralTimer;
  // HTTP応答が不明な場合も同一の送信内容と比較番号を維持する。
  sending?: Change;
  next?: CentralTimer;
  conflict?: boolean;
}
export type Slots = Record<string, Slot>;

export function observedSlots(prev: GameState, game: GameState): Set<string> {
  const ids = new Set<string>();
  for (const slot of [1, 2, 3, 4]) {
    const fleet = game.fleets[slot];
    if (fleet && fleet.mission !== prev.fleets[slot]?.mission) ids.add('expedition:' + slot);
    if (game.ndocks[slot] && game.ndocks[slot] !== prev.ndocks[slot]) ids.add('repair:' + slot);
    if (game.kdocks[slot] && game.kdocks[slot] !== prev.kdocks[slot]) ids.add('build:' + slot);
    if (fleet && (fleet !== prev.fleets[slot] ||
      game.awayFleets[slot] !== prev.awayFleets[slot] ||
      fleet.ships.some(id => game.ships[id] !== prev.ships[id]))) {
      ids.add('akashi:' + slot);
      ids.add('fatigue:' + slot);
    }
  }
  return ids;
}

export function stage(
  slots: Slots, timer: CentralTimer, initialized: boolean, hide: boolean, fresh: boolean,
): void {
  const slot = slots[timer.id] ?? {};
  if (timer.state === 'pending' || (slot.conflict && !fresh)) return;
  const reference = slot.sending ?? slot.current;
  // 初期照合より先に観測した空きは、取得するまで取り消し候補として残す。
  const unchanged = reference ? sameTimer(reference, timer, hide) :
    initialized && timer.state !== 'active';
  if (!slot.conflict && (slot.next ? !unchanged && sameTimer(slot.next, timer, hide) : unchanged)) return;
  const updated: Slot = { ...slot };
  delete updated.conflict;
  if (unchanged) delete updated.next;
  else updated.next = timer;
  if (!updated.next && !reference) delete slots[timer.id];
  else slots[timer.id] = updated;
}

export function beginBatch(slots: Slots): Change[] {
  const retry = Object.values(slots).flatMap(s => s.sending ? [s.sending] : []);
  if (retry.length) return retry;
  const changes: Change[] = [];
  for (const [id, slot] of Object.entries(slots)) {
    if (!slot.next) continue;
    const sending = { ...slot.next, revision: slot.current?.revision ?? 0 };
    slots[id] = { current: slot.current, sending };
    changes.push(sending);
  }
  return changes;
}

export function settle(
  slots: Slots, response: TimerBatchResponse, hide: boolean,
): void {
  const ids = new Set(Object.keys(slots).filter(id => slots[id]?.sending));
  for (const result of response.results) {
    if (!ids.delete(result.id) || (result.status === 'rejected' &&
        (result.timer.id !== result.id || result.timer.revision === undefined))) {
      throw new Error('同期応答の枠または更新番号が不正です');
    }
  }
  if (ids.size) throw new Error('同期応答に不足があります');
  for (const result of response.results) {
    const { id } = result;
    const { sending, next } = slots[id]!;
    if (result.status === 'rejected') {
      // 競合前の候補に新番号を付けて送り直さない。
      slots[id] = { current: result.timer, conflict: true };
    } else {
      slots[id] = { current: { ...sending!, revision: result.revision, notifyAt: result.notifyAt } };
      if (next) stage(slots, next, true, hide, false);
    }
  }
}
