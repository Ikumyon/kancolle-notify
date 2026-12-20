import { DurableObject } from 'cloudflare:workers';
import { Hono, type Context } from 'hono';
import * as v from 'valibot';
import {
  API_ERROR_CODES,
  DaemonToServerMessageSchema,
  DeviceJoinRequestSchema,
  DiagnosticsUpdateRequestSchema,
  ManualTimerCreateRequestSchema,
  NotifyTestRequestSchema,
  PROTOCOL_HEADER,
  PROTOCOL_VERSIONS,
  SettingsPatchSchema,
  TimerUpdateBatchSchema,
  type ApiErrorResponse,
  type CentralTimer,
  type DeviceInfo,
  type ServerToDaemonMessage,
  type Settings,
  type StatusSnapshot,
  type UpdateReceipt,
  type WsNotificationMessage,
} from '@kancolle-notify/contract';
import { escapeHtml } from '../domain/formatter.ts';
import {
  formatBuildText,
  formatDockText,
  formatFleetText,
  formatHelpText,
  formatProvidersText,
  formatStatusText,
  parseTelegramCommand,
} from '../domain/telegram-commands.ts';
import {
  computeTimerNotifyAt,
  maskTimerForPublic,
  mergeSettingsPatch,
} from '../domain/timer.ts';
import { SERVER_HASH, SERVER_VERSION, type Env } from '../env.ts';
import { dispatchDueDeliveries } from '../notify/dispatcher.ts';
import { isValidDiscordWebhookUrl, sendDiscordTest } from '../notify/discord.ts';
import { isTelegramConfigured, sendTelegramTest } from '../notify/telegram.ts';
import { ServerRepository } from '../storage/repository.ts';
import {
  generateInviteCode,
  generateRandomToken,
  sha256Hex,
  timingSafeEqual,
} from '../utils/crypto.ts';

const MAX_API_BODY_BYTES = 256 * 1024;
const MAX_TELEGRAM_BODY_BYTES = 32 * 1024;
const MAX_MANUAL_TIMERS = 100;
const MAX_MANUAL_DURATION_MS = 365 * 24 * 60 * 60 * 1000;
const INVITE_TTL_MS = 15 * 60 * 1000;

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': `Authorization, Content-Type, ${PROTOCOL_HEADER}`,
  'Access-Control-Max-Age': '86400',
};

function withCorsHeaders(res: Response): Response {
  if (res.status === 101) {
    return res;
  }
  try {
    for (const [key, value] of Object.entries(CORS_HEADERS)) {
      res.headers.set(key, value);
    }
    return res;
  } catch {
    const headers = new Headers(res.headers);
    for (const [key, value] of Object.entries(CORS_HEADERS)) {
      headers.set(key, value);
    }
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  }
}

type AppVariables = {
  device: DeviceInfo;
};

function jsonError(
  c: Context,
  status: 400 | 401 | 403 | 404 | 409 | 413 | 426 | 500,
  code: string,
  message: string,
  retryable?: boolean,
): Response {
  const body: ApiErrorResponse = {
    error: {
      code,
      message,
      ...(retryable !== undefined ? { retryable } : {}),
    },
  };
  return c.json(body, status);
}

export class OwnerDurableObject extends DurableObject<Env> {
  private readonly repo: ServerRepository;
  private readonly app: Hono<{ Bindings: Env; Variables: AppVariables }>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.repo = new ServerRepository(ctx.storage.sql);
    this.app = this.buildApp();
  }

  override async fetch(request: Request): Promise<Response> {
    return this.app.fetch(request, this.env);
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    const { timersChanged } = await dispatchDueDeliveries(
      this.repo,
      this.env,
      now,
      (msg: WsNotificationMessage) => this.broadcastWs(msg),
    );
    this.repo.pruneOldRecords(now);
    await this.armNextAlarm();
    if (timersChanged) {
      this.broadcastWs({
        type: 'timers_updated',
        revision: this.repo.getRevision(),
        timers: this.getPublicTimers(),
      });
    }
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') {
      return;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(message);
    } catch {
      return;
    }
    const parsed = v.safeParse(DaemonToServerMessageSchema, raw);
    if (!parsed.success) {
      return;
    }
    if (parsed.output.type === 'sync_request') {
      const snapshot = this.buildSnapshot(Date.now());
      ws.send(
        JSON.stringify({
          type: 'snapshot',
          revision: snapshot.revision,
          now: snapshot.now,
          settings: snapshot.settings,
          timers: snapshot.timers,
          diagnostics: snapshot.diagnostics,
        } satisfies ServerToDaemonMessage),
      );
    }
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // ignore
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, 'WebSocket error');
    } catch {
      // ignore
    }
  }

  private getPublicTimers(): CentralTimer[] {
    const settings = this.repo.getSettings();
    return this.repo.listTimers().map((t) => maskTimerForPublic(t, settings));
  }

  private buildSnapshot(now: number): StatusSnapshot {
    const settings = this.repo.getSettings();
    return {
      revision: this.repo.getRevision(),
      now,
      settings,
      timers: this.repo.listTimers().map((t) => maskTimerForPublic(t, settings)),
      history: this.repo.listHistory(now),
      diagnostics: this.repo.getDiagnostics(now),
    };
  }

  private broadcastWs(msg: ServerToDaemonMessage): number {
    const payload = JSON.stringify(msg);
    const sockets = this.ctx.getWebSockets();
    let count = 0;
    for (const ws of sockets) {
      try {
        ws.send(payload);
        count++;
      } catch {
        // ignore broken socket
      }
    }
    return count;
  }

  private async reconcileAndArmAlarm(now: number): Promise<boolean> {
    const settings = this.repo.getSettings();
    const timers = this.repo.listTimers();
    this.repo.reconcileDeliveries(timers, settings, now, {
      discord: isValidDiscordWebhookUrl(this.env.DISCORD_WEBHOOK_URL),
      telegram: isTelegramConfigured(this.env),
      desktop: true,
    });
    return this.armNextAlarm();
  }

  private async armNextAlarm(): Promise<boolean> {
    const nextDueAt = this.repo.getNextPendingDueAt();
    if (nextDueAt === null) {
      await this.ctx.storage.deleteAlarm();
      return true;
    }
    await this.ctx.storage.setAlarm(nextDueAt);
    return true;
  }

  private async applySettingsChange(prev: Settings, next: Settings, now: number): Promise<void> {
    this.repo.saveSettings(next);
    const revision = this.repo.bumpRevision();
    const timersChanged = this.repo.recomputeTimersNotifyAt(next, now);

    if (!prev.providers.discord && next.providers.discord) {
      this.repo.requeueFailedDeliveriesForProvider('discord', now);
    }
    if (!prev.providers.telegram && next.providers.telegram) {
      this.repo.requeueFailedDeliveriesForProvider('telegram', now);
    }

    await this.reconcileAndArmAlarm(now);
    this.broadcastWs({ type: 'settings_updated', settings: next });
    if (timersChanged || prev.hideBuildName !== next.hideBuildName) {
      this.broadcastWs({
        type: 'timers_updated',
        revision,
        timers: this.getPublicTimers(),
      });
    }
  }

  private async authenticateRequest(request: Request): Promise<DeviceInfo | null> {
    const auth = request.headers.get('Authorization');
    if (!auth || !auth.startsWith('Bearer ')) {
      return null;
    }
    const token = auth.slice('Bearer '.length).trim();
    if (token.length < 16 || token.length > 256) {
      return null;
    }
    const tokenHash = await sha256Hex(token);
    const existing = this.repo.findDeviceByTokenHash(tokenHash);
    if (existing) {
      this.repo.touchDeviceLastSeen(existing.deviceId, Date.now());
      return existing;
    }
    if (
      this.repo.countDevices() === 0 &&
      this.env.BOOTSTRAP_TOKEN_HASH &&
      timingSafeEqual(tokenHash, this.env.BOOTSTRAP_TOKEN_HASH)
    ) {
      const deviceId = 'owner-bootstrap';
      const now = Date.now();
      this.repo.insertDevice(deviceId, 'Primary Owner', tokenHash, now);
      return {
        deviceId,
        deviceName: 'Primary Owner',
        createdAt: now,
        lastSeenAt: now,
      };
    }
    return null;
  }

  private async readJsonBody(
    c: Context,
    maxBytes: number,
  ): Promise<{ ok: true; data: unknown } | { ok: false; response: Response }> {
    const contentLength = c.req.header('Content-Length');
    if (contentLength && Number(contentLength) > maxBytes) {
      return {
        ok: false,
        response: jsonError(c, 413, API_ERROR_CODES.PAYLOAD_TOO_LARGE, 'Payload too large'),
      };
    }
    const text = await c.req.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      return {
        ok: false,
        response: jsonError(c, 413, API_ERROR_CODES.PAYLOAD_TOO_LARGE, 'Payload too large'),
      };
    }
    try {
      return { ok: true, data: JSON.parse(text) };
    } catch {
      return {
        ok: false,
        response: jsonError(c, 400, API_ERROR_CODES.INVALID_REQUEST, 'Invalid JSON body'),
      };
    }
  }

  private buildApp(): Hono<{ Bindings: Env; Variables: AppVariables }> {
    const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();

    app.use('*', async (c, next) => {
      if (c.req.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      await next();
      if (c.res.status !== 101) {
        c.res = withCorsHeaders(c.res);
      }
    });

    app.onError((err, c) => {
      console.error('Unhandled error in OwnerDurableObject:', err);
      return withCorsHeaders(
        jsonError(c, 500, API_ERROR_CODES.INTERNAL_ERROR, 'Internal server error'),
      );
    });

    app.use('/api/v1/*', async (c, next) => {
      if (c.req.path === '/api/v1/health') {
        await next();
        return;
      }
      const proto = c.req.header(PROTOCOL_HEADER);
      if (proto !== String(PROTOCOL_VERSIONS.cloud_http)) {
        return jsonError(
          c,
          426,
          API_ERROR_CODES.PROTOCOL_MISMATCH,
          `Unsupported or missing ${PROTOCOL_HEADER}: ${proto ?? 'none'}`,
        );
      }
      await next();
    });

    app.get('/api/v1/health', (c) => {
      return c.json({
        serverVersion: SERVER_VERSION,
        serverHash: SERVER_HASH,
        protocols: {
          cloud_http: [PROTOCOL_VERSIONS.cloud_http],
          cloud_ws: [PROTOCOL_VERSIONS.cloud_ws],
        },
      });
    });

    app.post('/api/v1/devices/join', async (c) => {
      const bodyRes = await this.readJsonBody(c, MAX_API_BODY_BYTES);
      if (!bodyRes.ok) return bodyRes.response;
      const parsed = v.safeParse(DeviceJoinRequestSchema, bodyRes.data);
      if (!parsed.success) {
        return jsonError(c, 400, API_ERROR_CODES.INVALID_REQUEST, 'Invalid join request');
      }
      const now = Date.now();
      const codeHash = await sha256Hex(parsed.output.code.trim());
      const consumed = this.repo.consumeInvite(codeHash, now);
      if (consumed !== 'ok') {
        return jsonError(
          c,
          409,
          API_ERROR_CODES.CONFLICT,
          `Invite code is ${consumed}`,
        );
      }
      const deviceId = crypto.randomUUID();
      const deviceToken = generateRandomToken(32);
      const tokenHash = await sha256Hex(deviceToken);
      this.repo.insertDevice(deviceId, parsed.output.deviceName, tokenHash, now);
      return c.json({ deviceId, deviceToken });
    });

    app.post('/webhook/telegram', async (c) => {
      const secret = this.env.TELEGRAM_WEBHOOK_SECRET;
      const headerSecret = c.req.header('X-Telegram-Bot-Api-Secret-Token');
      if (
        !isTelegramConfigured(this.env) ||
        !secret ||
        !headerSecret ||
        !timingSafeEqual(headerSecret, secret)
      ) {
        return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, 'forbidden');
      }
      const bodyRes = await this.readJsonBody(c, MAX_TELEGRAM_BODY_BYTES);
      if (!bodyRes.ok) return bodyRes.response;

      const update = bodyRes.data as {
        update_id?: unknown;
        message?: { chat?: { id?: unknown }; text?: unknown };
      };
      if (!update.message || typeof update.message.text !== 'string' || !update.message.text.trim()) {
        return c.json({ ok: true });
      }
      if (String(update.message.chat?.id ?? '') !== String(this.env.TELEGRAM_CHAT_ID)) {
        return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, 'forbidden');
      }
      if (typeof update.update_id !== 'number' || !Number.isSafeInteger(update.update_id)) {
        return jsonError(c, 400, API_ERROR_CODES.INVALID_REQUEST, 'invalid_update');
      }

      const replyText = await this.handleTelegramCommand(
        update.update_id,
        update.message.text,
        Date.now(),
      );
      return c.json({
        method: 'sendMessage',
        chat_id: this.env.TELEGRAM_CHAT_ID,
        text: escapeHtml(replyText.slice(0, 3000)),
        parse_mode: 'HTML',
      });
    });

    app.use('/api/v1/*', async (c, next) => {
      if (c.req.path === '/api/v1/health' || c.req.path === '/api/v1/devices/join') {
        await next();
        return;
      }
      const device = await this.authenticateRequest(c.req.raw);
      if (!device) {
        return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, 'Unauthorized');
      }
      c.set('device', device);
      await next();
    });

    app.get('/api/v1/ws', async (c) => {
      if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
        return jsonError(c, 400, API_ERROR_CODES.INVALID_REQUEST, 'Expected WebSocket upgrade');
      }
      const device = c.get('device');
      for (const existing of this.ctx.getWebSockets(device.deviceId)) {
        try {
          existing.close(1000, 'Replaced by newer connection');
        } catch {
          // ignore
        }
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
      this.ctx.acceptWebSocket(server, [device.deviceId]);

      const snapshot = this.buildSnapshot(Date.now());
      server.send(
        JSON.stringify({
          type: 'snapshot',
          revision: snapshot.revision,
          now: snapshot.now,
          settings: snapshot.settings,
          timers: snapshot.timers,
          diagnostics: snapshot.diagnostics,
        } satisfies ServerToDaemonMessage),
      );
      return new Response(null, { status: 101, webSocket: client });
    });

    app.get('/api/v1/status', (c) => {
      return c.json(this.buildSnapshot(Date.now()));
    });

    app.post('/api/v1/timers', async (c) => {
      const bodyRes = await this.readJsonBody(c, MAX_API_BODY_BYTES);
      if (!bodyRes.ok) return bodyRes.response;
      const parsed = v.safeParse(TimerUpdateBatchSchema, bodyRes.data);
      if (!parsed.success) {
        return jsonError(c, 400, API_ERROR_CODES.INVALID_BATCH, 'Invalid timer update batch');
      }

      const device = c.get('device');
      const now = Date.now();
      const settings = this.repo.getSettings();
      const results: UpdateReceipt[] = [];
      let changed = false;

      for (const item of parsed.output.updates) {
        if (this.repo.hasSequence(device.deviceId, item.sequence)) {
          results.push({
            sequence: item.sequence,
            status: 'duplicate',
            receivedAt: now,
            alarmArmed: true,
          });
          continue;
        }
        const timersToApply: CentralTimer[] = [];
        for (const t of item.timers) {
          const existing = this.repo.getTimer(t.id);
          const incomingObservedAt = item.observedAt ?? t.observedAt ?? null;
          if (
            existing &&
            typeof existing.observedAt === 'number' &&
            typeof incomingObservedAt === 'number' &&
            incomingObservedAt < existing.observedAt
          ) {
            continue;
          }
          timersToApply.push({
            ...t,
            observedAt: incomingObservedAt ?? existing?.observedAt ?? null,
            updatedAt: now,
            notifyAt: computeTimerNotifyAt(t, settings, now),
          });
        }
        if (timersToApply.length > 0) {
          const revision = this.repo.bumpRevision();
          for (const timer of timersToApply) {
            this.repo.upsertTimer({ ...timer, revision });
          }
          changed = true;
        }
        this.repo.recordSequence(device.deviceId, item.sequence, now);
        results.push({
          sequence: item.sequence,
          status: 'accepted',
          receivedAt: now,
          alarmArmed: false,
        });
      }

      const alarmArmed = await this.reconcileAndArmAlarm(now);
      for (const r of results) {
        r.alarmArmed = alarmArmed;
      }

      const publicTimers = this.getPublicTimers();
      if (changed) {
        this.broadcastWs({
          type: 'timers_updated',
          revision: this.repo.getRevision(),
          timers: publicTimers,
        });
      }
      return c.json({ results, timers: publicTimers });
    });

    app.get('/api/v1/settings', (c) => {
      return c.json(this.repo.getSettings());
    });

    app.patch('/api/v1/settings', async (c) => {
      const bodyRes = await this.readJsonBody(c, MAX_API_BODY_BYTES);
      if (!bodyRes.ok) return bodyRes.response;
      const parsed = v.safeParse(SettingsPatchSchema, bodyRes.data);
      if (!parsed.success) {
        return jsonError(c, 400, API_ERROR_CODES.INVALID_REQUEST, 'Invalid settings patch');
      }

      const now = Date.now();
      const prev = this.repo.getSettings();
      const next = mergeSettingsPatch(prev, parsed.output);
      await this.applySettingsChange(prev, next, now);
      return c.json(next);
    });

    app.get('/api/v1/manual', (c) => {
      const timers = this.getPublicTimers().filter((t) => t.kind === 'manual');
      return c.json({ timers });
    });

    app.post('/api/v1/manual', async (c) => {
      const bodyRes = await this.readJsonBody(c, MAX_API_BODY_BYTES);
      if (!bodyRes.ok) return bodyRes.response;
      const parsed = v.safeParse(ManualTimerCreateRequestSchema, bodyRes.data);
      if (!parsed.success) {
        return jsonError(c, 400, API_ERROR_CODES.INVALID_REQUEST, 'Invalid manual timer request');
      }

      const timerId = `manual:${parsed.output.requestId}`;
      const existing = this.repo.getTimer(timerId);
      if (existing) {
        return c.json(existing);
      }
      const now = Date.now();
      if (parsed.output.endAt <= now || parsed.output.endAt > now + MAX_MANUAL_DURATION_MS) {
        return jsonError(
          c,
          400,
          API_ERROR_CODES.INVALID_REQUEST,
          'Manual timer endAt must be in the future and within 365 days',
        );
      }
      if (this.repo.countActiveManualTimers() >= MAX_MANUAL_TIMERS) {
        return jsonError(c, 409, API_ERROR_CODES.CONFLICT, 'Manual timer limit reached');
      }
      const settings = this.repo.getSettings();
      const revision = this.repo.bumpRevision();
      const timer: CentralTimer = {
        id: timerId,
        kind: 'manual',
        slot: null,
        name: parsed.output.name,
        state: 'active',
        startAt: now,
        endAt: parsed.output.endAt,
        events: [
          {
            id: 'complete',
            phase: 'complete',
            endAt: parsed.output.endAt,
            ...(parsed.output.text !== undefined ? { text: parsed.output.text } : {}),
          },
        ],
        revision,
        observedAt: now,
        updatedAt: now,
      };
      timer.notifyAt = computeTimerNotifyAt(timer, settings, now);
      this.repo.upsertTimer(timer);
      await this.reconcileAndArmAlarm(now);
      this.broadcastWs({
        type: 'timers_updated',
        revision,
        timers: this.getPublicTimers(),
      });
      return c.json(timer);
    });

    app.delete('/api/v1/manual/:id', async (c) => {
      const rawId = c.req.param('id');
      const timerId = rawId.startsWith('manual:') ? rawId : `manual:${rawId}`;
      const existing = this.repo.getTimer(timerId);
      if (!existing) {
        return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, 'Manual timer not found');
      }
      const now = Date.now();
      const revision = this.repo.bumpRevision();
      const cancelled: CentralTimer = {
        ...existing,
        state: 'cancelled',
        notifyAt: null,
        revision,
        updatedAt: now,
      };
      this.repo.upsertTimer(cancelled);
      await this.reconcileAndArmAlarm(now);
      this.broadcastWs({
        type: 'timers_updated',
        revision,
        timers: this.getPublicTimers(),
      });
      return c.json(cancelled);
    });

    app.post('/api/v1/notify/test', async (c) => {
      const bodyRes = await this.readJsonBody(c, MAX_API_BODY_BYTES);
      if (!bodyRes.ok) return bodyRes.response;
      const parsed = v.safeParse(NotifyTestRequestSchema, bodyRes.data);
      if (!parsed.success) {
        return jsonError(c, 400, API_ERROR_CODES.INVALID_REQUEST, 'Invalid notify test request');
      }

      const target = parsed.output.provider ?? 'all';
      const settings = this.repo.getSettings();
      const results: Record<string, boolean> = {};

      if ((target === 'all' || target === 'discord') && (target === 'discord' || settings.providers.discord)) {
        if (isValidDiscordWebhookUrl(this.env.DISCORD_WEBHOOK_URL)) {
          const res = await sendDiscordTest(this.env.DISCORD_WEBHOOK_URL);
          results['discord'] = res.ok;
        } else {
          results['discord'] = false;
        }
      }

      if ((target === 'all' || target === 'telegram') && (target === 'telegram' || settings.providers.telegram)) {
        if (isTelegramConfigured(this.env)) {
          const res = await sendTelegramTest(this.env.TELEGRAM_BOT_TOKEN, this.env.TELEGRAM_CHAT_ID);
          results['telegram'] = res.ok;
        } else {
          results['telegram'] = false;
        }
      }

      if (target === 'all' || target === 'desktop') {
        const sent = this.broadcastWs({
          type: 'notification',
          kind: 'manual',
          title: '[テスト通知] 艦これ通知',
          body: 'デスクトップ通知のテスト送信です。',
          soundKind: 'manual',
          occurredAt: Date.now(),
        });
        results['desktop'] = sent > 0;
      }

      const ok = Object.values(results).some(Boolean);
      return c.json({ ok, results });
    });

    app.get('/api/v1/diagnostics', (c) => {
      return c.json(this.repo.getDiagnostics(Date.now()));
    });

    app.get('/api/v1/diagnostics/logs', (c) => {
      return c.json({ logs: this.repo.listDiagLogs(200) });
    });

    app.post('/api/v1/diagnostics', async (c) => {
      const bodyRes = await this.readJsonBody(c, MAX_API_BODY_BYTES);
      if (!bodyRes.ok) return bodyRes.response;
      const parsed = v.safeParse(DiagnosticsUpdateRequestSchema, bodyRes.data);
      if (!parsed.success) {
        return jsonError(c, 400, API_ERROR_CODES.INVALID_REQUEST, 'Invalid diagnostics request');
      }
      const now = Date.now();
      const state = parsed.output.enabled
        ? {
            enabled: true,
            expiresAt: now + (parsed.output.durationSec ?? 1800) * 1000,
          }
        : { enabled: false, expiresAt: null };
      this.repo.saveDiagnostics(state);
      this.broadcastWs({ type: 'diagnostics_updated', diagnostics: state });
      return c.json(state);
    });

    app.post('/api/v1/invites', async (c) => {
      const now = Date.now();
      const code = generateInviteCode(8);
      const codeHash = await sha256Hex(code);
      const expiresAt = now + INVITE_TTL_MS;
      this.repo.createInvite(codeHash, expiresAt, now);
      return c.json({ code, expiresAt });
    });

    app.get('/api/v1/devices', (c) => {
      return c.json({ devices: this.repo.listDevices() });
    });

    app.delete('/api/v1/devices/:deviceId', (c) => {
      const deviceId = c.req.param('deviceId');
      const deleted = this.repo.deleteDevice(deviceId);
      if (!deleted) {
        return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, 'Device not found');
      }
      for (const ws of this.ctx.getWebSockets(deviceId)) {
        try {
          ws.close(4001, 'Device revoked');
        } catch {
          // ignore
        }
      }
      return c.json({ ok: true, deviceId });
    });

    return app;
  }

  private async handleTelegramCommand(
    updateId: number,
    text: string,
    now: number,
  ): Promise<string> {
    const parsed = parseTelegramCommand(text);
    if (!parsed) {
      return 'コマンドが見つかりません。コマンド一覧を見るには /help を送信してください。';
    }

    const settings = this.repo.getSettings();
    const timers = this.repo.listTimers();

    switch (parsed.command) {
      case 'help':
        return formatHelpText();
      case 'status':
        return formatStatusText(timers, settings, now);
      case 'fleet':
        return formatFleetText(timers, settings, now);
      case 'dock':
        return formatDockText(timers, settings, now);
      case 'build':
        return formatBuildText(timers, settings, now);
      case 'offset': {
        if (parsed.args.length === 0) {
          return `現在のオフセット: ${settings.offsetSec}秒\n変更する場合: /offset <秒数>（-3600〜+3600）`;
        }
        const arg = parsed.args[0] ?? '';
        if (parsed.args.length !== 1 || !/^[+-]?\d+$/.test(arg)) {
          return '使い方: /offset <秒数>（-3600〜+3600）';
        }
        const value = Number(arg);
        if (!Number.isSafeInteger(value) || Math.abs(value) > 3600) {
          return '使い方: /offset <秒数>（-3600〜+3600）';
        }
        if (!this.repo.hasTelegramUpdate(updateId)) {
          const next: Settings = { ...settings, offsetSec: value };
          this.repo.recordTelegramUpdate(updateId, now);
          await this.applySettingsChange(settings, next, now);
        }
        return `${value}秒に設定しました`;
      }
      case 'provider':
      case 'providers': {
        const p = parsed.args[0]?.toLowerCase();
        const mode = parsed.args[1]?.toLowerCase();
        if (
          parsed.args.length === 2 &&
          (p === 'discord' || p === 'telegram') &&
          (mode === 'on' || mode === 'off' || mode === 'enable' || mode === 'disable')
        ) {
          const enabled = mode === 'on' || mode === 'enable';
          if (!this.repo.hasTelegramUpdate(updateId)) {
            const next: Settings = {
              ...settings,
              providers: { ...settings.providers, [p]: enabled },
            };
            this.repo.recordTelegramUpdate(updateId, now);
            await this.applySettingsChange(settings, next, now);
          }
          return `${p} を${enabled ? '有効' : '無効'}に設定しました`;
        }
        return formatProvidersText(settings, this.repo.listHistory(now));
      }
      case 'test': {
        if (!isTelegramConfigured(this.env)) {
          return '❌ Telegram Bot Token または Chat ID が未設定です';
        }
        const res = await sendTelegramTest(this.env.TELEGRAM_BOT_TOKEN, this.env.TELEGRAM_CHAT_ID);
        if (res.ok) {
          return `✅ Telegram APIへの能動送信に成功しました！(MessageID: ${res.messageId ?? 'ok'})`;
        }
        return `❌ Telegram API送信エラー: ${res.error ?? '不明'}`;
      }
      default:
        return 'コマンドが見つかりません。コマンド一覧を見るには /help を送信してください。';
    }
  }
}
