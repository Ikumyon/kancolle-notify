import * as v from 'valibot';

const FatigueTargetValueSchema = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(54));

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
