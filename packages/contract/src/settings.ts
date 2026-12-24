import * as v from 'valibot';
import { dequal } from 'dequal/lite';

export const MAX_FATIGUE_TARGET = 54;
const FatigueTargetValueSchema = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(MAX_FATIGUE_TARGET));

export const SettingsSchema = v.object({
  offsetSec: v.pipe(v.number(), v.integer(), v.minValue(-3600), v.maxValue(3600)),
  hideBuildName: v.boolean(),
  providers: v.object({
    discord: v.boolean(),
    telegram: v.boolean(),
  }),
  categories: v.object({
    expedition: v.boolean(),
    repair: v.boolean(),
    build: v.boolean(),
    akashi: v.boolean(),
    fatigue: v.boolean(),
  }),
  calculation: v.object({
    fatigueTarget: FatigueTargetValueSchema,
    nosakiTarget: v.optional(FatigueTargetValueSchema),
    fatiguePresets: v.pipe(v.array(FatigueTargetValueSchema), v.minLength(1), v.maxLength(12)),
    fatigueTargets: v.object({
      '1': v.nullable(FatigueTargetValueSchema),
      '2': v.nullable(FatigueTargetValueSchema),
      '3': v.nullable(FatigueTargetValueSchema),
      '4': v.nullable(FatigueTargetValueSchema),
    }),
  }),
});
export type Settings = v.InferOutput<typeof SettingsSchema>;
export const sameSettings = (a: Settings, b: Settings): boolean => dequal(a, b);

export const SettingsPatchSchema = v.object({
  offsetSec: v.optional(v.pipe(v.number(), v.integer(), v.minValue(-3600), v.maxValue(3600))),
  hideBuildName: v.optional(v.boolean()),
  providers: v.optional(
    v.object({
      discord: v.optional(v.boolean()),
      telegram: v.optional(v.boolean()),
    }),
  ),
  categories: v.optional(
    v.object({
      expedition: v.optional(v.boolean()),
      repair: v.optional(v.boolean()),
      build: v.optional(v.boolean()),
      akashi: v.optional(v.boolean()),
      fatigue: v.optional(v.boolean()),
    }),
  ),
  calculation: v.optional(
    v.object({
      fatigueTarget: v.optional(FatigueTargetValueSchema),
      nosakiTarget: v.optional(v.nullable(FatigueTargetValueSchema)),
      fatiguePresets: v.optional(
        v.pipe(v.array(FatigueTargetValueSchema), v.minLength(1), v.maxLength(12)),
      ),
      fatigueTargets: v.optional(
        v.object({
          '1': v.optional(v.nullable(FatigueTargetValueSchema)),
          '2': v.optional(v.nullable(FatigueTargetValueSchema)),
          '3': v.optional(v.nullable(FatigueTargetValueSchema)),
          '4': v.optional(v.nullable(FatigueTargetValueSchema)),
        }),
      ),
    }),
  ),
});
export type SettingsPatch = v.InferOutput<typeof SettingsPatchSchema>;

export function mergeCalculationPatch(
  current: Settings['calculation'],
  patch: SettingsPatch['calculation'],
): Settings['calculation'] {
  const next = {
    ...current,
    fatigueTarget: patch?.fatigueTarget ?? current.fatigueTarget,
    fatiguePresets: patch?.fatiguePresets ?? current.fatiguePresets,
    fatigueTargets: { ...current.fatigueTargets },
  };
  // 未指定なら維持し、明示的な null で共通目標の継承に戻す。
  if (patch?.nosakiTarget === null) delete next.nosakiTarget;
  else if (patch?.nosakiTarget !== undefined) next.nosakiTarget = patch.nosakiTarget;
  for (const slot of ['1', '2', '3', '4'] as const) {
    const value = patch?.fatigueTargets?.[slot];
    if (value !== undefined) next.fatigueTargets[slot] = value;
  }
  return next;
}

export const DEFAULT_SETTINGS: Settings = {
  offsetSec: 0,
  hideBuildName: true,
  providers: {
    discord: false,
    telegram: false,
  },
  categories: {
    expedition: true,
    repair: true,
    build: true,
    akashi: true,
    fatigue: true,
  },
  calculation: {
    fatigueTarget: 49,
    fatiguePresets: [40, 49, 53],
    fatigueTargets: {
      '1': null,
      '2': null,
      '3': null,
      '4': null,
    },
  },
};
