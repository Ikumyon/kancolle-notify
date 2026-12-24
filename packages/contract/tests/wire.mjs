import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { safeParse } from 'valibot';
import * as c from '../src/index.ts';

const schemas = {
  runtime: c.RuntimeStateSchema, local: c.LocalConfigSchema, health: c.HealthResponseSchema,
  timer: c.CentralTimerSchema, settings: c.SettingsSchema, server: c.ServerToDaemonMessageSchema,
  daemon: c.DaemonToServerMessageSchema, join: c.DeviceJoinRequestSchema, joined: c.DeviceJoinResponseSchema,
};

const cases = [];
function add(schema, label, data, valid = true) {
  const name = schema + '/' + label;
  const parsed = safeParse(schemas[schema], data);
  assert.equal(parsed.success, valid, 'Valibot: ' + name);
  cases.push({ name, schema, data, valid, expected: parsed.output });
}
function reject(schema, base, patches) {
  for (const [label, patch] of Object.entries(patches)) add(schema, label, { ...base, ...patch }, false);
}

const runtime = { pid: 1, port: 65535, mode: 'daemon', token: 'test' };
add('runtime', 'daemon', runtime);
add('runtime', 'temporary', { ...runtime, pid: 4294967295, port: 1, mode: 'temporary' });
reject('runtime', runtime, {
  pid: { pid: 0 }, overflow: { pid: 4294967296 }, port: { port: 0 }, high: { port: 65536 },
  token: { token: '' }, mode: { mode: 'unknown' }, type: { pid: '1' },
});
add('local', 'default', {});
add('local', 'partial', { localNotify: { muted: true } });
add('local', 'configured', {
  serverUrl: 'https://example.invalid', deviceId: 'pc', deviceToken: 'x'.repeat(48),
  localNotify: { muted: false, sounds: { build: 'a.wav' }, icons: {}, appWindowMode: true },
});
add('local', 'invalid', { localNotify: { muted: 1 } }, false);
const health = { serverVersion: '1', serverHash: 'abc', protocols: { cloud_http: [1], cloud_ws: [1, 2] } };
add('health', 'versions', health);
reject('health', health, { empty: { serverHash: '' }, zero: { protocols: { cloud_http: [0], cloud_ws: [1] } } });

const settings = c.DEFAULT_SETTINGS;
const calc = calculation => ({ calculation: { ...settings.calculation, ...calculation } });
add('settings', 'inheritNosaki', settings);
for (const nosakiTarget of [0, 54]) {
  add('settings', 'nosaki' + nosakiTarget, { ...settings, ...calc({ nosakiTarget }) });
}
const merged = c.mergeCalculationPatch(settings.calculation, { nosakiTarget: 0 });
const updated = c.mergeCalculationPatch(merged, { fatigueTarget: 53, fatigueTargets: { 1: 40 } });
assert.equal(updated.nosakiTarget, 0);
const reset = c.mergeCalculationPatch(updated, { nosakiTarget: null });
assert.equal('nosakiTarget' in reset, false);
assert.equal(reset.fatigueTarget, 53);
assert.equal(reset.fatigueTargets[1], 40);
for (const nosakiTarget of [null, 0, 54, -1, 55, 1.5]) {
  const result = safeParse(c.SettingsPatchSchema, { calculation: { nosakiTarget } });
  assert.equal(result.success, [null, 0, 54].includes(nosakiTarget));
  if (result.success) assert.equal(result.output.calculation.nosakiTarget, nosakiTarget);
}
for (const offsetSec of [-3600, 3600]) {
  add('settings', String(offsetSec), { ...settings, offsetSec, ...calc({
    fatigueTarget: 54, fatiguePresets: Array(12).fill(0), fatigueTargets: { 1: 0, 2: 54, 3: null, 4: 49 },
  }) });
}
reject('settings', settings, {
  low: { offsetSec: -3601 }, high: { offsetSec: 3601 }, target: calc({ fatigueTarget: 55 }),
  nosakiLow: calc({ nosakiTarget: -1 }), nosakiHigh: calc({ nosakiTarget: 55 }),
  nosakiNull: calc({ nosakiTarget: null }), nosakiFraction: calc({ nosakiTarget: 1.5 }),
  fleet: calc({ fatigueTargets: { 1: null, 2: 55, 3: null, 4: null } }),
  missing: calc({ fatigueTargets: {} }), empty: calc({ fatiguePresets: [] }),
  long: calc({ fatiguePresets: Array(13).fill(1) }), invalid: calc({ fatiguePresets: [55] }),
});
const event = { id: 'end', phase: 'complete', endAt: 2000 };
const timers = ['expedition', 'repair', 'build', 'akashi', 'fatigue', 'manual'].map(kind => ({
  id: kind, kind, slot: kind === 'manual' ? null : 4, name: '確認', state: 'active',
  startAt: 1000, endAt: 2000, events: [event], observedAt: null, notifyAt: null,
}));
for (const timer of timers) add('timer', timer.kind, timer);
const t = timers[0];
for (const state of ['pending', 'complete', 'empty', 'cancelled']) add('timer', state, { ...t, state, slot: 1 });
reject('timer', t, {
  zero: { slot: 0 }, high: { slot: 5 }, manual: { kind: 'manual' }, missing: { slot: null },
  state: { state: 'unknown' }, kind: { kind: 'unknown' }, wrongEnd: { endAt: 3000 },
  events: { events: [] }, eventId: { events: [{ ...event, id: 'a b' }] },
  long: { events: Array(11).fill(event) }, nullText: { events: [{ ...event, text: null }] },
  nullRevision: { revision: null }, name: { name: 'あ'.repeat(201) },
});
const { startAt, ...missingStart } = t;
add('timer', 'required nullable', missingStart, false);
const diagnostics = { enabled: false, expiresAt: null };
const snapshot = { type: 'snapshot', revision: 1, now: 1000, settings, timers, diagnostics };
const notification = { type: 'notification', kind: 'manual', title: '確認', body: '本文', soundKind: 'manual', occurredAt: 1 };
for (const msg of [snapshot, notification, { type: 'timers_updated', revision: 2, timers },
  { type: 'settings_updated', settings }, { type: 'diagnostics_updated', diagnostics }, { type: 'ping', now: 1 }]) {
  add('server', msg.type, msg);
}
reject('server', snapshot, { unknown: { type: 'unknown' }, nested: { timers: [{ ...t, slot: 9 }] },
  diagnostics: { diagnostics: { enabled: false } }, wrongType: { settings: [] } });
reject('server', notification, { sound: { soundKind: 'other' }, title: { title: '😀'.repeat(101) } });
add('daemon', 'pong', { type: 'pong', now: 123 });
add('daemon', 'sync', { type: 'sync_request' });
add('daemon', 'missing', { type: 'pong' }, false);
const join = { code: 'ABCDEFGH', deviceName: '自宅' };
add('join', 'register', join);
reject('join', join, { empty: { code: '' }, long: { deviceName: 'a'.repeat(101) } });
const joined = { deviceId: 'test', deviceToken: 'x'.repeat(32) };
add('joined', 'registered', joined);
reject('joined', joined, { empty: { deviceId: '' }, short: { deviceToken: '12345678' } });

if (process.argv[2] === 'emit') {
  process.stdout.write(JSON.stringify(cases.map(({ expected, ...input }) => input)));
} else {
  assert.equal(process.argv[2], 'verify');
  const rust = JSON.parse(readFileSync(0, 'utf8'));
  assert.equal(rust.header, c.PROTOCOL_HEADER);
  assert.deepEqual(rust.versions, c.PROTOCOL_VERSIONS);
  assert.deepEqual(rust.pong, { type: 'pong', now: 123 });
  assert.deepEqual(rust.local, safeParse(schemas.local, {}).output);
  const valid = cases.filter(test => test.valid);
  assert.equal(rust.replies.length, valid.length);
  valid.forEach(({ schema, name, expected }, i) => {
    const reply = rust.replies[i];
    assert.deepEqual(reply, expected, 'Serde: ' + name);
    assert.equal(safeParse(schemas[schema], reply).success, true, 'Rust → TS: ' + name);
  });
  console.log('契約検証に成功しました（' + cases.length + '件）');
}
