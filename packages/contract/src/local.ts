import * as v from 'valibot';

export const RuntimeStateSchema = v.object({
  pid: v.pipe(v.number(), v.integer(), v.minValue(1)),
  port: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(65535)),
  token: v.pipe(v.string(), v.minLength(1)),
  mode: v.picklist(['daemon', 'temporary']),
});
export type RuntimeState = v.InferOutput<typeof RuntimeStateSchema>;

export const LocalNotifyConfigSchema = v.object({
  muted: v.boolean(),
  sounds: v.record(v.string(), v.string()),
  icons: v.record(v.string(), v.string()),
  appWindowMode: v.boolean(),
});
export type LocalNotifyConfig = v.InferOutput<typeof LocalNotifyConfigSchema>;

export const LocalConfigSchema = v.object({
  serverUrl: v.pipe(v.string(), v.minLength(1)),
  deviceId: v.pipe(v.string(), v.minLength(1)),
  deviceToken: v.pipe(v.string(), v.minLength(1)),
  localNotify: LocalNotifyConfigSchema,
});
export type LocalConfig = v.InferOutput<typeof LocalConfigSchema>;
