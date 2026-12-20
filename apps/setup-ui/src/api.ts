export interface LocalStatusResponse {
  defaultDir: string;
  releaseVersion: string;
  serverHash: string;
  hasEmbeddedBundle: boolean;
  existingServerUrl: string;
}

export interface ServerCheckResponse {
  reachable: boolean;
  serverVersion?: string;
  serverHash?: string;
  needsServerUpdate?: boolean;
  protocolCompatible?: boolean;
  protocolError?: string | null;
  error?: string;
}

export interface OptionalSecretsPayload {
  discordWebhookUrl?: string;
  telegramBotToken?: string;
  telegramChatId?: string;
  telegramWebhookSecret?: string;
}

export function getLocalToken(): string {
  return new URLSearchParams(window.location.search).get('token') ?? '';
}

async function setupFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-Local-Token': getLocalToken(),
      ...(init.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) {
    throw new Error((data?.['error'] as string | undefined) ?? `HTTP ${res.status}`);
  }
  return data as T;
}

export function fetchLocalStatus(): Promise<LocalStatusResponse> {
  return setupFetch('/setup/v1/local-status');
}

export function checkServerHealth(serverUrl: string): Promise<ServerCheckResponse> {
  return setupFetch('/setup/v1/server-check', {
    method: 'POST',
    body: JSON.stringify({ serverUrl }),
  });
}

export function fetchCloudflareAccounts(
  apiToken: string,
): Promise<{ accounts: Array<{ id: string; name: string }> }> {
  return setupFetch('/setup/v1/cloudflare/accounts', {
    method: 'POST',
    body: JSON.stringify({ apiToken }),
  });
}

export function runNewSetup(payload: {
  apiToken: string;
  accountId: string;
  targetDir: string;
  preset: 'both' | 'notify_only' | 'play_only';
  secrets?: OptionalSecretsPayload;
}): Promise<{ ok: boolean; serverUrl: string; deviceToken: string; targetDir: string }> {
  return setupFetch('/setup/v1/mode/new', { method: 'POST', body: JSON.stringify(payload) });
}

export function runDeployUpdate(payload: {
  targetDir: string;
  preset: 'both' | 'notify_only' | 'play_only';
  updateServer: boolean;
  apiToken?: string;
  accountId?: string;
  secrets?: OptionalSecretsPayload;
}): Promise<{ ok: boolean; targetDir: string; serverUpdated: boolean }> {
  return setupFetch('/setup/v1/mode/deploy', { method: 'POST', body: JSON.stringify(payload) });
}

export function runJoinSetup(payload: {
  serverUrl: string;
  inviteCode: string;
  deviceName: string;
  targetDir: string;
  preset: 'both' | 'notify_only' | 'play_only';
}): Promise<{ ok: boolean; serverUrl: string; deviceId: string; deviceToken: string }> {
  return setupFetch('/setup/v1/mode/join', { method: 'POST', body: JSON.stringify(payload) });
}

export function testConnection(serverUrl: string, deviceToken: string): Promise<{ ok: boolean }> {
  return setupFetch('/setup/v1/test-connection', {
    method: 'POST',
    body: JSON.stringify({ serverUrl, deviceToken }),
  });
}

export function testNotify(
  serverUrl: string,
  deviceToken: string,
  provider: 'discord' | 'telegram' | 'desktop' | 'all' = 'all',
): Promise<{ ok: boolean; results: Record<string, boolean> }> {
  return setupFetch('/setup/v1/test-notify', {
    method: 'POST',
    body: JSON.stringify({ serverUrl, deviceToken, provider }),
  });
}

export function runDeleteCloud(payload: {
  apiToken: string;
  accountId: string;
}): Promise<{ ok: boolean }> {
  return setupFetch('/setup/v1/mode/delete-cloud', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function shutdownSetup(): Promise<{ ok: boolean }> {
  return setupFetch('/setup/v1/shutdown', { method: 'POST', body: '{}' });
}
