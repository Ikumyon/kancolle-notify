import type { SettingsPatch } from '@kancolle-notify/contract';
import type {
  ExtensionViews,
  FdiEvaluation,
  FdiSettings,
  ObservedApi,
} from '../core/types.ts';

export type ExtensionMessage =
  | { type: 'collector'; active: boolean; error?: string }
  | { type: 'enqueue'; tabId: number; observation: ObservedApi }
  | { type: 'fdi-read' }
  | { type: 'fdi-dismiss' }
  | { type: 'fdi-settings'; patch: Partial<FdiSettings> }
  | { type: 'view-read'; view: keyof ExtensionViews }
  | { type: 'retry-sync' }
  | { type: 'set-time-mode'; mode: 'remain' | 'end' }
  | { type: 'set-nosaki-target'; slot: number; target: number | null }
  | { type: 'configure-server'; serverUrl: string; deviceToken: string }
  | { type: 'patch-cloud-settings'; patch: SettingsPatch }
  | { type: 'manual-list' }
  | { type: 'manual-create'; requestId: string; name: string; endAt: number }
  | { type: 'manual-cancel'; id: string }
  | { type: 'notify-test'; provider?: 'discord' | 'telegram' | 'desktop' | 'all' }
  | { type: 'create-invite' };

export type ExtensionPushEvent =
  | { type: 'view-changed' }
  | { type: 'fdiSnapshot'; fdi: FdiEvaluation };

export type ViewReadResponse<K extends keyof ExtensionViews> = { ok: true; snapshot: ExtensionViews[K] };
export type FdiReadResponse = { ok: true; fdi: FdiEvaluation };
export type GenericOkResponse = { ok: boolean; error?: string; data?: unknown };
