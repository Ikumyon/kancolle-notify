import * as v from 'valibot';
import { dequal } from 'dequal/lite';
import { SettingsSchema } from './settings.ts';

export const TimerKindSchema = v.picklist([
  'expedition',
  'repair',
  'build',
  'akashi',
  'fatigue',
  'manual',
]);
export type TimerKind = v.InferOutput<typeof TimerKindSchema>;

export const TimerStateSchema = v.picklist([
  'active',
  'pending',
  'complete',
  'empty',
  'cancelled',
]);
export type TimerState = v.InferOutput<typeof TimerStateSchema>;

const UnixMsSchema = v.pipe(v.number(), v.integer(), v.minValue(0));

export const TimerEventSchema = v.object({
  id: v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,64}$/)),
  phase: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
  endAt: v.nullable(UnixMsSchema),
  text: v.optional(v.pipe(v.string(), v.maxLength(200))),
});
export type TimerEvent = v.InferOutput<typeof TimerEventSchema>;

export const CentralTimerSchema = v.pipe(
  v.object({
    id: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
    kind: TimerKindSchema,
    slot: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(4))),
    name: v.pipe(v.string(), v.maxLength(200)),
    state: TimerStateSchema,
    startAt: v.nullable(UnixMsSchema),
    endAt: v.nullable(UnixMsSchema),
    events: v.pipe(v.array(TimerEventSchema), v.minLength(1), v.maxLength(10)),
    revision: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
    observedAt: v.optional(v.nullable(UnixMsSchema)),
    updatedAt: v.optional(UnixMsSchema),
    notifyAt: v.optional(v.nullable(UnixMsSchema)),
  }),
  v.check((timer) => {
    if (timer.kind === 'manual') {
      return timer.slot === null;
    }
    return timer.slot !== null;
  }, 'slot must be null for manual timers and 1..4 for non-manual timers'),
  v.check((timer) => {
    if (timer.state !== 'active') {
      return true;
    }
    if (timer.endAt === null) {
      return false;
    }
    const eventEndAts = timer.events
      .map((ev) => ev.endAt)
      .filter((val): val is number => val !== null);
    if (eventEndAts.length === 0) {
      return false;
    }
    return Math.max(...eventEndAts) === timer.endAt;
  }, 'active timer endAt must match the maximum event endAt'),
);
export type CentralTimer = v.InferOutput<typeof CentralTimerSchema>;

// 配信時刻や観測メタデータはゲーム側の変更に含めない。
export function sameTimer(a: CentralTimer, b: CentralTimer, hideBuildName: boolean): boolean {
  return a.id === b.id && a.kind === b.kind && a.slot === b.slot &&
    (a.name === b.name || (hideBuildName && a.kind === 'build')) &&
    a.state === b.state && a.startAt === b.startAt && a.endAt === b.endAt &&
    dequal(a.events, b.events);
}

export const TimerUpdateBatchSchema = v.pipe(
  v.object({
    timers: v.pipe(v.array(CentralTimerSchema), v.minLength(1), v.maxLength(19)),
    settingsRevision: v.optional(UnixMsSchema),
    manualRevision: v.optional(UnixMsSchema),
  }),
  v.check(({ timers }) => new Set(timers.map(t => t.id)).size === timers.length &&
    timers.every(t => t.kind !== 'manual' && t.state !== 'pending' && t.slot !== null &&
      t.id === t.kind + ':' + t.slot && !(t.kind === 'expedition' && t.slot === 1) &&
      Number.isSafeInteger(t.revision) &&
      new Set(t.events.map(e => e.id)).size === t.events.length)),
);
export type TimerUpdateBatch = v.InferOutput<typeof TimerUpdateBatchSchema>;

// 受領済みの本文は送信元が持っている。競合時だけサーバーの現在値を返す。
export const UpdateReceiptSchema = v.variant('status', [
  v.object({
    id: v.string(),
    status: v.picklist(['accepted', 'duplicate']),
    revision: v.pipe(v.number(), v.integer(), v.minValue(0)),
    notifyAt: v.nullable(UnixMsSchema),
  }),
  v.object({ id: v.string(), status: v.literal('rejected'), timer: CentralTimerSchema }),
]);
export type UpdateReceipt = v.InferOutput<typeof UpdateReceiptSchema>;

export const TimerBatchResponseSchema = v.object({
  results: v.array(UpdateReceiptSchema),
  settingsRevision: UnixMsSchema,
  manualRevision: UnixMsSchema,
  settings: v.optional(SettingsSchema),
  manual: v.optional(v.array(CentralTimerSchema)),
});
export type TimerBatchResponse = v.InferOutput<typeof TimerBatchResponseSchema>;
