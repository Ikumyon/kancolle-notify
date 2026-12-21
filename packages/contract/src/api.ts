import * as v from 'valibot';
import { SettingsSchema } from './settings.ts';
import { CentralTimerSchema, TimerKindSchema } from './timer.ts';

const UnixMsSchema = v.pipe(v.number(), v.integer(), v.minValue(0));

export const NOTIFICATION_HISTORY_LIMIT = 10;

export const HistoryEntrySchema = v.object({
  id: v.pipe(v.string(), v.minLength(1)),
  kind: TimerKindSchema,
  title: v.pipe(v.string(), v.maxLength(200)),
  body: v.pipe(v.string(), v.maxLength(500)),
  occurredAt: UnixMsSchema,
  channels: v.array(v.string()),
});
export type HistoryEntry = v.InferOutput<typeof HistoryEntrySchema>;

export const DiagnosticsStateSchema = v.object({
  enabled: v.boolean(),
  expiresAt: v.nullable(UnixMsSchema),
});
export type DiagnosticsState = v.InferOutput<typeof DiagnosticsStateSchema>;

export const DiagnosticsUpdateRequestSchema = v.object({
  enabled: v.boolean(),
  durationSec: v.optional(v.pipe(v.number(), v.integer(), v.minValue(60), v.maxValue(86400))),
});
export type DiagnosticsUpdateRequest = v.InferOutput<typeof DiagnosticsUpdateRequestSchema>;

export const StatusSnapshotSchema = v.object({
  revision: v.pipe(v.number(), v.integer(), v.minValue(0)),
  now: UnixMsSchema,
  settings: SettingsSchema,
  timers: v.array(CentralTimerSchema),
  history: v.array(HistoryEntrySchema),
  diagnostics: DiagnosticsStateSchema,
});
export type StatusSnapshot = v.InferOutput<typeof StatusSnapshotSchema>;

export const ManualTimerCreateRequestSchema = v.object({
  requestId: v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,64}$/)),
  name: v.pipe(v.string(), v.minLength(1), v.maxLength(200)),
  endAt: UnixMsSchema,
  text: v.optional(v.pipe(v.string(), v.maxLength(200))),
});
export type ManualTimerCreateRequest = v.InferOutput<typeof ManualTimerCreateRequestSchema>;

export const ManualTimerListResponseSchema = v.object({
  timers: v.array(CentralTimerSchema),
});
export type ManualTimerListResponse = v.InferOutput<typeof ManualTimerListResponseSchema>;

export const NotifyTestRequestSchema = v.object({
  provider: v.optional(v.picklist(['discord', 'telegram', 'desktop', 'all'])),
});
export type NotifyTestRequest = v.InferOutput<typeof NotifyTestRequestSchema>;

export const NotifyTestResponseSchema = v.object({
  ok: v.boolean(),
  results: v.record(v.string(), v.boolean()),
});
export type NotifyTestResponse = v.InferOutput<typeof NotifyTestResponseSchema>;

export const InviteCreateResponseSchema = v.object({
  code: v.pipe(v.string(), v.minLength(1)),
  expiresAt: UnixMsSchema,
});
export type InviteCreateResponse = v.InferOutput<typeof InviteCreateResponseSchema>;

export const DeviceJoinRequestSchema = v.object({
  code: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
  deviceName: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
});
export type DeviceJoinRequest = v.InferOutput<typeof DeviceJoinRequestSchema>;

export const DeviceJoinResponseSchema = v.object({
  deviceId: v.pipe(v.string(), v.check((id) => id.trim().length > 0 && !/\p{Cc}/u.test(id))),
  deviceToken: v.pipe(v.string(), v.minLength(16), v.maxLength(256), v.regex(/^[!-~]+$/)),
});
export type DeviceJoinResponse = v.InferOutput<typeof DeviceJoinResponseSchema>;

export const DeviceInfoSchema = v.object({
  deviceId: v.pipe(v.string(), v.minLength(1)),
  deviceName: v.pipe(v.string(), v.minLength(1)),
  createdAt: UnixMsSchema,
  lastSeenAt: v.nullable(UnixMsSchema),
});
export type DeviceInfo = v.InferOutput<typeof DeviceInfoSchema>;

export const DeviceListResponseSchema = v.object({
  devices: v.array(DeviceInfoSchema),
});
export type DeviceListResponse = v.InferOutput<typeof DeviceListResponseSchema>;

export const DiagLogEntrySchema = v.object({
  id: v.pipe(v.number(), v.integer(), v.minValue(1)),
  level: v.picklist(['error', 'info']),
  category: v.pipe(v.string(), v.minLength(1)),
  message: v.string(),
  createdAt: UnixMsSchema,
});
export type DiagLogEntry = v.InferOutput<typeof DiagLogEntrySchema>;

export const DiagnosticsLogsResponseSchema = v.object({
  logs: v.array(DiagLogEntrySchema),
});
export type DiagnosticsLogsResponse = v.InferOutput<typeof DiagnosticsLogsResponseSchema>;
