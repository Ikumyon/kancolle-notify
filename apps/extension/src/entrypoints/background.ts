import {
  mergeCalculationPatch, sameTimer,
  type CentralTimer, type Settings, type StatusSnapshot,
} from '@kancolle-notify/contract';
import { dequal } from 'dequal/lite';
import { evaluateFdi, nextFdiScreen } from '../core/fdi.ts';
import { applyGameObservation, createInitialGameState, hasNosaki } from '../core/game.ts';
import { computeAllTimers } from '../core/timers.ts';
import { buildView } from '../core/views.ts';
import type { FdiEvaluation, ObservedApi } from '../core/types.ts';
import type { ExtensionMessage } from '../messaging/protocol.ts';
import {
  isValidDeviceToken, isValidServerUrl, loadExtensionConfig, saveExtensionConfig, type ExtensionLocalConfig,
} from '../storage/config.ts';
import { persist, restore, type Runtime } from '../storage/idb.ts';
import { beginBatch, observedSlots, settle, stage } from '../sync/slots.ts';
import {
  cancelManualTimer, CloudApiError, createInvite, createManualTimer, fetchStatus,
  listManualTimers, patchSettings, sendNotifyTest, sendTimerBatch,
} from '../sync/client.ts';

const RETRY = 'kancolle-notify-retry';
const SESSION = 'game-session';
const BACKOFF = [30, 60, 120, 240, 300];

function emptyRuntime(): Runtime {
  return {
    session: { id: '', initialized: false }, slots: {}, manual: [],
    game: createInitialGameState(), tabId: null, screen: 'unknown', dismissed: false,
  };
}

export default defineBackground(() => {
  let state = emptyRuntime();
  let cfg: ExtensionLocalConfig;
  let bundle: ReturnType<typeof computeAllTimers>;
  let fdi: FdiEvaluation;
  let lastFdiTab: number | null = null;
  let collectorActive = false;
  let collectorError: string | null = null;
  let active: Runtime | undefined;
  let configWrites = Promise.resolve();

  function connected() {
    return Boolean(cfg.serverUrl && cfg.deviceToken);
  }

  function save(patch: Partial<ExtensionLocalConfig>) {
    const previous = cfg;
    cfg = { ...cfg, ...patch };
    const next = cfg;
    const task = configWrites.then(async () => { await saveExtensionConfig(previous, next); });
    configWrites = task.catch(() => {});
    return task;
  }

  function notify(settings = false) {
    void chrome.runtime.sendMessage({ type: 'view-changed', settings }).catch(() => {});
  }

  function updateFdi() {
    const next = evaluateFdi(state.game, bundle, cfg.fdiSettings, state.screen, state.dismissed);
    const tab = state.tabId;
    if (tab !== null && (tab !== lastFdiTab || !dequal(fdi, next))) {
      lastFdiTab = tab;
      void chrome.tabs.sendMessage(tab, { type: 'fdiSnapshot', fdi: next }).catch(() => {
        if (lastFdiTab === tab) lastFdiTab = null;
      });
    }
    fdi = next;
  }

  function calculate() {
    bundle = computeAllTimers(state.game, cfg.cloudSettings.calculation);
    updateFdi();
  }

  // 新ゲームの識別子はブラウザセッション内だけ共有し、常駐再起動では引き継ぐ。
  async function start(tabId: number | null) {
    const { masterShips, masterMissions, masterGears } = state.game;
    state = emptyRuntime();
    state.tabId = tabId;
    state.game = { ...state.game, masterShips, masterMissions, masterGears };
    state.session.id = crypto.randomUUID();
    lastFdiTab = null;
    await chrome.storage.session.set({
      [SESSION]: { id: state.session.id, url: cfg.serverUrl, token: cfg.deviceToken },
    });
    void chrome.alarms.clear(RETRY);
  }

  async function boot() {
    const [config, stored, session] = await Promise.all([
      loadExtensionConfig(), restore(), chrome.storage.session.get(SESSION),
    ]);
    cfg = config;
    const stamp = session[SESSION];
    if (stored) {
      if (stamp && stamp.id === stored.session.id && stamp.url === cfg.serverUrl && stamp.token === cfg.deviceToken) {
        state = stored;
      } else {
        const { masterShips, masterMissions, masterGears } = stored.game;
        state.game = { ...state.game, masterShips, masterMissions, masterGears };
      }
    }
    calculate();
    if (state.session.retryAt && state.session.retryAt > Date.now()) {
      await chrome.alarms.create(RETRY, { when: state.session.retryAt });
    } else if (state.session.id) {
      kick();
    }
  }

  function compare(timer: CentralTimer, fresh: boolean) {
    if (!connected() || !state.session.id) return;
    stage(state.slots, timer, state.session.initialized, cfg.cloudSettings.hideBuildName, fresh);
  }

  function updateCalculation() {
    calculate();
    for (const t of bundle.timers) if (t.kind === 'fatigue') compare(t, false);
  }

  async function observe(tabId: number, observation: ObservedApi) {
    const login = observation.api === 'api_start2' || observation.api === 'api_start2/getData';
    const firstPort = observation.api === 'api_port/port' &&
      (!state.session.id || (state.tabId !== null && state.tabId !== tabId));
    const newGame = login || firstPort;
    if (!newGame && state.tabId !== null && state.tabId !== tabId) return;
    if (newGame) await start(tabId);
    const before = state.game;
    collectorActive = true;
    collectorError = null;
    const previous = bundle;
    state.tabId = tabId;
    state.game = applyGameObservation(before, observation);
    const screen = nextFdiScreen(state.screen, observation.api);
    state.screen = screen.screen;
    if (screen.resetDismissed) state.dismissed = false;
    calculate();
    const observed = observedSlots(before, state.game);
    for (const timer of bundle.timers) {
      const fresh = observed.has(timer.id);
      const prior = previous.timers.find(t => t.id === timer.id);
      if (fresh || (!newGame && prior && !sameTimer(prior, timer, false))) compare(timer, fresh);
    }
    await persist(state);
    notify(newGame);
    kick();
  }

  async function initialize(current: Runtime, data: StatusSnapshot) {
    const observed = Object.values(current.slots).flatMap(s => s.next ? [s.next] : []);
    current.slots = {};
    current.manual = data.timers.filter(t => t.kind === 'manual');
    for (const timer of data.timers) {
      if (timer.kind !== 'manual') current.slots[timer.id] = { current: timer };
    }
    current.session = { id: current.session.id, initialized: true,
      manualRevision: data.manualRevision, settingsRevision: data.settingsRevision };
    const changed = !dequal(cfg.cloudSettings.calculation, data.settings.calculation);
    const saved = save({ cloudSettings: data.settings });
    if (changed) calculate();
    for (const timer of observed) {
      const latest = changed && timer.kind === 'fatigue' ? bundle.timers.find(t => t.id === timer.id) : undefined;
      compare(latest && latest.state !== 'pending' ? latest : timer, true);
    }
    await saved;
    if (state !== current) return;
    await persist(current);
    if (current === state) notify(true);
  }

  function kick() {
    void flush().catch(err => {
      collectorError = err instanceof Error ? err.message : String(err);
      notify(true);
    });
  }

  async function flush() {
    const current = state;
    if (!connected() || !current.session.id || active === current) return;
    const { retryAt, error } = current.session;
    if (error && (!retryAt || retryAt > Date.now())) return;
    if (current.session.initialized && !Object.values(current.slots).some(s => s.next || s.sending)) return;
    active = current;
    const { serverUrl, deviceToken } = cfg;
    try {
      if (!current.session.initialized) {
        const beforeSettings = cfg.cloudSettings;
        const beforeManual = current.manual;
        const data = await fetchStatus(serverUrl, deviceToken);
        if (state !== current) return;
        // 初回取得中に完了した操作を古い応答で巻き戻さない。
        if (beforeSettings !== cfg.cloudSettings) data.settings = cfg.cloudSettings;
        if (beforeManual !== current.manual) {
          data.timers = data.timers.filter(t => t.kind !== 'manual').concat(current.manual);
        }
        await initialize(current, data);
      }
      while (state === current) {
        const timers = beginBatch(current.slots);
        if (!timers.length) break;
        await persist(current);
        if (state !== current) return;
        notify();
        const { manualRevision, settingsRevision } = current.session;
        const beforeSettings = cfg.cloudSettings;
        const beforeManual = current.manual;
        const result = await sendTimerBatch(serverUrl, deviceToken, { timers, settingsRevision, manualRevision });
        if (state !== current) return;
        settle(current.slots, result, cfg.cloudSettings.hideBuildName);
        const settings = beforeSettings === cfg.cloudSettings ? result.settings : undefined;
        const manual = beforeManual === current.manual ? result.manual : undefined;
        current.session = { id: current.session.id, initialized: true,
          settingsRevision: beforeSettings === cfg.cloudSettings ? result.settingsRevision : settingsRevision,
          manualRevision: beforeManual === current.manual ? result.manualRevision : manualRevision };
        if (manual) current.manual = manual;
        if (settings) await applySettings(settings);
        if (state !== current) return;
        await persist(current);
        if (state === current) notify(Boolean(settings || manual || error));
      }
    } catch (err) {
      if (state !== current) return;
      const attempts = (current.session.attempts ?? 0) + 1;
      const transient = err instanceof CloudApiError
        ? err.code !== 'invalid_response' && (err.status === 408 || err.status === 429 || err.status >= 500)
        : err instanceof TypeError || (err instanceof DOMException && err.name === 'TimeoutError');
      const wait = transient ? BACKOFF[attempts - 1] : undefined;
      const until = wait ? Math.max(Date.now() + wait * 1000, err instanceof CloudApiError ? err.retryAt ?? 0 : 0) : undefined;
      current.session = { ...current.session, attempts, retryAt: until,
        error: err instanceof Error ? err.message : String(err) };
      if (until) await chrome.alarms.create(RETRY, { when: until });
      await persist(current);
      if (state === current) notify(true);
    } finally {
      if (active === current) active = undefined;
    }
  }

  const ready = boot();
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === RETRY) void ready.then(kick);
  });

  async function applySettings(settings: Settings) {
    if (dequal(settings, cfg.cloudSettings)) return;
    const previous = cfg.cloudSettings;
    const saved = save({ cloudSettings: settings });
    if (!dequal(previous.calculation, settings.calculation)) updateCalculation();
    for (const [id, slot] of Object.entries(state.slots)) {
      const t = slot.current;
      if (!t || t.kind === 'manual') continue;
      const rescheduled = settings.categories[t.kind] !== previous.categories[t.kind] ||
        ((t.kind === 'repair' || t.kind === 'expedition') && settings.offsetSec !== previous.offsetSec);
      if (rescheduled) {
        const { notifyAt: _, ...timer } = t;
        state.slots[id] = { ...slot, current: timer };
      }
    }
    await saved;
  }

  async function handle(msg: ExtensionMessage) {
    await ready;
    const current = state;
    const { serverUrl, deviceToken } = cfg;
    function checkSession() {
      if (state !== current) throw new Error('ゲームまたは接続先が変更されました');
    }
    switch (msg.type) {
      case 'collector':
        collectorActive = msg.active;
        collectorError = msg.error ?? null;
        notify();
        break;
      case 'enqueue':
        await observe(msg.tabId, msg.observation);
        break;
      case 'fdi-read':
        return { ok: true, fdi };
      case 'fdi-dismiss':
        state.dismissed = true;
        updateFdi();
        await persist(state);
        notify();
        break;
      case 'fdi-settings':
        await save({ fdiSettings: { ...cfg.fdiSettings, ...msg.patch } });
        updateFdi();
        notify(true);
        break;
      case 'view-read':
        return { ok: true, snapshot: buildView(msg.view, state, cfg, bundle, fdi, collectorActive, collectorError) };
      case 'retry-sync':
        if (state.session.retryAt && state.session.retryAt > Date.now()) {
          throw new Error('再試行の待機中です');
        }
        state.session = { ...state.session, error: undefined, attempts: 0, retryAt: undefined };
        await persist(state);
        kick();
        break;
      case 'set-time-mode':
        await save({ timeMode: msg.mode });
        notify();
        break;
      case 'set-nosaki-target': {
        const { slot, target } = msg;
        if (!Number.isInteger(slot) || slot < 1 || slot > 4 || !hasNosaki(state.game, slot)) {
          throw new Error('対象艦隊に野埼が配置されていません');
        }
        if (target !== null && (!Number.isInteger(target) || target < 0 || target > 54)) {
          throw new Error('目標値は0〜54の整数で指定してください');
        }
        const nosakiTargets = { ...state.game.nosakiTargets };
        if (target === null) delete nosakiTargets[slot];
        else nosakiTargets[slot] = target;
        state.game = { ...state.game, nosakiTargets };
        updateCalculation();
        await persist(state);
        notify();
        kick();
        break;
      }
      case 'configure-server': {
        const url = msg.serverUrl.trim();
        const token = msg.deviceToken.trim();
        if (!isValidServerUrl(url)) throw new Error('URL は https://*.workers.dev または localhost のみ指定できます');
        if (!isValidDeviceToken(token)) throw new Error('デバイストークンの形式が不正です');
        const sameConnection = url === serverUrl && token === deviceToken;
        if (sameConnection && current.session.initialized) {
          if (current.session.error) throw new Error(current.session.error);
          return { ok: true, data: cfg.cloudSettings };
        }
        const data = await fetchStatus(url, token);
        checkSession();
        const keepGame = !connected() || sameConnection;
        const saving = save({ serverUrl: url, deviceToken: token, cloudSettings: data.settings });
        await start(current.tabId);
        if (keepGame) {
          state.game = current.game;
          state.screen = current.screen;
          state.dismissed = current.dismissed;
        }
        calculate();
        if (keepGame && current.session.id) {
          const known = observedSlots(createInitialGameState(), current.game);
          for (const t of bundle.timers) if (known.has(t.id)) compare(t, true);
        }
        const configured = state;
        await saving;
        if (configured !== state) throw new Error('ゲームが変更されました');
        await initialize(state, data);
        kick();
        return { ok: true, data: data.settings };
      }
      case 'patch-cloud-settings': {
        let settings: Settings;
        if (!connected()) {
          if (!msg.patch.calculation || Object.keys(msg.patch).length !== 1) throw new Error('中央サーバーが未設定です');
          settings = { ...cfg.cloudSettings,
            calculation: mergeCalculationPatch(cfg.cloudSettings.calculation, msg.patch.calculation) };
        } else {
          const { calculation, categories, providers, ...rest } = msg.patch;
          const old = cfg.cloudSettings;
          const candidate = {
            ...old, ...rest, calculation: mergeCalculationPatch(old.calculation, calculation),
            categories: { ...old.categories, ...categories }, providers: { ...old.providers, ...providers },
          };
          if (state.session.initialized && dequal(old, candidate)) return { ok: true, data: old };
          settings = await patchSettings(serverUrl, deviceToken, msg.patch);
          checkSession();
        }
        await applySettings(settings);
        await persist(state);
        notify(true);
        kick();
        return { ok: true, data: settings };
      }
      case 'manual-list':
      case 'manual-create':
      case 'manual-cancel': {
        if (!connected()) throw new Error('中央サーバーが未設定です');
        if (msg.type === 'manual-list') {
          const data = await listManualTimers(serverUrl, deviceToken);
          checkSession();
          state.manual = data.timers;
        } else if (msg.type === 'manual-create') {
          const timer = await createManualTimer(serverUrl, deviceToken, {
            requestId: msg.requestId, name: msg.name, endAt: msg.endAt,
          });
          checkSession();
          state.manual = state.manual.filter(t => t.id !== timer.id).concat(timer);
        } else {
          await cancelManualTimer(serverUrl, deviceToken, msg.id);
          checkSession();
          state.manual = state.manual.filter(t => t.id !== msg.id);
        }
        await persist(state);
        notify(true);
        break;
      }
      case 'notify-test':
        if (!connected()) throw new Error('中央サーバーが未設定です');
        return { ok: true, data: await sendNotifyTest(serverUrl, deviceToken, { provider: msg.provider ?? 'all' }) };
      case 'create-invite':
        if (!connected()) throw new Error('中央サーバーが未設定です');
        return { ok: true, data: await createInvite(serverUrl, deviceToken) };
    }
    return { ok: true };
  }

  chrome.runtime.onMessage.addListener((msg: ExtensionMessage, _sender, respond) => {
    void handle(msg).then(respond, err => respond({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  });
});
