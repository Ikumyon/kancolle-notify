import * as v from 'valibot';

export const RuntimeStateSchema = v.object({
  pid: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(0xffff_ffff)),
  port: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(65535)),
  token: v.pipe(v.string(), v.minLength(1)),
  mode: v.picklist(['daemon', 'temporary']),
});
export type RuntimeState = v.InferOutput<typeof RuntimeStateSchema>;

export const LocalNotifyConfigSchema = v.object({
  muted: v.optional(v.boolean(), false),
  sounds: v.optional(v.record(v.string(), v.string()), () => ({})),
  icons: v.optional(v.record(v.string(), v.string()), () => ({})),
  appWindowMode: v.optional(v.boolean(), false),
});
export type LocalNotifyConfig = v.InferOutput<typeof LocalNotifyConfigSchema>;

export const LocalConfigSchema = v.object({
  // 未設定・再登録時も設定を読み込めるようにし、認証情報は接続設定の保存時に検証する。
  serverUrl: v.optional(v.string(), ''),
  deviceId: v.optional(v.string(), ''),
  deviceToken: v.optional(v.string(), ''),
  localNotify: v.optional(LocalNotifyConfigSchema, () => ({})),
});
export type LocalConfig = v.InferOutput<typeof LocalConfigSchema>;
