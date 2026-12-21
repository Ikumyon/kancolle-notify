import {
  CentralTimerSchema,
  DiagnosticsStateSchema,
  HistoryEntrySchema,
  SettingsSchema,
  DEFAULT_SETTINGS,
  NOTIFICATION_HISTORY_LIMIT,
  type CentralTimer,
  type DeviceInfo,
  type DiagLogEntry,
  type DiagnosticsState,
  type HistoryEntry,
  type Settings,
  type TimerKind,
} from '@kancolle-notify/contract';
import * as v from 'valibot';
import { computeDueAt, computeTimerNotifyAt, isCategoryEnabled } from '../domain/timer.ts';

const HISTORY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const RECENT_HISTORY = 'FROM history WHERE occurred_at >= ? ORDER BY occurred_at DESC, rowid DESC LIMIT ?';

function decodeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export type DeliveryProvider = 'discord' | 'telegram' | 'desktop';
export type DeliveryStatus = 'pending' | 'sent' | 'failed' | 'cancelled';

export interface DeliveryRow {
  id: string;
  timerId: string;
  eventId: string;
  phase: string;
  kind: TimerKind;
  slot: number | null;
  name: string;
  text: string | null;
  provider: DeliveryProvider;
  revision: number;
  eventEndAt: number;
  dueAt: number;
  status: DeliveryStatus;
  attempts: number;
  nextTryAt: number;
  sentAt: number | null;
  lastError: string | null;
}

export class ServerRepository {
  private readonly sql: SqlStorage;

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
      CREATE TABLE IF NOT EXISTS history (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        occurred_at INTEGER NOT NULL,
        channels_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_history_occurred ON history(occurred_at DESC);
      CREATE TABLE IF NOT EXISTS devices (
        device_id TEXT PRIMARY KEY,
        device_name TEXT NOT NULL,
        token_hash TEXT UNIQUE NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS invites (
        code_hash TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        used_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS device_sequences (
        device_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (device_id, sequence)
      );
      CREATE TABLE IF NOT EXISTS telegram_updates (
        update_id INTEGER PRIMARY KEY,
        created_at INTEGER NOT NULL
      );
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
    const rows = this.sql
      .exec<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)
      .toArray();
    return rows[0]?.value ?? null;
  }

  private setMeta(key: string, value: string): void {
    this.sql.exec(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      value,
    );
  }

  getRevision(): number {
    const raw = this.getMeta('revision');
    const parsed = raw ? Number(raw) : 0;
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
  }

  bumpRevision(): number {
    const next = this.getRevision() + 1;
    this.setMeta('revision', String(next));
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

  private reportInvalid(source: 'settings' | 'diagnostics' | 'timers' | 'history'): void {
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
      this.saveDiagnostics(disabled);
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
    const rows = this.sql
      .exec<{ id: string; data_json: string }>('SELECT id, data_json FROM timers ORDER BY updated_at ASC')
      .toArray();
    const result: CentralTimer[] = [];
    for (const row of rows) {
      const timer = this.readTimer(row.id, row.data_json);
      if (timer) result.push(timer);
    }
    return result;
  }

  getTimer(id: string): CentralTimer | null {
    const rows = this.sql
      .exec<{ data_json: string }>('SELECT data_json FROM timers WHERE id = ?', id)
      .toArray();
    if (!rows[0]) {
      return null;
    }
    return this.readTimer(id, rows[0].data_json);
  }

  upsertTimer(timer: CentralTimer): boolean {
    const existing = this.getTimer(timer.id);
    if (
      existing &&
      typeof existing.observedAt === 'number' &&
      typeof timer.observedAt === 'number' &&
      timer.observedAt < existing.observedAt
    ) {
      return false;
    }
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
      timer.updatedAt ?? Date.now(),
      JSON.stringify(timer),
    );
    return true;
  }

  recomputeTimersNotifyAt(settings: Settings, now: number): boolean {
    const timers = this.listTimers();
    let changed = false;
    for (const timer of timers) {
      const nextNotifyAt = computeTimerNotifyAt(timer, settings, now);
      if ((timer.notifyAt ?? null) !== nextNotifyAt) {
        this.upsertTimer({
          ...timer,
          notifyAt: nextNotifyAt,
        });
        changed = true;
      }
    }
    return changed;
  }

  countActiveManualTimers(): number {
    const rows = this.sql
      .exec<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM timers WHERE kind = 'manual' AND state = 'active'",
      )
      .toArray();
    return rows[0]?.cnt ?? 0;
  }

  hasSequence(deviceId: string, sequence: number): boolean {
    const rows = this.sql
      .exec<{ sequence: number }>(
        'SELECT sequence FROM device_sequences WHERE device_id = ? AND sequence = ?',
        deviceId,
        sequence,
      )
      .toArray();
    return rows.length > 0;
  }

  recordSequence(deviceId: string, sequence: number, now: number): void {
    this.sql.exec(
      'INSERT OR IGNORE INTO device_sequences (device_id, sequence, created_at) VALUES (?, ?, ?)',
      deviceId,
      sequence,
      now,
    );
  }

  listDueDeliveries(now: number): DeliveryRow[] {
    const rows = this.sql
      .exec<Record<string, SqlStorageValue>>(
        "SELECT * FROM deliveries WHERE status = 'pending' AND next_try_at <= ? ORDER BY due_at ASC, next_try_at ASC",
        now,
      )
      .toArray();
    return rows.map((r) => this.mapDeliveryRow(r));
  }

  getNextPendingDueAt(): number | null {
    const rows = this.sql
      .exec<{ next_at: number | null }>(
        "SELECT MIN(next_try_at) AS next_at FROM deliveries WHERE status = 'pending'",
      )
      .toArray();
    return rows[0]?.next_at ?? null;
  }

  private mapDeliveryRow(r: Record<string, unknown>): DeliveryRow {
    return {
      id: String(r['id']),
      timerId: String(r['timer_id']),
      eventId: String(r['event_id']),
      phase: String(r['phase']),
      kind: String(r['kind']) as TimerKind,
      slot: r['slot'] === null || r['slot'] === undefined ? null : Number(r['slot']),
      name: String(r['name']),
      text: r['text'] === null || r['text'] === undefined ? null : String(r['text']),
      provider: String(r['provider']) as DeliveryProvider,
      revision: Number(r['revision']),
      eventEndAt: Number(r['event_end_at']),
      dueAt: Number(r['due_at']),
      status: String(r['status']) as DeliveryStatus,
      attempts: Number(r['attempts']),
      nextTryAt: Number(r['next_try_at']),
      sentAt: r['sent_at'] === null || r['sent_at'] === undefined ? null : Number(r['sent_at']),
      lastError:
        r['last_error'] === null || r['last_error'] === undefined ? null : String(r['last_error']),
    };
  }

  reconcileDeliveries(
    timers: readonly CentralTimer[],
    settings: Settings,
    now: number,
    configuredProviders: { discord: boolean; telegram: boolean; desktop: boolean },
  ): void {
    const activeProviders: DeliveryProvider[] = [];
    if (settings.providers.discord && configuredProviders.discord) activeProviders.push('discord');
    if (settings.providers.telegram && configuredProviders.telegram) activeProviders.push('telegram');
    if (configuredProviders.desktop) activeProviders.push('desktop');

    const timerMap = new Map<string, CentralTimer>();
    for (const t of timers) {
      timerMap.set(t.id, t);
    }

    const existingRows = this.sql
      .exec<Record<string, SqlStorageValue>>('SELECT * FROM deliveries')
      .toArray()
      .map((r) => this.mapDeliveryRow(r));

    const sentKeys = new Set<string>();
    for (const row of existingRows) {
      if (row.status === 'sent') {
        sentKeys.add(`${row.timerId}:${row.eventId}:${row.provider}:${row.eventEndAt}`);
      }
      if (row.status === 'pending') {
        const timer = timerMap.get(row.timerId);
        const eventExists =
          timer !== undefined &&
          timer.state === 'active' &&
          isCategoryEnabled(timer.kind, settings) &&
          activeProviders.includes(row.provider) &&
          timer.revision === row.revision &&
          timer.events.some((ev) => ev.id === row.eventId && ev.endAt === row.eventEndAt);
        if (!eventExists) {
          this.sql.exec("UPDATE deliveries SET status = 'cancelled' WHERE id = ?", row.id);
        }
      }
    }

    for (const timer of timers) {
      if (timer.state !== 'active' || !isCategoryEnabled(timer.kind, settings)) {
        continue;
      }
      const revision = timer.revision ?? 0;
      for (const ev of timer.events) {
        if (ev.endAt === null) {
          continue;
        }
        const dueAt = computeDueAt(timer.kind, ev.endAt, settings);
        if (dueAt <= now) {
          continue;
        }
        for (const provider of activeProviders) {
          const sentKey = `${timer.id}:${ev.id}:${provider}:${ev.endAt}`;
          if (sentKeys.has(sentKey)) {
            continue;
          }
          const deliveryId = `${timer.id}:${ev.id}:${revision}:${provider}`;
          this.sql.exec(
            `INSERT INTO deliveries (
               id, timer_id, event_id, phase, kind, slot, name, text,
               provider, revision, event_end_at, due_at, status, attempts, next_try_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?)
             ON CONFLICT(id) DO UPDATE SET
               due_at = excluded.due_at,
               next_try_at = CASE WHEN deliveries.status = 'pending' THEN excluded.due_at ELSE deliveries.next_try_at END,
               status = CASE WHEN deliveries.status = 'cancelled' THEN 'pending' ELSE deliveries.status END`,
            deliveryId,
            timer.id,
            ev.id,
            ev.phase,
            timer.kind,
            timer.slot,
            timer.name,
            ev.text ?? null,
            provider,
            revision,
            ev.endAt,
            dueAt,
            dueAt,
          );
        }
      }
    }
  }

  markDeliverySent(id: string, sentAt: number): void {
    this.sql.exec(
      "UPDATE deliveries SET status = 'sent', sent_at = ?, last_error = NULL WHERE id = ?",
      sentAt,
      id,
    );
  }

  markDeliveryRetry(id: string, attempts: number, nextTryAt: number, error: string): void {
    this.sql.exec(
      'UPDATE deliveries SET attempts = ?, next_try_at = ?, last_error = ? WHERE id = ?',
      attempts,
      nextTryAt,
      error.slice(0, 300),
      id,
    );
  }

  markDeliveryFailed(id: string, attempts: number, error: string): void {
    this.sql.exec(
      "UPDATE deliveries SET status = 'failed', attempts = ?, last_error = ? WHERE id = ?",
      attempts,
      error.slice(0, 300),
      id,
    );
  }

  requeueFailedDeliveriesForProvider(provider: DeliveryProvider, now: number): void {
    this.sql.exec(
      "UPDATE deliveries SET status = 'pending', next_try_at = ? WHERE provider = ? AND status = 'failed' AND due_at > ?",
      now,
      provider,
      now - 300_000,
    );
  }

  hasPendingDeliveriesForTimer(timerId: string): boolean {
    const rows = this.sql
      .exec<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM deliveries WHERE timer_id = ? AND status = 'pending'",
        timerId,
      )
      .toArray();
    return (rows[0]?.cnt ?? 0) > 0;
  }

  appendHistory(entry: HistoryEntry, now: number): void {
    this.sql.exec(
      `INSERT INTO history (id, kind, title, body, occurred_at, channels_json)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         channels_json = excluded.channels_json`,
      entry.id,
      entry.kind,
      entry.title,
      entry.body,
      entry.occurredAt,
      JSON.stringify(entry.channels),
    );
    this.sql.exec(
      `DELETE FROM history WHERE rowid NOT IN (SELECT rowid ${RECENT_HISTORY})`,
      now - HISTORY_RETENTION_MS,
      NOTIFICATION_HISTORY_LIMIT,
    );
  }

  listHistory(now: number): HistoryEntry[] {
    const rows = this.sql
      .exec<{
        id: string;
        kind: TimerKind;
        title: string;
        body: string;
        occurred_at: number;
        channels_json: string;
      }>(`SELECT * ${RECENT_HISTORY}`, now - HISTORY_RETENTION_MS, NOTIFICATION_HISTORY_LIMIT)
      .toArray();
    const history: HistoryEntry[] = [];
    for (const r of rows) {
      const parsed = v.safeParse(HistoryEntrySchema, {
        id: r.id,
        kind: r.kind,
        title: r.title,
        body: r.body,
        occurredAt: r.occurred_at,
        channels: decodeJson(r.channels_json),
      });
      if (parsed.success) history.push(parsed.output);
      else this.reportInvalid('history');
    }
    return history;
  }

  findDeviceByTokenHash(tokenHash: string): DeviceInfo | null {
    const rows = this.sql
      .exec<{
        device_id: string;
        device_name: string;
        created_at: number;
        last_seen_at: number | null;
      }>(
        'SELECT device_id, device_name, created_at, last_seen_at FROM devices WHERE token_hash = ?',
        tokenHash,
      )
      .toArray();
    const r = rows[0];
    if (!r) return null;
    return {
      deviceId: r.device_id,
      deviceName: r.device_name,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
    };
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
        last_seen_at: number | null;
      }>('SELECT device_id, device_name, created_at, last_seen_at FROM devices ORDER BY created_at ASC')
      .toArray();
    return rows.map((r) => ({
      deviceId: r.device_id,
      deviceName: r.device_name,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
    }));
  }

  insertDevice(deviceId: string, deviceName: string, tokenHash: string, now: number): void {
    this.sql.exec(
      'INSERT INTO devices (device_id, device_name, token_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)',
      deviceId,
      deviceName,
      tokenHash,
      now,
      now,
    );
  }

  touchDeviceLastSeen(deviceId: string, now: number): void {
    this.sql.exec('UPDATE devices SET last_seen_at = ? WHERE device_id = ?', now, deviceId);
  }

  deleteDevice(deviceId: string): boolean {
    const exists = this.sql
      .exec<{ device_id: string }>('SELECT device_id FROM devices WHERE device_id = ?', deviceId)
      .toArray();
    if (exists.length === 0) return false;
    this.sql.exec('DELETE FROM devices WHERE device_id = ?', deviceId);
    return true;
  }

  createInvite(codeHash: string, expiresAt: number, now: number): void {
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
    this.sql.exec(
      'INSERT OR IGNORE INTO telegram_updates (update_id, created_at) VALUES (?, ?)',
      updateId,
      now,
    );
  }

  appendDiagLog(level: 'error' | 'info', category: string, message: string, now: number): void {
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
    this.sql.exec(
      'DELETE FROM diag_logs WHERE id NOT IN (SELECT id FROM diag_logs ORDER BY id DESC LIMIT 200)',
    );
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

  pruneOldRecords(now: number): void {
    const thirtyDaysAgo = now - 30 * 24 * 60 * 60 * 1000;
    const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;
    this.sql.exec(
      "DELETE FROM deliveries WHERE status IN ('sent', 'failed', 'cancelled') AND due_at < ?",
      thirtyDaysAgo,
    );
    this.sql.exec('DELETE FROM device_sequences WHERE created_at < ?', sevenDaysAgo);
    this.sql.exec('DELETE FROM telegram_updates WHERE created_at < ?', sevenDaysAgo);
    this.sql.exec('DELETE FROM invites WHERE expires_at < ?', sevenDaysAgo);
  }
}
