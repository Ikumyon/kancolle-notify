import {
  CentralTimerSchema,
  DiagnosticsStateSchema,
  SettingsSchema,
  DEFAULT_SETTINGS,
  type CentralTimer,
  type DeviceInfo,
  type DiagLogEntry,
  type DiagnosticsState,
  type Settings,
} from '@kancolle-notify/contract';
import * as v from 'valibot';
import { computeDueAt, isCategoryEnabled } from '../domain/timer.ts';

const DAY_MS = 86_400_000;
const MANUAL_CLOSED = "kind = 'manual' AND state IN ('cancelled', 'complete')";

function decodeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export type DeliveryProvider = 'discord' | 'telegram' | 'desktop';
export type DeliveryStatus = 'pending' | 'sent' | 'failed' | 'cancelled' | 'paused';

type DeliveryRecord = {
  id: string;
  timer_id: string;
  event_id: string;
  provider: DeliveryProvider;
  event_end_at: number;
  due_at: number;
  status: DeliveryStatus;
  attempts: number;
  next_try_at: number;
  uncertain: number;
};

export interface DeliveryRow {
  id: string;
  timerId: string;
  eventId: string;
  provider: DeliveryProvider;
  eventEndAt: number;
  dueAt: number;
  status: DeliveryStatus;
  attempts: number;
  nextTryAt: number;
  uncertain: boolean;
}

export class ServerRepository {
  private readonly sql: SqlStorage;
  private readonly metadata = new Map<string, string | null>();
  private readonly devices = new Map<string, DeviceInfo>();
  private readonly timers = new Map<string, CentralTimer>();
  private listed = false;
  private readonly reservations = new Map<string, Map<string, DeliveryRow>>();
  private nextDue: number | null | undefined;

  constructor(sql: SqlStorage) {
    this.sql = sql;
    this.initSchema();
  }

  private initSchema(): void {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS timers (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        slot INTEGER,
        state TEXT NOT NULL,
        revision INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        data_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS deliveries (
        id TEXT PRIMARY KEY,
        timer_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        phase TEXT NOT NULL,
        kind TEXT NOT NULL,
        slot INTEGER,
        name TEXT NOT NULL,
        text TEXT,
        provider TEXT NOT NULL,
        revision INTEGER NOT NULL,
        event_end_at INTEGER NOT NULL,
        due_at INTEGER NOT NULL,
        status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_try_at INTEGER NOT NULL,
        sent_at INTEGER,
        last_error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_deliveries_status_due ON deliveries(status, next_try_at, due_at);
      CREATE INDEX IF NOT EXISTS idx_deliveries_timer ON deliveries(timer_id) WHERE status != 'cancelled';
      CREATE INDEX IF NOT EXISTS idx_current_timers ON timers(updated_at) WHERE NOT (${MANUAL_CLOSED});
      CREATE INDEX IF NOT EXISTS idx_closed_manual ON timers(updated_at) WHERE ${MANUAL_CLOSED};
      CREATE TABLE IF NOT EXISTS devices (
        device_id TEXT PRIMARY KEY,
        device_name TEXT NOT NULL,
        token_hash TEXT UNIQUE NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS invites (
        code_hash TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        used_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_invites_expiry ON invites(expires_at);
      CREATE TABLE IF NOT EXISTS telegram_updates (
        update_id INTEGER PRIMARY KEY,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_updates_age ON telegram_updates(created_at);
      CREATE TABLE IF NOT EXISTS diag_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        level TEXT NOT NULL,
        category TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
  }

  private getMeta(key: string): string | null {
    if (this.metadata.has(key)) return this.metadata.get(key) ?? null;
    const rows = this.sql
      .exec<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)
      .toArray();
    const value = rows[0]?.value ?? null;
    this.metadata.set(key, value);
    return value;
  }

  private setMeta(key: string, value: string): void {
    if (this.metadata.get(key) === value) return;
    this.sql.exec(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      value,
    );
    this.metadata.set(key, value);
  }

  revisions() {
    return {
      settingsRevision: Number(this.getMeta('settingsRevision') ?? 0),
      manualRevision: Number(this.getMeta('manualRevision') ?? 0),
    };
  }

  // 差分の送信順には各系列の合計を使い、変更した系列だけ永続化する。
  getRevision(): number {
    const { settingsRevision, manualRevision } = this.revisions();
    return Number(this.getMeta('revision') ?? 0) + settingsRevision + manualRevision;
  }

  bumpRevision(key: 'revision' | 'settingsRevision' | 'manualRevision'): number {
    const next = Number(this.getMeta(key) ?? 0) + 1;
    this.setMeta(key, String(next));
    return next;
  }

  getSettings(): Settings {
    const raw = this.getMeta('settings');
    if (raw === null) return DEFAULT_SETTINGS;
    const result = v.safeParse(SettingsSchema, decodeJson(raw));
    if (!result.success) {
      // 破損時に既定値で通知を再有効化したり、部分更新で設定を上書きしたりしない。
      this.reportInvalid('settings');
      throw new Error('保存済みの通知設定が不正です。');
    }
    return result.output;
  }

  private readonly lastInvalidLog = new Map<string, number>();

  private reportInvalid(source: 'settings' | 'diagnostics' | 'timers'): void {
    const now = Date.now();
    const previous = this.lastInvalidLog.get(source);
    if (previous !== undefined && now - previous < 60_000) return;
    this.appendDiagLog('error', 'storage:' + source, '保存データの形式が不正です。', now);
    this.lastInvalidLog.set(source, now);
  }

  saveSettings(settings: Settings): void {
    this.setMeta('settings', JSON.stringify(settings));
  }

  getDiagnostics(now: number): DiagnosticsState {
    const raw = this.getMeta('diagnostics');
    const disabled = { enabled: false, expiresAt: null };
    if (raw === null) return disabled;
    const result = v.safeParse(DiagnosticsStateSchema, decodeJson(raw));
    if (!result.success) {
      this.reportInvalid('diagnostics');
      return disabled;
    }
    const parsed = result.output;
    if (parsed.enabled && parsed.expiresAt !== null && parsed.expiresAt <= now) {
      return disabled;
    }
    return parsed;
  }

  saveDiagnostics(state: DiagnosticsState): void {
    this.setMeta('diagnostics', JSON.stringify(state));
  }

  private readTimer(id: string, raw: string): CentralTimer | null {
    const result = v.safeParse(CentralTimerSchema, decodeJson(raw));
    if (result.success && result.output.id === id) return result.output;
    this.reportInvalid('timers');
    return null;
  }

  listTimers(): CentralTimer[] {
    if (!this.listed) {
      const rows = this.sql.exec<{ id: string; data_json: string }>(
        `SELECT id, data_json FROM timers WHERE NOT (${MANUAL_CLOSED}) ORDER BY updated_at`,
      );
      for (const row of rows.toArray()) {
        const timer = this.readTimer(row.id, row.data_json);
        if (timer) this.timers.set(timer.id, timer);
      }
      this.listed = true;
    }
    return [...this.timers.values()].sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0));
  }

  getTimer(id: string): CentralTimer | null {
    const cached = this.timers.get(id);
    if (cached) return cached;
    if (this.listed && !id.startsWith('manual:')) return null;
    const row = this.sql.exec<{ data_json: string }>(
      'SELECT data_json FROM timers WHERE id = ?', id,
    ).toArray()[0];
    const timer = row && this.readTimer(id, row.data_json);
    if (!timer) return null;
    if (!this.isClosedManual(timer)) this.timers.set(id, timer);
    return timer;
  }

  private isClosedManual(timer: CentralTimer): boolean {
    return timer.kind === 'manual' && (timer.state === 'complete' || timer.state === 'cancelled');
  }

  upsertTimer(timer: CentralTimer): boolean {
    const closed = this.isClosedManual(timer);
    const updatedAt = timer.updatedAt ?? Date.now();
    // 取消済み予約の同じリクエストが有効な間は、本文を除いた識別情報だけを残す。
    const data = closed
      ? { ...timer, name: '', startAt: null, events: [{ id: 'complete', phase: 'complete', endAt: null }] }
      : timer;
    this.sql.exec(
      `INSERT INTO timers (id, kind, slot, state, revision, updated_at, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         kind = excluded.kind,
         slot = excluded.slot,
         state = excluded.state,
         revision = excluded.revision,
         updated_at = excluded.updated_at,
         data_json = excluded.data_json`,
      timer.id,
      timer.kind,
      timer.slot,
      timer.state,
      timer.revision ?? 0,
      updatedAt,
      JSON.stringify(data),
    );
    if (closed) {
      this.timers.delete(timer.id);
      this.sql.exec("DELETE FROM deliveries WHERE timer_id = ? AND status != 'cancelled'", timer.id);
      this.reservations.delete(timer.id);
      this.nextDue = undefined;
    } else {
      this.timers.set(timer.id, timer);
    }
    if (timer.kind === 'manual') {
      this.sql.exec(
        `DELETE FROM timers WHERE ${MANUAL_CLOSED} AND updated_at < ?
          AND COALESCE(json_extract(data_json, '$.endAt'), 0) <= ?`,
        updatedAt - DAY_MS, updatedAt,
      );
    }
    return true;
  }

  countActiveManualTimers(): number {
    return this.listTimers().filter((t) => t.kind === 'manual' && t.state === 'active').length;
  }

  private reservationsFor(timerId: string): Map<string, DeliveryRow> {
    const cached = this.reservations.get(timerId);
    if (cached) return cached;
    const rows = this.sql.exec<DeliveryRecord>(
      `SELECT id, timer_id, event_id, provider, event_end_at, due_at, status, attempts, next_try_at,
              last_error IS 'uncertain' AS uncertain
       FROM deliveries WHERE timer_id = ? AND status != 'cancelled'`, timerId,
    ).toArray();
    const entries = new Map<string, DeliveryRow>();
    for (const row of rows) {
      entries.set(row.id, {
        id: row.id, timerId: row.timer_id, eventId: row.event_id, provider: row.provider,
        eventEndAt: row.event_end_at, dueAt: row.due_at, status: row.status,
        attempts: row.attempts, nextTryAt: row.next_try_at, uncertain: Boolean(row.uncertain),
      });
    }
    this.reservations.set(timerId, entries);
    return entries;
  }

  listDueDeliveries(now: number): DeliveryRow[] {
    const timers = this.sql.exec<{ timer_id: string }>(
      "SELECT DISTINCT timer_id FROM deliveries WHERE status = 'pending' AND next_try_at <= ?", now,
    ).toArray();
    const due: DeliveryRow[] = [];
    for (const { timer_id } of timers) {
      for (const row of this.reservationsFor(timer_id).values()) {
        if (row.status === 'pending' && row.nextTryAt <= now) due.push(row);
      }
    }
    return due.sort((a, b) => a.dueAt - b.dueAt || a.nextTryAt - b.nextTryAt);
  }

  getNextPendingDueAt(): number | null {
    if (this.nextDue === undefined) {
      this.nextDue = this.sql.exec<{ next_at: number | null }>(
        "SELECT MIN(next_try_at) AS next_at FROM deliveries WHERE status = 'pending'",
      ).toArray()[0]?.next_at ?? null;
    }
    return this.nextDue;
  }

  reconcileDeliveries(
    timers: readonly CentralTimer[],
    settings: Settings,
    now: number,
    configured: { discord: boolean; telegram: boolean; desktop: boolean },
    reenabled: readonly DeliveryProvider[] = [],
  ): void {
    const providers: DeliveryProvider[] = [];
    if (configured.discord && settings.providers.discord) providers.push('discord');
    if (configured.telegram && settings.providers.telegram) providers.push('telegram');
    if (configured.desktop) providers.push('desktop');

    for (const timer of timers) {
      if (this.isClosedManual(timer)) continue;
      const entries = this.reservationsFor(timer.id);
      const enabled = isCategoryEnabled(timer.kind, settings);
      const events = timer.state === 'active' ? timer.events : [];
      const existing = new Map<string, DeliveryRow>();
      // 同じイベントの改名や設定変更では、通知済み・再試行の状態を引き継ぐ。
      for (const row of entries.values()) {
        const key = `${row.eventId}:${row.provider}`;
        const event = events.find((e) => e.id === row.eventId && e.endAt === row.eventEndAt);
        const prior = existing.get(key);
        if (!event || (prior && prior.status === 'sent')) {
          this.deleteDelivery(row);
          continue;
        }
        if (prior) this.deleteDelivery(prior);
        existing.set(key, row);
        if (row.status === 'sent') continue;
        if (!enabled || !providers.includes(row.provider)) {
          if (row.status === 'pending') this.updateDelivery(row, 'paused');
          continue;
        }
        const dueAt = computeDueAt(timer.kind, row.eventEndAt, settings);
        if (row.status === 'failed') {
          if (reenabled.includes(row.provider) && dueAt > now - 300_000) {
            this.updateDelivery(row, 'pending', 0, Math.max(now, dueAt), dueAt, false);
          }
        } else if (row.status === 'paused' && dueAt <= now && !row.attempts) {
          this.deleteDelivery(row);
        } else {
          const next = row.attempts ? Math.max(row.nextTryAt, dueAt) : dueAt;
          this.updateDelivery(row, 'pending', row.attempts, next, dueAt);
        }
      }
      if (!enabled) continue;
      for (const event of events) {
        if (event.endAt === null) continue;
        const dueAt = computeDueAt(timer.kind, event.endAt, settings);
        if (dueAt <= now) continue;
        for (const provider of providers) {
          const key = `${event.id}:${provider}`;
          if (existing.has(key)) continue;
          const id = `${timer.id}:${event.id}:${event.endAt}:${provider}`;
          this.sql.exec(
            `INSERT INTO deliveries (id, timer_id, event_id, phase, kind, name, provider, revision,
              event_end_at, due_at, status, attempts, next_try_at)
             VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?, 'pending', 0, ?)`,
            id, timer.id, event.id, event.phase, timer.kind, provider,
            timer.revision ?? 0, event.endAt, dueAt, dueAt,
          );
          const row: DeliveryRow = {
            id, timerId: timer.id, eventId: event.id, provider, eventEndAt: event.endAt,
            dueAt, status: 'pending', attempts: 0, nextTryAt: dueAt, uncertain: false,
          };
          existing.set(key, row);
          entries.set(id, row);
          this.nextDue = undefined;
        }
      }
    }
  }

  private deleteDelivery(row: DeliveryRow): void {
    this.sql.exec('DELETE FROM deliveries WHERE id = ?', row.id);
    this.reservations.get(row.timerId)?.delete(row.id);
    if (row.status === 'pending') this.nextDue = undefined;
  }

  isCurrent(row: DeliveryRow): boolean {
    return this.reservations.get(row.timerId)?.get(row.id) === row;
  }

  updateDelivery(
    row: DeliveryRow, status: DeliveryStatus,
    attempts = row.attempts, nextTryAt = row.nextTryAt, dueAt = row.dueAt,
    uncertain = status !== 'sent' && row.uncertain,
  ): void {
    if (!this.isCurrent(row)) return;
    if (row.status === status && row.attempts === attempts &&
        row.nextTryAt === nextTryAt && row.dueAt === dueAt && row.uncertain === uncertain) return;
    this.sql.exec(
      'UPDATE deliveries SET status = ?, attempts = ?, next_try_at = ?, due_at = ?, last_error = ? WHERE id = ?',
      status, attempts, nextTryAt, dueAt, uncertain ? 'uncertain' : null, row.id,
    );
    Object.assign(row, { status, attempts, nextTryAt, dueAt, uncertain });
    this.nextDue = undefined;
  }

  hasPendingDeliveriesForTimer(timerId: string): boolean {
    for (const row of this.reservationsFor(timerId).values()) {
      if (row.status === 'pending') return true;
    }
    return false;
  }

  findDeviceByTokenHash(tokenHash: string): DeviceInfo | null {
    const cached = this.devices.get(tokenHash);
    if (cached) return cached;
    const rows = this.sql
      .exec<{
        device_id: string;
        device_name: string;
        created_at: number;
      }>(
        'SELECT device_id, device_name, created_at FROM devices WHERE token_hash = ?',
        tokenHash,
      )
      .toArray();
    const r = rows[0];
    if (!r) return null;
    const device = {
      deviceId: r.device_id,
      deviceName: r.device_name,
      createdAt: r.created_at,
    };
    this.devices.set(tokenHash, device);
    return device;
  }

  countDevices(): number {
    const rows = this.sql.exec<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM devices').toArray();
    return rows[0]?.cnt ?? 0;
  }

  listDevices(): DeviceInfo[] {
    const rows = this.sql
      .exec<{
        device_id: string;
        device_name: string;
        created_at: number;
      }>('SELECT device_id, device_name, created_at FROM devices ORDER BY created_at ASC')
      .toArray();
    return rows.map((r) => ({
      deviceId: r.device_id,
      deviceName: r.device_name,
      createdAt: r.created_at,
    }));
  }

  insertDevice(deviceId: string, deviceName: string, tokenHash: string, now: number): void {
    this.sql.exec(
      'INSERT INTO devices (device_id, device_name, token_hash, created_at) VALUES (?, ?, ?, ?)',
      deviceId,
      deviceName,
      tokenHash,
      now,
    );
  }

  deleteDevice(deviceId: string): boolean {
    const result = this.sql.exec('DELETE FROM devices WHERE device_id = ?', deviceId);
    for (const [token, device] of this.devices) {
      if (device.deviceId === deviceId) this.devices.delete(token);
    }
    return result.rowsWritten > 0;
  }

  createInvite(codeHash: string, expiresAt: number, now: number): void {
    this.sql.exec('DELETE FROM invites WHERE expires_at < ?', now - DAY_MS);
    this.sql.exec(
      'INSERT INTO invites (code_hash, expires_at, created_at, used_at) VALUES (?, ?, ?, NULL)',
      codeHash,
      expiresAt,
      now,
    );
  }

  consumeInvite(codeHash: string, now: number): 'ok' | 'not_found' | 'used' | 'expired' {
    const rows = this.sql
      .exec<{ expires_at: number; used_at: number | null }>(
        'SELECT expires_at, used_at FROM invites WHERE code_hash = ?',
        codeHash,
      )
      .toArray();
    const row = rows[0];
    if (!row) return 'not_found';
    if (row.used_at !== null) return 'used';
    if (row.expires_at <= now) return 'expired';
    this.sql.exec('UPDATE invites SET used_at = ? WHERE code_hash = ?', now, codeHash);
    return 'ok';
  }

  hasTelegramUpdate(updateId: number): boolean {
    const rows = this.sql
      .exec<{ update_id: number }>('SELECT update_id FROM telegram_updates WHERE update_id = ?', updateId)
      .toArray();
    return rows.length > 0;
  }

  recordTelegramUpdate(updateId: number, now: number): void {
    this.sql.exec('DELETE FROM telegram_updates WHERE created_at < ?', now - 7 * DAY_MS);
    this.sql.exec(
      'INSERT OR IGNORE INTO telegram_updates (update_id, created_at) VALUES (?, ?)',
      updateId,
      now,
    );
  }

  private readonly recentErrors = new Map<string, { message: string; at: number }>();

  appendDiagLog(level: 'error' | 'info', category: string, message: string, now: number): void {
    const previous = this.recentErrors.get(category);
    if (level === 'error' && previous?.message === message && now - previous.at < 60_000) return;
    if (level === 'info') {
      const diag = this.getDiagnostics(now);
      if (!diag.enabled) return;
    }
    this.sql.exec(
      'INSERT INTO diag_logs (level, category, message, created_at) VALUES (?, ?, ?, ?)',
      level,
      category,
      message.slice(0, 500),
      now,
    );
    if (level === 'error') this.recentErrors.set(category, { message, at: now });
    this.sql.exec('DELETE FROM diag_logs WHERE id <= (SELECT MAX(id) FROM diag_logs) - 200');
  }

  listDiagLogs(limit = 200): DiagLogEntry[] {
    const rows = this.sql
      .exec<{
        id: number;
        level: string;
        category: string;
        message: string;
        created_at: number;
      }>('SELECT id, level, category, message, created_at FROM diag_logs ORDER BY id DESC LIMIT ?', limit)
      .toArray();
    return rows.map((r) => ({
      id: Number(r.id),
      level: r.level === 'info' ? 'info' : 'error',
      category: String(r.category),
      message: String(r.message),
      createdAt: Number(r.created_at),
    }));
  }
}
