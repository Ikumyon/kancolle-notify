import assert from 'node:assert/strict';
import test from 'node:test';
import { safeParse } from 'valibot';
import { DEFAULT_SETTINGS, TimerUpdateBatchSchema, TimerBatchResponseSchema } from '@kancolle-notify/contract';
import { receipt, resolveTimerUpdate } from '../../server/src/domain/timer.ts';
import { beginBatch, settle, stage, observedSlots } from '../src/sync/slots.ts';
import { applyGameObservation, createInitialGameState } from '../src/core/game.ts';
import { computeAllTimers } from '../src/core/timers.ts';
import { fetchStatus } from '../src/sync/client.ts';

const id = 'expedition:2';
const make = (endAt, revision = 0) => ({
  id, kind: 'expedition', slot: 2, name: '第2艦隊', state: endAt ? 'active' : 'empty',
  startAt: null, endAt, revision, events: [{ id: 'complete', phase: 'complete', endAt }],
});
const response = result => ({ results: [receipt(result, DEFAULT_SETTINGS)], settingsRevision: 0, manualRevision: 0 });
const receive = (current, data) => resolveTimerUpdate(current, data, DEFAULT_SETTINGS, 100);

test('同じ観測の反復、観測時刻の変更、未観測では送信しない', () => {
  const current = make(5000, 7);
  const slots = { [id]: { current } };
  for (let i = 0; i < 1000; i++) stage(slots, { ...current, observedAt: i }, true, false, true);
  stage(slots, { ...make(null), state: 'pending' }, true, false, true);
  assert.deepEqual(beginBatch(slots), []);
  assert.deepEqual(slots, { [id]: { current } });
});

test('拡張未導入の環境を経た後、母港で空きを確認した枠だけを取り消す', () => {
  const before = createInitialGameState();
  const game = applyGameObservation(before, {
    api: 'api_port/port', observedAt: 100, responseDate: 100, params: {},
    data: { api_deck_port: [{ api_id: 2, api_name: '第2艦隊', api_mission: [0, 0, 0] }] },
  });
  const observed = observedSlots(before, game);
  const slots = { [id]: { current: make(6000, 8) } };
  const { timers } = computeAllTimers(game, DEFAULT_SETTINGS.calculation, 100);
  assert.equal(timers.length, 19);
  for (const t of timers) if (observed.has(t.id)) stage(slots, t, true, false, true);
  assert.deepEqual(beginBatch(slots), [make(null, 8)]);
});

test('送信中に元へ戻った場合、応答消失と再起動を経ても一度だけ訂正する', () => {
  const a = make(null, 5);
  const slots = { [id]: { current: a } };
  stage(slots, make(5000), true, false, true);
  const [change] = beginBatch(slots);
  assert.ok(safeParse(TimerUpdateBatchSchema, { timers: [change] }).success);
  const accepted = receive(a, change);
  assert.equal(accepted.status, 'accepted');
  stage(slots, a, true, false, true);
  const restored = structuredClone(slots);
  const duplicate = receive(accepted.timer, beginBatch(restored)[0]);
  assert.equal(duplicate.status, 'duplicate');
  const ack = response(duplicate);
  assert.equal('timer' in ack.results[0], false);
  assert.ok(safeParse(TimerBatchResponseSchema, ack).success);
  settle(restored, ack, false);
  const [cancel] = beginBatch(restored);
  assert.deepEqual(cancel, make(null, 6));
  settle(restored, response(receive(accepted.timer, cancel)), false);
  assert.deepEqual(beginBatch(restored), []);
});

test('旧端末の遅延送信は新しい番号で勝手に再送しない', () => {
  const slots = { [id]: { current: make(null, 7) } };
  stage(slots, make(4000), true, false, true);
  const current = make(8000, 8);
  const result = receive(current, beginBatch(slots)[0]);
  assert.equal(result.status, 'rejected');
  settle(slots, response(result), false);
  stage(slots, make(4000), true, false, false);
  assert.deepEqual(beginBatch(slots), []);
  stage(slots, make(null), true, false, true);
  assert.deepEqual(beginBatch(slots), [make(null, 8)]);
});

test('自動枠の更新では重複・手動予約・枠違い・更新番号不足を拒否する', () => {
  const t = make(1000);
  for (const timers of [[t,t], [{ ...t, slot: 4 }], [{ ...t, revision: undefined }],
    [{ ...t, id: 'manual:a', slot: null, kind: 'manual' }], [{ ...t, state: 'pending' }]]) {
    assert.equal(safeParse(TimerUpdateBatchSchema, { timers }).success, false);
  }
});

test('許可リスト外への送信はfetchの前に拒否する', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('実通信禁止'); });
  await assert.rejects(fetchStatus('https://example.invalid', 'mock'), { code: 'invalid_url' });
  assert.equal(fetch.mock.callCount(), 0);
});
