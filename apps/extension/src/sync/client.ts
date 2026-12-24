import * as v from 'valibot';
import { isValidServerUrl } from '../storage/config.ts';
import {
  CentralTimerSchema,
  type CentralTimer,
  InviteCreateResponseSchema,
  ManualTimerCreateRequestSchema,
  ManualTimerListResponseSchema,
  NotifyTestRequestSchema,
  NotifyTestResponseSchema,
  PROTOCOL_HEADER,
  PROTOCOL_VERSIONS,
  SettingsPatchSchema,
  SettingsSchema,
  StatusSnapshotSchema,
  TimerBatchResponseSchema,
  TimerUpdateBatchSchema,
  type InviteCreateResponse,
  type ManualTimerCreateRequest,
  type ManualTimerListResponse,
  type NotifyTestRequest,
  type NotifyTestResponse,
  type Settings,
  type SettingsPatch,
  type StatusSnapshot,
  type TimerBatchResponse,
  type TimerUpdateBatch,
} from '@kancolle-notify/contract';

export class CloudApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAt?: number;

  constructor(status: number, code: string, message: string, retryAt?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAt = retryAt;
  }
}

async function requestJson<T>(
  serverUrl: string,
  deviceToken: string,
  path: string,
  init: RequestInit,
  schema: v.BaseSchema<unknown, T, v.BaseIssue<unknown>>,
): Promise<T> {
  if (!isValidServerUrl(serverUrl)) throw new CloudApiError(400, 'invalid_url', '通知サーバーURLが不正です');
  const base = serverUrl.trim().replace(/\/+$/, '');
  const res = await fetch(`${base}${path}`, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${deviceToken}`,
      [PROTOCOL_HEADER]: String(PROTOCOL_VERSIONS.cloud_http),
      ...(init.headers ?? {}),
    },
  });

  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) {
    const retry = res.headers.get('Retry-After');
    const retryAt = retry && /^\d+$/.test(retry)
      ? Date.now() + Number(retry) * 1000
      : Date.parse(retry ?? '');
    const errObj = data?.['error'] as { code?: string; message?: string } | undefined;
    throw new CloudApiError(
      res.status,
      errObj?.code ?? `http_${res.status}`,
      errObj?.message ?? `HTTP ${res.status}`,
      Number.isFinite(retryAt) ? retryAt : undefined,
    );
  }

  const parsed = v.safeParse(schema, data);
  if (!parsed.success) {
    throw new CloudApiError(500, 'invalid_response', 'サーバー応答の形式が不正です');
  }
  return parsed.output;
}

export async function sendTimerBatch(
  serverUrl: string,
  deviceToken: string,
  batch: TimerUpdateBatch,
): Promise<TimerBatchResponse> {
  const validBatch = v.parse(TimerUpdateBatchSchema, batch);
  return requestJson(
    serverUrl,
    deviceToken,
    '/api/v1/timers',
    { method: 'POST', body: JSON.stringify(validBatch) },
    TimerBatchResponseSchema,
  );
}

export async function fetchStatus(serverUrl: string, deviceToken: string): Promise<StatusSnapshot> {
  return requestJson(serverUrl, deviceToken, '/api/v1/status', { method: 'GET' }, StatusSnapshotSchema);
}

export async function patchSettings(
  serverUrl: string,
  deviceToken: string,
  patch: SettingsPatch,
): Promise<Settings> {
  const validPatch = v.parse(SettingsPatchSchema, patch);
  return requestJson(
    serverUrl,
    deviceToken,
    '/api/v1/settings',
    { method: 'PATCH', body: JSON.stringify(validPatch) },
    SettingsSchema,
  );
}

export async function listManualTimers(
  serverUrl: string,
  deviceToken: string,
): Promise<ManualTimerListResponse> {
  return requestJson(
    serverUrl,
    deviceToken,
    '/api/v1/manual',
    { method: 'GET' },
    ManualTimerListResponseSchema,
  );
}

export async function createManualTimer(
  serverUrl: string,
  deviceToken: string,
  req: ManualTimerCreateRequest,
): Promise<CentralTimer> {
  const validReq = v.parse(ManualTimerCreateRequestSchema, req);
  return requestJson(
    serverUrl,
    deviceToken,
    '/api/v1/manual',
    { method: 'POST', body: JSON.stringify(validReq) },
    CentralTimerSchema,
  );
}

export async function cancelManualTimer(
  serverUrl: string,
  deviceToken: string,
  id: string,
): Promise<void> {
  await requestJson(
    serverUrl,
    deviceToken,
    `/api/v1/manual/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
    v.unknown(),
  );
}

export async function sendNotifyTest(
  serverUrl: string,
  deviceToken: string,
  req: NotifyTestRequest = { provider: 'all' },
): Promise<NotifyTestResponse> {
  const validReq = v.parse(NotifyTestRequestSchema, req);
  return requestJson(
    serverUrl,
    deviceToken,
    '/api/v1/notify/test',
    { method: 'POST', body: JSON.stringify(validReq) },
    NotifyTestResponseSchema,
  );
}

export async function createInvite(
  serverUrl: string,
  deviceToken: string,
): Promise<InviteCreateResponse> {
  return requestJson(
    serverUrl,
    deviceToken,
    '/api/v1/invites',
    { method: 'POST', body: '{}' },
    InviteCreateResponseSchema,
  );
}
