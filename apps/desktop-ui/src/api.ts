import type {
  CentralTimer,
  DeviceJoinRequest,
  DeviceListResponse,
  DiagnosticsLogsResponse,
  DiagnosticsState,
  InviteCreateResponse,
  LocalConfig,
  Settings,
  SettingsPatch,
  StatusSnapshot,
} from '@kancolle-notify/contract';

export interface AutostartStatus {
  enabled: boolean;
  pathMismatch: boolean;
  registeredPath: string | null;
  currentPath: string;
}

export interface LocalStateResponse {
  daemon: {
    connected: boolean;
    mode: 'daemon' | 'temporary';
    pid: number;
    lastError: string | null;
    snapshot: {
      revision: number;
      now: number;
      settings: Settings;
      timers: CentralTimer[];
      diagnostics: DiagnosticsState;
    } | null;
  };
  config: LocalConfig;
  autostart: AutostartStatus;
  customAppid: boolean;
}

export function getLocalToken(): string {
  const params = new URLSearchParams(window.location.search);
  return params.get('token') ?? '';
}

async function localFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getLocalToken();
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-Local-Token': token,
      ...(init.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) {
    throw new Error((data?.['error'] as string | undefined) ?? `HTTP ${res.status}`);
  }
  return data as T;
}

export function fetchLocalState(): Promise<LocalStateResponse> {
  return localFetch('/local/v1/state');
}

export function updateLocalConfig(cfg: LocalConfig): Promise<LocalConfig> {
  return localFetch('/local/v1/config', { method: 'PATCH', body: JSON.stringify(cfg) });
}

export function joinDevice(payload: DeviceJoinRequest & { serverUrl: string }): Promise<LocalConfig> {
  return localFetch('/local/v1/config/join', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateConnectionConfig(payload: {
  serverUrl: string;
  deviceId?: string;
  deviceToken: string;
}): Promise<LocalConfig> {
  return localFetch('/local/v1/config/connection', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function testLocalSound(kind: string): Promise<{ ok: boolean }> {
  return localFetch(`/local/v1/sound/test/${encodeURIComponent(kind)}`, { method: 'POST', body: '{}' });
}

export function testLocalNotify(kind: string): Promise<{ ok: boolean }> {
  return localFetch('/local/v1/notify/test-local', {
    method: 'POST',
    body: JSON.stringify({ kind }),
  });
}

export function openLocalDir(target: 'icons' | 'sounds'): Promise<{ ok: boolean; path?: string }> {
  return localFetch('/local/v1/open-dir', {
    method: 'POST',
    body: JSON.stringify({ target }),
  });
}

export function stopDaemon(): Promise<{ ok: boolean }> {
  return localFetch('/local/v1/daemon/stop', { method: 'POST', body: '{}' });
}

export function setAutostart(enabled: boolean): Promise<AutostartStatus> {
  return localFetch('/local/v1/os/autostart', { method: 'POST', body: JSON.stringify({ enabled }) });
}

export function setCustomAppid(enabled: boolean): Promise<{ enabled: boolean }> {
  return localFetch('/local/v1/os/appid', { method: 'POST', body: JSON.stringify({ enabled }) });
}

export function fetchCloudStatus(): Promise<StatusSnapshot> {
  return localFetch('/local/v1/cloud/status');
}

export function patchCloudSettings(patch: SettingsPatch): Promise<Settings> {
  return localFetch('/local/v1/cloud/settings', { method: 'PATCH', body: JSON.stringify(patch) });
}

export function createManualTimer(name: string, endAt: number): Promise<unknown> {
  return localFetch('/local/v1/cloud/manual', {
    method: 'POST',
    body: JSON.stringify({ requestId: crypto.randomUUID(), name, endAt }),
  });
}

export function cancelManualTimer(id: string): Promise<unknown> {
  return localFetch(`/local/v1/cloud/manual/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function testCloudNotify(): Promise<unknown> {
  return localFetch('/local/v1/cloud/notify/test', {
    method: 'POST',
    body: JSON.stringify({ provider: 'all' }),
  });
}

export function createInvite(): Promise<InviteCreateResponse> {
  return localFetch('/local/v1/cloud/invites', { method: 'POST', body: '{}' });
}

export function fetchDevices(): Promise<DeviceListResponse> {
  return localFetch('/local/v1/cloud/devices');
}

export function revokeDevice(deviceId: string): Promise<{ ok: boolean; deviceId: string }> {
  return localFetch(`/local/v1/cloud/devices/${encodeURIComponent(deviceId)}`, {
    method: 'DELETE',
  });
}

export function setDiagnostics(enabled: boolean, durationSec = 1800): Promise<DiagnosticsState> {
  return localFetch('/local/v1/cloud/diagnostics', {
    method: 'POST',
    body: JSON.stringify({ enabled, durationSec }),
  });
}

export function fetchDiagnosticsLogs(): Promise<DiagnosticsLogsResponse> {
  return localFetch('/local/v1/cloud/diagnostics/logs');
}
