import type { CalculationSettings } from '../contracts';

export function defaultCalculationSettings(): CalculationSettings {
  return { fatigueTarget: 49, fatiguePresets: [40, 49], fatigueTargets: {} };
}

function validTarget(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 54;
}

export function calculationSettings(current: CalculationSettings, patch: unknown): CalculationSettings {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) ||
    Object.keys(patch).some(key => !Object.hasOwn(current, key))) {
    throw new Error('invalid_calculation_settings');
  }
  const next = structuredClone(current);
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'fatigueTarget') {
      if (!validTarget(value)) throw new Error('invalid_fatigue_target');
      next.fatigueTarget = value;
    }
    if (key === 'fatiguePresets') {
      if (!Array.isArray(value) || value.length < 1 || value.length > 12 ||
        new Set(value).size !== value.length || !value.every(validTarget)) {
        throw new Error('invalid_fatigue_presets');
      }
      next.fatiguePresets = [...value];
    }
    if (key === 'fatigueTargets') {
      if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.entries(value).some(([id, target]) => !['1', '2', '3', '4'].includes(id) ||
          target !== null && !validTarget(target))) {
        throw new Error('invalid_fatigue_targets');
      }
      Object.assign(next.fatigueTargets, value);
    }
  }
  return next;
}
