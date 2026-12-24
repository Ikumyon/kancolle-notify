import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { DEFAULT_SETTINGS } from '@kancolle-notify/contract';
import { ServerRepository } from '../src/storage/repository.ts';
import { dispatchDueDeliveries } from '../src/notify/dispatcher.ts';

const desktop = { desktop: true, discord: false, telegram: false };
const all = { desktop: true, discord: true, telegram: true };
const settings = { ...DEFAULT_SETTINGS, providers: { discord: true, telegram: true } };
const env = {
  DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/mock',
  TELEGRAM_BOT_TOKEN: 'mock',
  TELEGRAM_CHAT_ID: '1',
};

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const calls = [];
  const sql = {
    exec(query, ...args) {
      if (query.trimStart().startsWith('CREATE')) return db.exec(query);
      calls.push({ query, args });
      const stmt = db.prepare(query);
      if (stmt.columns().length) return { toArray: () => stmt.all(...args) };
      return { rowsWritten: stmt.run(...args).changes };
    },
  };
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('実通信は禁止です');
  });
  const restart = () => new ServerRepository(sql);
  return { db, calls, fetch, restart, repo: restart() };
}

function timer(kind = 'expedition', slot = 2, endAt = 10_000) {
  return {
    kind, id: `${kind}:${slot ?? 'abc'}`, slot, name: '予約名', revision: 1,
    state: 'active', startAt: 100, endAt, updatedAt: 100,
    events: [{ id: 'complete', phase: 'complete', endAt }],
  };
}

test('設定と手動予約の差分番号は別々に進み、再起動後も各更新の書き込みは1件', t => {
  const { repo, calls, restart } = fixture(t);
  assert.equal(repo.getRevision(), 0);
  calls.length = 0;
  repo.bumpRevision('revision');
  repo.bumpRevision('settingsRevision');
  repo.bumpRevision('manualRevision');
  repo.bumpRevision('manualRevision');
  assert.equal(calls.length, 4);
  const restored = restart();
  assert.equal(restored.getRevision(), 4);
  assert.deepEqual(restored.revisions(), { settingsRevision: 1, manualRevision: 2 });
});

test('19枠を再照合しても追加SQLなし。1枠の時刻変更は他の配信に触れない', (t) => {
  const { repo, db, calls } = fixture(t);
  const timers = ['expedition', 'repair', 'build', 'akashi', 'fatigue'].flatMap((kind) =>
    [1, 2, 3, 4].filter((n) => kind !== 'expedition' || n !== 1).map((n) => timer(kind, n)));
  for (const item of timers) repo.upsertTimer(item);
  repo.reconcileDeliveries(timers, settings, 100, all);
  assert.equal(repo.getNextPendingDueAt(), 10_000);
  calls.length = 0;
  repo.reconcileDeliveries(timers, settings, 200, all);
  assert.equal(repo.getNextPendingDueAt(), 10_000);
  assert.equal(calls.length, 0);
  const changed = { ...timer('expedition', 2, 5000), revision: 2 };
  repo.upsertTimer(changed);
  repo.reconcileDeliveries([changed], settings, 300, all);
  assert.equal(repo.getNextPendingDueAt(), 5000);
  assert.equal(db.prepare('SELECT count(*) AS n FROM deliveries').get().n, 57);
  for (const { query, args } of calls) {
    if (!query.startsWith('SELECT')) assert.ok(args[0].startsWith(changed.id));
  }
  repo.reconcileDeliveries([{ ...changed, state: 'empty' }], settings, 400, all);
  assert.equal(repo.getNextPendingDueAt(), 10_000);
});

test('一部の配信先だけ429。改名、再起動後にも再送時刻と他の送信済み状態を維持', async (t) => {
  const { repo, fetch, restart } = fixture(t);
  const item = timer();
  repo.upsertTimer(item);
  repo.saveSettings(settings);
  repo.reconcileDeliveries([item], settings, 100, all);
  fetch.mock.mockImplementation(async (url) => url === env.DISCORD_WEBHOOK_URL
    ? new Response(null, { status: 204 })
    : Response.json({ error_code: 429, parameters: { retry_after: 9 } }, { status: 429 }));
  const result = await dispatchDueDeliveries(repo, env, 10_000, () => 1);
  assert.equal(result.sentCount, 2);
  const retry = repo.getNextPendingDueAt();
  assert.ok(retry >= 19_000);
  const next = restart();
  const renamed = { ...item, name: '改名', revision: 2 };
  next.upsertTimer(renamed);
  next.reconcileDeliveries([renamed], settings, 11_000, all);
  assert.equal(next.getNextPendingDueAt(), retry);
  fetch.mock.mockImplementation(async () => Response.json({ ok: true }));
  assert.equal((await dispatchDueDeliveries(next, env, retry, () => 1)).sentCount, 1);
  assert.equal(fetch.mock.callCount(), 3);
  assert.match(fetch.mock.calls[2].arguments[0], /telegram/);
  next.reconcileDeliveries([renamed], { ...settings, offsetSec: 3600 }, retry, all);
  assert.equal(next.getNextPendingDueAt(), null);
});

test('応答消失後の再試行は再起動を挟んでも1回まで', async (t) => {
  const { repo, fetch, restart } = fixture(t);
  const item = timer();
  repo.upsertTimer(item);
  repo.reconcileDeliveries([item], settings, 100, { ...desktop, discord: true });
  await dispatchDueDeliveries(repo, env, item.endAt, () => 0);
  const next = restart();
  fetch.mock.mockImplementation(async () => new Response(null, { status: 503 }));
  await dispatchDueDeliveries(next, env, next.getNextPendingDueAt(), () => 0);
  assert.equal(next.getNextPendingDueAt(), null);
  assert.equal(fetch.mock.callCount(), 2);
  assert.ok(next.listDiagLogs().some((entry) => entry.message.includes('結果不明')));
});

test('Desktop未接続は成功に含めず、完了した手動予約は一覧から除外し本文を残さない', async (t) => {
  const { repo, restart, fetch } = fixture(t);
  const item = timer('manual', null);
  repo.upsertTimer(item);
  repo.reconcileDeliveries([item], settings, 100, desktop);
  const result = await dispatchDueDeliveries(repo, {}, item.endAt, () => 0);
  assert.equal(result.sentCount, 0);
  assert.equal(result.removedTimers[0].id, item.id);
  const next = restart();
  assert.deepEqual(next.listTimers(), []);
  assert.equal(next.getTimer(item.id).state, 'complete');
  assert.equal(next.getTimer(item.id).name, '');
  assert.equal(next.getNextPendingDueAt(), null);
  assert.equal(fetch.mock.callCount(), 0);
});

test('建造艦名を伏せ、通知先停止と再有効化後も同じ予約を一度だけ配信', async (t) => {
  const { repo } = fixture(t);
  const item = timer('build', 1);
  repo.upsertTimer(item);
  repo.reconcileDeliveries([item], settings, 100, desktop);
  repo.reconcileDeliveries([item], settings, 200, { ...desktop, desktop: false });
  assert.equal(repo.getNextPendingDueAt(), null);
  repo.reconcileDeliveries([item], settings, 300, desktop);
  const messages = [];
  await dispatchDueDeliveries(repo, {}, item.endAt, (msg) => messages.push(msg));
  assert.equal(messages.length, 1);
  assert.ok(!JSON.stringify(messages).includes(item.name));
  assert.equal(repo.getNextPendingDueAt(), null);
});

test('認証の再利用、端末削除、招待の一回性とTelegramの更新済み判定', (t) => {
  const { repo, calls, restart } = fixture(t);
  repo.insertDevice('device', 'name', 'hash', 1);
  const owner = repo.findDeviceByTokenHash('hash');
  assert.equal(owner.deviceId, 'device');
  calls.length = 0;
  assert.equal(repo.findDeviceByTokenHash('hash'), owner);
  assert.equal(calls.length, 0);
  assert.equal(repo.deleteDevice('device'), true);
  assert.equal(repo.findDeviceByTokenHash('hash'), null);
  repo.createInvite('active', 10, 1);
  repo.createInvite('expired', 2, 1);
  assert.equal(repo.consumeInvite('expired', 3), 'expired');
  assert.equal(repo.consumeInvite('active', 3), 'ok');
  repo.recordTelegramUpdate(123, 3);
  const next = restart();
  assert.equal(next.consumeInvite('active', 4), 'used');
  assert.equal(next.hasTelegramUpdate(123), true);
});

test('手動予約の取消後に再起動しても、元の期限まで再送では復活しない', (t) => {
  const { repo, restart } = fixture(t);
  const day = 86_400_000;
  const item = timer('manual', null, 3 * day);
  repo.upsertTimer(item);
  repo.reconcileDeliveries([item], settings, 100, all);
  repo.upsertTimer({ ...item, state: 'cancelled', updatedAt: 101 });
  const next = restart();
  assert.equal(next.getNextPendingDueAt(), null);
  next.upsertTimer({ ...item, id: 'manual:second', updatedAt: 2 * day });
  assert.equal(next.getTimer(item.id).state, 'cancelled');
  next.upsertTimer({ ...item, id: 'manual:third', updatedAt: 4 * day });
  assert.equal(next.getTimer(item.id), null);
});

test('泊地修理の開始と完了が別々に発火し、送信済みイベントは再作成されない', async (t) => {
  const { repo, restart } = fixture(t);
  const item = timer('akashi', 1);
  item.events.unshift({ id: 'start', phase: 'start', endAt: 5000 });
  repo.upsertTimer(item);
  repo.reconcileDeliveries([item], settings, 100, desktop);
  assert.equal(repo.getNextPendingDueAt(), 5000);
  assert.equal((await dispatchDueDeliveries(repo, {}, 5000, () => 1)).sentCount, 1);
  const next = restart();
  next.reconcileDeliveries([item], settings, 5100, desktop);
  assert.equal(next.getNextPendingDueAt(), 10_000);
  assert.equal((await dispatchDueDeliveries(next, {}, 10_000, () => 1)).sentCount, 1);
  assert.equal(next.getNextPendingDueAt(), null);
});
