import { extract } from './core/parser';
import { targetFor, portSupplyStatus } from './core/recovery';
import { calculationState, calculate, recompute, recomputeAnchorage, timerUpdates } from './core/timers';
import { defaultCalculationSettings, calculationSettings } from './core/calculation-settings';
import {
  DEFAULT_FDI_SETTINGS,
  evaluateFdi,
  nextFdiScreen,
  normalizeFdiSettings,
  type FdiScreen,
  type FdiSettings,
} from './core/fdi';
import type { CalculationSettings, CentralTimer, CentralUpdate, Connection, DashboardView,
  NotificationSettings, ObservationView, Receipt, RuntimeCommands, SendStatus, TimerState, UpdateReason } from './contracts';
import type { Activity, CalculationState, Game, Observation } from './core/game';

type QueueItem = CentralUpdate & { id: string; sourceId: string };
type Transport = { attempt: number; blocked: boolean; events: Record<string, Activity>; currentSource: string | null };
type Clock = { serverAt: number; clientAt: number };
type RuntimeMessage = { [K in keyof RuntimeCommands]: { type: K } & RuntimeCommands[K]['payload'] }[keyof RuntimeCommands]
  | { type: 'enqueue'; observation: Observation; tabId?: number }
  | { type: 'collector'; active: boolean; error?: string }
  | { type: 'sync' }
  | { type: 'fdi-read' }
  | { type: 'fdi-dismiss' }
  | { type: 'fdi-settings'; patch?: Partial<FdiSettings> };
type Storage = Pick<chrome.storage.StorageArea, 'get' | 'set'>;
type Alarm = Pick<typeof chrome.alarms, 'create' | 'clear'>;

export function endpoint(value: string) {
  const url = new URL(value), local = ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname) ||
    !(url.protocol === 'https:' && url.hostname.endsWith('.workers.dev') || local && url.protocol === 'http:')) throw new Error('invalid_endpoint');
  return url.origin;
}
const emptyView = (): ObservationView => ({ configured: false, timers: {}, updates: [], receipts: {}, observedAt: null, collector: false, error: '', hideBuildName: true });
const isValidQueueItem = (item: unknown): item is QueueItem =>
  Boolean(item && typeof item === 'object' && 'id' in item && typeof item.id === 'string' &&
    'timers' in item && Array.isArray(item.timers));
export function hasTimerChanged(last: CentralTimer | undefined, current: CentralTimer) {
  if (!last) return true;
  if (last.state !== current.state) return true;
  if (last.endAt !== current.endAt) return true;
  if (last.startAt !== current.startAt) return true;
  if (last.name !== current.name) return true;
  const lastEvents = last.events || [];
  const currEvents = current.events || [];
  if (lastEvents.length !== currEvents.length) return true;
  for (let i = 0; i < currEvents.length; i++) {
    const e1 = lastEvents[i], e2 = currEvents[i];
    if (e1.id !== e2.id || e1.phase !== e2.phase || e1.endAt !== e2.endAt || e1.text !== e2.text) return true;
  }
  return false;
}
export class ObservationBridge {
  private readonly storage: Storage;
  private readonly send: typeof fetch;
  private readonly alarm: Alarm;
  private readonly broadcast: () => void;
  private view = emptyView();
  private clock: Clock | null = null;
  private lastSyncedTimers: Record<string, CentralTimer> = {};
  private settingsSerial: Promise<unknown> = Promise.resolve();
  private serial: Promise<unknown> = Promise.resolve();
  private flushing = false;
  private connection: Connection | null = null;
  private queue: QueueItem[] = [];
  private transport: Transport = { attempt: 0, blocked: false, events: {}, currentSource: null };
  private calculationSettings = defaultCalculationSettings();
  private fdiSettings: FdiSettings = { ...DEFAULT_FDI_SETTINGS };
  private fdiScreen: FdiScreen = 'unknown';
  private fdiDismissed = false;
  private fdiTabId: number | null = null;
  private model = calculationState(this.calculationSettings, this.transport.events);
  private game: Game = this.model.game;
  readonly ready: Promise<void>;

  constructor({ storage, fetch: send = globalThis.fetch.bind(globalThis), alarm, broadcast = () => {} }:
    { storage: Storage; fetch?: typeof fetch; alarm: Alarm; broadcast?: () => void }) {
    this.storage = storage; this.send = send; this.alarm = alarm; this.broadcast = broadcast;
    this.ready = storage.get(['connection', 'outbound', 'transport', 'calculationSettings', 'fdiSettings',
      'cachedView', 'cachedGame', 'cachedTimers', 'cachedClock', 'cachedTabId', 'lastSyncedTimers', 'cachedRegistry'])
      .catch((): Record<string, unknown> => ({})).then(s => {
      this.connection = s.connection as Connection | null ?? null;
      this.queue = Array.isArray(s.outbound) ? s.outbound.filter(isValidQueueItem) : [];
      this.transport = s.transport as Transport | undefined ?? this.transport;
      this.transport.attempt = 0;
      for (const item of this.queue) {
        if (!this.transport.blocked && s.cachedView && typeof s.cachedView === 'object') {
          const receipt = (s.cachedView as ObservationView).receipts?.[item.id];
          if (receipt?.status === 'sending') receipt.status = 'queued';
        }
      }
      this.calculationSettings = calculationSettings(defaultCalculationSettings(), s.calculationSettings || {});
      this.fdiSettings = normalizeFdiSettings(s.fdiSettings as Partial<FdiSettings> | undefined);
      this.model = calculationState(this.calculationSettings, this.transport.events);
      this.game = this.model.game;

      // ローカルストレージから前回の観測・タイマー状態を即時復元（リクエスト0回）
      if (s.cachedView && typeof s.cachedView === 'object') {
        this.view = { ...emptyView(), ...s.cachedView as ObservationView, collector: false, error: '' };
      }
      if (s.cachedGame && typeof s.cachedGame === 'object') {
        const { akashiAt, ...cachedGame } = s.cachedGame as Partial<Game> & { akashiAt?: unknown };
        Object.assign(this.game, cachedGame);
        if (akashiAt !== undefined) {
          for (const id of Object.keys(this.view.timers)) {
            if (id.startsWith('akashi:')) delete this.view.timers[id];
          }
          this.queue = this.queue.flatMap(item => {
            const timers = item.timers.filter(timer => timer.kind !== 'akashi');
            if (timers.length) return [{ ...item, timers }];
            delete this.view.receipts[item.id];
            return [];
          });
        }
      }
      if (s.cachedTimers && typeof s.cachedTimers === 'object') {
        this.model.timers = { ...s.cachedTimers as CalculationState['timers'] };
      }
      if (s.cachedRegistry && typeof s.cachedRegistry === 'object') {
        Object.assign(this.model.registry, s.cachedRegistry);
      }
      if (s.cachedClock && typeof s.cachedClock === 'object') {
        this.clock = s.cachedClock as Clock;
      }
      if (typeof s.cachedTabId === 'number' && Number.isInteger(s.cachedTabId) && s.cachedTabId >= 0) {
        this.fdiTabId = s.cachedTabId;
      }
      recomputeAnchorage(this.model, this.clock ? this.clock.serverAt + Math.max(0, Date.now() - this.clock.clientAt) : Date.now());
      if (s.lastSyncedTimers && typeof s.lastSyncedTimers === 'object') {
        this.lastSyncedTimers = { ...s.lastSyncedTimers as Record<string, CentralTimer> };
      }
    });
  }
  private async exclusive<T>(fn: () => T | Promise<T>) {
    const next = this.serial.then(() => this.ready).then(fn);
    this.serial = next.catch(() => {}); return next;
  }
  private async persist() {
    await this.storage.set({
      connection: this.connection,
      outbound: this.queue,
      transport: this.transport,
      calculationSettings: this.calculationSettings,
      fdiSettings: this.fdiSettings,
      cachedView: this.view,
      cachedGame: this.game,
      cachedTimers: this.model.timers,
      cachedRegistry: this.model.registry,
      cachedClock: this.clock,
      cachedTabId: this.fdiTabId,
      lastSyncedTimers: this.lastSyncedTimers
    });
  }
  private changed() { this.broadcast(); }
  private async request<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
    if (!this.connection) throw new Error('not_configured');
    const response = await this.send(endpoint(this.connection.url) + path, {
      ...options, headers: { Authorization: 'Bearer ' + this.connection.token, 'Content-Type': 'application/json' },
      redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error([401, 403].includes(response.status) ? 'authentication' : [400, 413, 404].includes(response.status) ? 'invalid_data' : 'connection');
    return response.json();
  }
  private receipt(id: string, status: SendStatus, extra: Partial<Receipt> = {}) {
    if (this.view.receipts[id]) Object.assign(this.view.receipts[id], { status }, extra);
    this.changed();
  }
  private async queueTimers(sourceId: string, reason: UpdateReason, observedAt: number | null, timers: CentralTimer[], displayTimers = timers) {
    for (const timer of displayTimers) {
      this.view.timers[timer.id] = { data: structuredClone(timer), observationId: this.view.observedAt ? sourceId + ':view' : '' };
    }
    this.changed();
    if (!timers.length) { await this.persist(); return; }
    if (reason === 'observation') {
      this.transport.blocked = false;
      this.transport.attempt = 0;
    }
    const id = crypto.randomUUID();
    const item = { id, sourceId, observedAt, reason, timers };
    this.view.receipts[id] = { status: 'queued', observedAt, reason };
    for (const timer of timers) this.view.timers[timer.id] = { data: structuredClone(timer), observationId: id };
    this.view.updates.unshift({ ...structuredClone(item), observationId: id });
    this.view.updates = this.view.updates.slice(0, 30);
    const used = new Set([...Object.values(this.view.timers).map(t => t.observationId), ...this.view.updates.map(u => u.observationId)]);
    for (const key of Object.keys(this.view.receipts)) if (!used.has(key)) delete this.view.receipts[key];
    this.changed();
    this.queue.push(item);
    try { await this.persist(); await this.alarm.create('retry', { delayInMinutes: 1 }); }
    catch { this.receipt(id, 'stopped', { error: 'storage' }); throw new Error('storage'); }
  }
  private currentFdiEvaluation() {
    return evaluateFdi(
      this.game,
      this.model.timers,
      this.calculationSettings,
      this.fdiScreen,
      this.fdiDismissed,
      this.fdiSettings
    );
  }
  private publishFdi(tabId?: number | null) {
    const targetTab = typeof tabId === 'number' && tabId >= 0 ? tabId : this.fdiTabId;
    if (targetTab === null || targetTab < 0 || typeof chrome === 'undefined' || !chrome.tabs?.sendMessage) return;
    const fdi = this.currentFdiEvaluation();
    chrome.tabs.sendMessage(targetTab, { type: 'fdiSnapshot', fdi }).catch(() => {});
  }
  async enqueue(input: Observation, tabId?: number) {
    await this.exclusive(async () => {
      const clean = extract(input.api, input.response, input.request);
      if (typeof input.sourceId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(input.sourceId) || !Number.isSafeInteger(input.observedAt)) throw new Error('invalid_observation');
      const knownTab = typeof tabId === 'number' && tabId >= 0;
      if (this.transport.currentSource !== input.sourceId && !(knownTab && tabId === this.fdiTabId)) {
        this.view = { ...emptyView(), collector: this.view.collector, hideBuildName: this.view.hideBuildName,
          updates: this.view.updates, receipts: this.view.receipts };
        this.model = calculationState(this.calculationSettings, this.transport.events); this.game = this.model.game; this.clock = null;
      }
      if (knownTab) this.fdiTabId = tabId;
      this.transport.currentSource = input.sourceId;
      const observation = { ...input, ...clean };
      const observationAt = input.responseDate ?? (this.clock
        ? this.clock.serverAt + Math.max(0, input.observedAt - this.clock.clientAt) : input.observedAt);
      calculate(this.model, observation, observationAt);
      const nextScreen = nextFdiScreen(this.fdiScreen, input.api);
      this.fdiScreen = nextScreen.screen;
      if (nextScreen.resetDismissed) this.fdiDismissed = false;
      if (input.responseDate) this.clock = { serverAt: input.responseDate, clientAt: input.observedAt };
      this.view.observedAt = input.observedAt;
      this.view.error = '';
      const allTimers = await timerUpdates(this.model);
      const diffTimers = allTimers.filter(t => hasTimerChanged(this.lastSyncedTimers[t.id], t));
      await this.queueTimers(input.sourceId, 'observation', input.observedAt, diffTimers, allTimers);
    });
    this.publishFdi(tabId);
    void this.flush(); return { ok: true };
  }
  async localSettings(patch?: Partial<CalculationSettings>) {
    if (patch === undefined) { await this.ready; return structuredClone(this.calculationSettings); }
    await this.exclusive(async () => {
      const next = calculationSettings(this.calculationSettings, patch);
      await this.storage.set({ calculationSettings: next });
      this.calculationSettings = next;
      this.model.settings = next;
      // プリセットの並び替えだけでは予約を変更しない。
      if (Object.hasOwn(patch, 'fatigueTarget') || Object.hasOwn(patch, 'fatigueTargets')) {
        recompute(this.model, Date.now(), true);
        const sourceId = this.transport.currentSource || (this.transport.currentSource = crypto.randomUUID());
        const affected = Object.hasOwn(patch, 'fatigueTarget') ? [1, 2, 3, 4] : Object.keys(patch.fatigueTargets ?? {}).map(Number);
        const updates = await timerUpdates(this.model, 'settings', true);
        const affectedUpdates = updates.filter(t => affected.includes(t.slot));
        const diffTimers = affectedUpdates.filter(t => hasTimerChanged(this.lastSyncedTimers[t.id], t));
        // 予約の保存・送信準備の失敗は、設定保存とは別に送信状態で扱う。
        await this.queueTimers(sourceId, 'settings', this.view.observedAt, diffTimers, affectedUpdates).catch(() => {});
      } else { this.changed(); }
      if (this.connection) {
        void this.request('/api/settings', { method: 'PATCH', body: JSON.stringify({ calculation: this.calculationSettings }) }).catch(() => {});
      }
    });
    this.publishFdi();
    void this.flush(); return structuredClone(this.calculationSettings);
  }
  async flush() {
    await this.ready;
    if (this.flushing || this.transport.blocked || !this.connection || !this.queue.length) return;
    this.flushing = true;
    let attempted: QueueItem[] = [];
    try {
      await this.alarm.create('retry', { delayInMinutes: 1 });
      for (let round = 0; round < 4 && this.queue.length; round++) {
        while (this.queue.length && !isValidQueueItem(this.queue[0])) {
          const bad = this.queue.shift();
          if (bad?.id) this.receipt(bad.id, 'stopped', { error: 'invalid_queue_item' });
        }
        if (!this.queue.length) break;

        attempted = [];
        for (const item of this.queue) {
          if (attempted.length === 10) break;
          attempted.push(item);
        }
        const updates = attempted.map(item => ({
          observedAt: item.observedAt,
          reason: item.reason,
          timers: item.timers
        }));
        for (const item of attempted) this.receipt(item.id, 'sending');
        const result = await this.request<{ timers?: Record<string, CentralTimer> }>('/api/timers', { method: 'POST', body: JSON.stringify({ updates }) });
        await this.exclusive(async () => {
          if (result?.timers && typeof result.timers === 'object') {
            for (const [tid, t] of Object.entries(result.timers)) {
              if (t?.id) this.lastSyncedTimers[tid] = structuredClone(t);
            }
          }
          for (const item of attempted) {
            for (const t of item.timers) {
              this.lastSyncedTimers[t.id] = structuredClone(t);
            }
            this.queue = this.queue.filter(q => q.id !== item.id);
            this.receipt(item.id, 'sent', { receivedAt: Date.now() });
          }
          this.transport.attempt = 0;
          await this.persist();
        });
      }
      if (this.queue.length && !this.transport.blocked) await this.alarm.create('retry', { delayInMinutes: 1 });
      else await this.alarm.clear('retry');
    } catch (e) {
      await this.exclusive(async () => {
        for (const item of attempted.length ? attempted : this.queue) {
          this.receipt(item.id, 'stopped', { error: e instanceof Error ? e.message : 'connection_failed' });
        }
        this.transport.attempt = 0;
        this.transport.blocked = true;
        await this.persist();
      });
      await this.alarm.clear('retry');
    } finally { this.flushing = false; }
  }
  private async settings(patch?: NotificationSettings) {
    const next = this.settingsSerial.then(async () => {
      const settings = await this.request<NotificationSettings & { calculation?: Partial<CalculationSettings> }>('/api/settings', patch ? { method: 'PATCH', body: JSON.stringify(patch) } : {});
      if (!settings || typeof settings.hideBuildName !== 'boolean') throw new Error('invalid_reply');
      this.view.hideBuildName = settings.hideBuildName !== false;
      if (settings.calculation) {
        this.calculationSettings = calculationSettings(defaultCalculationSettings(), settings.calculation);
        this.model.settings = this.calculationSettings;
        await this.persist();
      }
      this.changed(); return settings;
    });
    this.settingsSerial = next.catch(() => {}); return next;
  }
  async syncCloudState() {
    if (!this.connection) return;
    try {
      await this.settings();
      const status = await this.request<{ timers?: CentralTimer[] }>('/api/status');
      if (Array.isArray(status.timers)) {
        for (const t of status.timers) {
          if (t?.id) this.lastSyncedTimers[t.id] = structuredClone(t);
          if (t.state === 'active' && t.startAt !== null && Number.isSafeInteger(t.startAt)) {
            if (t.kind === 'fatigue' && !this.game.portSupplyAt[t.slot]) {
              this.game.portSupplyAt[t.slot] = t.startAt;
            }
          }
        }
      }
    } catch {}
  }
  async handle(message: RuntimeMessage) {
    await this.ready;
    if (message.type === 'enqueue') return this.enqueue(message.observation, message.tabId);
    if (message.type === 'fdi-read') return this.currentFdiEvaluation();
    if (message.type === 'fdi-dismiss') {
      this.fdiDismissed = true;
      this.publishFdi();
      return { ok: true };
    }
    if (message.type === 'fdi-settings') {
      if (message.patch !== undefined) {
        await this.exclusive(async () => {
          const next = normalizeFdiSettings({ ...this.fdiSettings, ...message.patch });
          await this.storage.set({ fdiSettings: next });
          this.fdiSettings = next;
          this.changed();
        });
        this.publishFdi();
      }
      return structuredClone(this.fdiSettings);
    }
    if (message.type === 'calculation-settings') return this.localSettings(message.patch);
    if (message.type === 'view') return this.publicView();
    if (message.type === 'popup') return this.popup();
    if (message.type === 'collector') { this.view.collector = message.active; this.view.error = message.error || ''; this.changed(); return { ok: true }; }
    if (message.type === 'connection') return this.connection || { url: '', token: '' };
    if (message.type === 'configure') {
      if (!/^[A-Za-z0-9_-]{32,200}$/.test(message.token)) throw new Error('invalid_token');
      await this.exclusive(async () => {
        const url = endpoint(message.url);
        this.queue = this.queue.filter(isValidQueueItem);
        this.connection = { url, token: message.token }; this.transport.blocked = false; this.transport.attempt = 0; this.view.hideBuildName = true; await this.persist();
        this.changed();
      });
      void this.flush(); return { ok: true };
    }
    if (message.type === 'settings') return this.settings(message.patch);
    if (message.type === 'sync') return this.syncCloudState();
    if (message.type === 'manual-list') return this.request('/api/manual');
    if (message.type === 'manual-create') return this.request('/api/manual', { method: 'POST', body: JSON.stringify(message.command) });
    if (message.type === 'manual-cancel') return this.request('/api/manual/' + encodeURIComponent(message.id), { method: 'DELETE' });
    if (message.type === 'retry') {
      await this.exclusive(async () => {
        this.transport.blocked = false;
        this.transport.attempt = 0;
        for (const item of this.queue) {
          const receipt = this.view.receipts[item.id];
          if (receipt) { delete receipt.error; this.receipt(item.id, 'queued'); }
        }
        await this.persist();
      });
      await this.flush(); return { ok: true };
    }
    throw new Error('unknown_command');
  }
  popup(): DashboardView {
    const now = this.clock ? this.clock.serverAt + Math.max(0, Date.now() - this.clock.clientAt) : Date.now();
    const shipName = (id: number) => this.game.shipMasters[this.game.ships[id]?.api_ship_id]?.api_name || '艦ID ' + id;
    const fleets = [1, 2, 3, 4].map(slot => {
      const f = this.game.fleets[slot], ids = f?.api_ship?.filter(id => id > 0) || [];
      const conds = ids.map(id => this.game.ships[id]?.api_cond);
      const target = targetFor(this.calculationSettings, slot);
      return { slot, minCond: conds.length && conds.every(Number.isInteger) ? Math.min(...conds) : null,
        name: f?.api_name || '', mission: f?.api_mission || null,
        missionName: this.game.missionMasters[f?.api_mission?.[1] ?? 0]?.api_name || (f?.api_mission?.[1] ? '遠征ID ' + f.api_mission[1] : ''),
        fatigue: this.model.timers['fatigue:' + slot] || { state: 'pending' as TimerState, endAt: null, detail: { reason: '未観測' } }, target,
        portSupply: portSupplyStatus(this.game, f),
        ships: ids.map(id => ({ id, name: shipName(id), hp: this.game.ships[id]?.api_nowhp, maxHp: this.game.ships[id]?.api_maxhp, cond: this.game.ships[id]?.api_cond })) };
    });
    const docks = (kind: 'repair' | 'build') => [1, 2, 3, 4].map(slot => {
      const d = this.game[kind][slot], timer = this.model.timers[kind + ':' + slot];
      return { slot, state: d?.api_state ?? null, endAt: timer?.endAt ?? null,
        name: kind === 'repair' ? d?.api_ship_id ? shipName(d.api_ship_id) : ''
          : this.view.hideBuildName ? '建造艦名非表示' : this.game.shipMasters[d?.api_created_ship_id ?? 0]?.api_name || '建造中' };
    });
    return { configured: Boolean(this.connection?.url && this.connection?.token),
      observedAt: this.view.observedAt, now, collector: this.view.collector, error: this.view.error,
      settings: this.calculationSettings, fleets, repair: docks('repair'), build: docks('build'),
      akashi: [1, 2, 3, 4].map(slot => ({
        ...(this.model.timers['akashi:' + slot] || { state: 'pending' as TimerState, endAt: null, detail: { reason: '未観測' } }),
        slot,
      })),
      latestReceipt: this.view.receipts[this.view.updates[0]?.observationId],
      sending: Object.values(this.view.receipts).filter(r => ['queued', 'sending', 'retry'].includes(r.status)).length,
      fdi: {
        ...this.fdiSettings,
        lockedSlots: this.currentFdiEvaluation().lockedSlots,
      } };
  }
  publicView(): ObservationView {
    const view = structuredClone(this.view);
    view.configured = Boolean(this.connection?.url && this.connection?.token);
    if (view.hideBuildName) {
      for (const row of Object.values(view.timers)) if (row.data.kind === 'build') row.data.name = '建造艦名非表示';
      for (const update of view.updates) for (const timer of update.timers) if (timer.kind === 'build') timer.name = '建造艦名非表示';
    }
    return view;
  }
}
if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  const bridge = new ObservationBridge({ storage: chrome.storage.local, alarm: chrome.alarms,
    broadcast: () => { chrome.runtime.sendMessage({ type: 'view-changed' }).catch(() => {}); } });
  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (!message || message.type === 'view-changed') return;
    bridge.handle(message as RuntimeMessage).then(value => reply({ value }), e => reply({ error: e.message })); return true;
  });
  if (chrome.runtime?.onConnect) {
    chrome.runtime.onConnect.addListener(port => {
      if (port.name === 'keep-alive') {
        port.onMessage.addListener(msg => {
          if (msg === 'ping') {
            try { port.postMessage('pong'); } catch {}
          }
        });
      }
    });
  }
  chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === 'retry') void bridge.flush(); });
  void bridge.flush().catch(() => {});
}
