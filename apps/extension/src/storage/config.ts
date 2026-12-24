import { DEFAULT_SETTINGS, type Settings } from '@kancolle-notify/contract';
import { dequal } from 'dequal/lite';
import { DEFAULT_FDI_SETTINGS } from '../core/fdi.ts';
import type { FdiSettings } from '../core/types.ts';

export interface ExtensionLocalConfig {
  serverUrl: string;
  deviceToken: string;
  fdiSettings: FdiSettings;
  cloudSettings: Settings;
  timeMode: 'remain' | 'end';
}

const STORAGE_KEY = 'kancolle_notify_config';

export function isValidServerUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
    if (parsed.protocol === 'https:' && parsed.hostname.endsWith('.workers.dev')) {
      return true;
    }
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function isValidDeviceToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{32,200}$/.test(token.trim());
}

async function tryLoadInitialConfigFile(): Promise<{ serverUrl?: string; deviceToken?: string } | null> {
  try {
    const url = chrome.runtime.getURL('initial-config.json');
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = (await res.json()) as { serverUrl?: unknown; deviceToken?: unknown };
    return {
      serverUrl: typeof data.serverUrl === 'string' ? data.serverUrl : undefined,
      deviceToken: typeof data.deviceToken === 'string' ? data.deviceToken : undefined,
    };
  } catch {
    return null;
  }
}

export async function loadExtensionConfig(): Promise<ExtensionLocalConfig> {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  const raw = stored[STORAGE_KEY] as Partial<ExtensionLocalConfig> | undefined;

  let serverUrl = raw?.serverUrl ?? '';
  let deviceToken = raw?.deviceToken ?? '';

  if (!serverUrl || !deviceToken) {
    const initial = await tryLoadInitialConfigFile();
    if (initial?.serverUrl && initial?.deviceToken) {
      serverUrl = initial.serverUrl;
      deviceToken = initial.deviceToken;
    }
  }

  const valid = isValidServerUrl(serverUrl) && isValidDeviceToken(deviceToken);
  return {
    serverUrl: valid ? serverUrl.trim() : '',
    deviceToken: valid ? deviceToken.trim() : '',
    fdiSettings: raw?.fdiSettings ?? DEFAULT_FDI_SETTINGS,
    cloudSettings: raw?.cloudSettings ?? DEFAULT_SETTINGS,
    timeMode: raw?.timeMode ?? 'remain',
  };
}

export async function saveExtensionConfig(
  current: ExtensionLocalConfig,
  patch: Partial<ExtensionLocalConfig>,
): Promise<ExtensionLocalConfig> {
  const next: ExtensionLocalConfig = {
    serverUrl: patch.serverUrl !== undefined ? patch.serverUrl : current.serverUrl,
    deviceToken: patch.deviceToken !== undefined ? patch.deviceToken : current.deviceToken,
    fdiSettings: patch.fdiSettings ?? current.fdiSettings,
    cloudSettings: patch.cloudSettings ?? current.cloudSettings,
    timeMode: patch.timeMode ?? current.timeMode,
  };
  if (!dequal(current, next)) await chrome.storage.local.set({ [STORAGE_KEY]: next });
  return next;
}
