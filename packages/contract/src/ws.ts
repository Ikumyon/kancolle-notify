import * as v from 'valibot';
import { DiagnosticsStateSchema } from './api.ts';
import { SettingsSchema } from './settings.ts';
import { CentralTimerSchema, TimerKindSchema } from './timer.ts';

const UnixMsSchema = v.pipe(v.number(), v.integer(), v.minValue(0));

export const WsSnapshotMessageSchema = v.object({
  type: v.literal('snapshot'),
  revision: v.pipe(v.number(), v.integer(), v.minValue(0)),
  now: UnixMsSchema,
  settings: SettingsSchema,
  timers: v.array(CentralTimerSchema),
  diagnostics: DiagnosticsStateSchema,
});
export type WsSnapshotMessage = v.InferOutput<typeof WsSnapshotMessageSchema>;

export const WsNotificationMessageSchema = v.object({
  type: v.literal('notification'),
  kind: TimerKindSchema,
  title: v.pipe(v.string(), v.maxLength(200)),
  body: v.pipe(v.string(), v.maxLength(500)),
  soundKind: TimerKindSchema,
  occurredAt: UnixMsSchema,
});
export type WsNotificationMessage = v.InferOutput<typeof WsNotificationMessageSchema>;

export const WsTimersUpdatedMessageSchema = v.object({
  type: v.literal('timers_updated'),
  revision: v.pipe(v.number(), v.integer(), v.minValue(0)),
  timers: v.array(CentralTimerSchema),
});
export type WsTimersUpdatedMessage = v.InferOutput<typeof WsTimersUpdatedMessageSchema>;

export const WsSettingsUpdatedMessageSchema = v.object({
  type: v.literal('settings_updated'),
  settings: SettingsSchema,
});
export type WsSettingsUpdatedMessage = v.InferOutput<typeof WsSettingsUpdatedMessageSchema>;

export const WsDiagnosticsUpdatedMessageSchema = v.object({
  type: v.literal('diagnostics_updated'),
  diagnostics: DiagnosticsStateSchema,
});
export type WsDiagnosticsUpdatedMessage = v.InferOutput<typeof WsDiagnosticsUpdatedMessageSchema>;

export const WsPingMessageSchema = v.object({
  type: v.literal('ping'),
  now: UnixMsSchema,
});
export type WsPingMessage = v.InferOutput<typeof WsPingMessageSchema>;

export const ServerToDaemonMessageSchema = v.variant('type', [
  WsSnapshotMessageSchema,
  WsNotificationMessageSchema,
  WsTimersUpdatedMessageSchema,
  WsSettingsUpdatedMessageSchema,
  WsDiagnosticsUpdatedMessageSchema,
  WsPingMessageSchema,
]);
export type ServerToDaemonMessage = v.InferOutput<typeof ServerToDaemonMessageSchema>;

export const WsPongMessageSchema = v.object({
  type: v.literal('pong'),
  now: UnixMsSchema,
});
export type WsPongMessage = v.InferOutput<typeof WsPongMessageSchema>;

export const WsSyncRequestMessageSchema = v.object({
  type: v.literal('sync_request'),
});
export type WsSyncRequestMessage = v.InferOutput<typeof WsSyncRequestMessageSchema>;

export const DaemonToServerMessageSchema = v.variant('type', [
  WsPongMessageSchema,
  WsSyncRequestMessageSchema,
]);
export type DaemonToServerMessage = v.InferOutput<typeof DaemonToServerMessageSchema>;
