import * as v from 'valibot';
import { ApiErrorDetailSchema } from './errors.ts';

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

export const UpdateReasonSchema = v.picklist(['observation', 'settings']);
export type UpdateReason = v.InferOutput<typeof UpdateReasonSchema>;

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

export const TimerUpdateItemSchema = v.object({
  sequence: v.pipe(v.number(), v.integer(), v.minValue(1)),
  observedAt: v.nullable(UnixMsSchema),
  reason: UpdateReasonSchema,
  timers: v.pipe(v.array(CentralTimerSchema), v.minLength(1), v.maxLength(32)),
});
export type TimerUpdateItem = v.InferOutput<typeof TimerUpdateItemSchema>;

export const TimerUpdateBatchSchema = v.object({
  updates: v.pipe(v.array(TimerUpdateItemSchema), v.minLength(1), v.maxLength(25)),
});
export type TimerUpdateBatch = v.InferOutput<typeof TimerUpdateBatchSchema>;

export const UpdateReceiptStatusSchema = v.picklist(['accepted', 'duplicate', 'rejected']);
export type UpdateReceiptStatus = v.InferOutput<typeof UpdateReceiptStatusSchema>;

export const UpdateReceiptSchema = v.object({
  sequence: v.pipe(v.number(), v.integer(), v.minValue(1)),
  status: UpdateReceiptStatusSchema,
  receivedAt: UnixMsSchema,
  alarmArmed: v.boolean(),
  error: v.optional(ApiErrorDetailSchema),
});
export type UpdateReceipt = v.InferOutput<typeof UpdateReceiptSchema>;

export const TimerBatchResponseSchema = v.object({
  results: v.array(UpdateReceiptSchema),
  timers: v.array(CentralTimerSchema),
});
export type TimerBatchResponse = v.InferOutput<typeof TimerBatchResponseSchema>;
