import type { SettingsPatch } from '@kancolle-notify/contract';
import type {
  ExtensionViewSnapshot,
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
  | { type: 'view-read' }
  | { type: 'retry-sync' }
  | { type: 'set-time-mode'; mode: 'remain' | 'end' }
  | { type: 'configure-server'; serverUrl: string; deviceToken: string }
  | { type: 'patch-cloud-settings'; patch: SettingsPatch }
  | { type: 'refresh-cloud-settings' }
  | { type: 'manual-list' }
  | { type: 'manual-create'; requestId: string; name: string; endAt: number }
  | { type: 'manual-cancel'; id: string }
  | { type: 'notify-test'; provider?: 'discord' | 'telegram' | 'desktop' | 'all' }
  | { type: 'create-invite' };

export type ExtensionPushEvent =
  | { type: 'view-changed' }
  | { type: 'fdiSnapshot'; fdi: FdiEvaluation };

export type ViewReadResponse = { ok: true; snapshot: ExtensionViewSnapshot };
export type FdiReadResponse = { ok: true; fdi: FdiEvaluation };
export type GenericOkResponse = { ok: boolean; error?: string; data?: unknown };
