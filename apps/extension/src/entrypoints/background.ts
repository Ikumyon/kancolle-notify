import type { CentralTimer, Settings, TimerKind, UpdateReason } from '@kancolle-notify/contract';
import { evaluateFdi, nextFdiScreen } from '../core/fdi.ts';
import { applyGameObservation, createInitialGameState } from '../core/game.ts';
import { computeAllTimers } from '../core/timers.ts';
import type {
  ExtensionViewSnapshot,
  FdiScreen,
  GameState,
  PendingBatchRecord,
  ReservationSyncStatus,
} from '../core/types.ts';
import type { ExtensionMessage } from '../messaging/protocol.ts';
import {
  isValidDeviceToken,
  isValidServerUrl,
  loadExtensionConfig,
  saveExtensionConfig,
} from '../storage/config.ts';
import {
  allocateNextSequence,
  appendSyncHistory,
  deletePendingBatch,
  getKv,
  listPendingBatches,
  listSyncHistory,
  putPendingBatch,
  setKv,
} from '../storage/idb.ts';
import {
  cancelManualTimer,
  createInvite,
  createManualTimer,
  fetchSettings,
  listManualTimers,
  patchSettings,
  sendNotifyTest,
  sendTimerBatch,
} from '../sync/client.ts';

const RETRY_ALARM_NAME = 'kancolle-notify-retry';
const RUNTIME_STATE_KEY = 'kancolle_notify_runtime_state';
const VALID_FDI_SCREENS = new Set<FdiScreen>(['unknown', 'port', 'sortie', 'expedition', 'other']);

interface PersistedRuntimeState {
  gameState: GameState;
  fdiScreen: FdiScreen;
  fdiDismissed: boolean;
}

function applyCalculationPatch(
  current: Settings,
  calcPatch: NonNullable<Settings['calculation']> | Record<string, unknown>,
): Settings {
  const patch = calcPatch as {
    fatigueTarget?: number;
    fatiguePresets?: number[];
    fatigueTargets?: Partial<Record<'1' | '2' | '3' | '4', number | null>>;
  };
  const cur = current.calculation;
  return {
    ...current,
    calculation: {
      fatigueTarget: patch.fatigueTarget ?? cur.fatigueTarget,
      fatiguePresets: patch.fatiguePresets ?? cur.fatiguePresets,
      fatigueTargets: {
        '1': patch.fatigueTargets?.['1'] !== undefined ? patch.fatigueTargets['1'] : cur.fatigueTargets['1'],
        '2': patch.fatigueTargets?.['2'] !== undefined ? patch.fatigueTargets['2'] : cur.fatigueTargets['2'],
        '3': patch.fatigueTargets?.['3'] !== undefined ? patch.fatigueTargets['3'] : cur.fatigueTargets['3'],
        '4': patch.fatigueTargets?.['4'] !== undefined ? patch.fatigueTargets['4'] : cur.fatigueTargets['4'],
      },
    },
  };
}

export default defineBackground(() => {
  let gameState: GameState = createInitialGameState();
  let fdiScreen: FdiScreen = 'unknown';
  let fdiDismissed = false;
  let collectorActive = false;
  let collectorError: string | null = null;
  let activeTabId: number | null = null;
  let lastSentTimerSignature = '';
  let manualTimers: CentralTimer[] = [];
  let flushing = false;
  let persistQueue: Promise<void> = Promise.resolve();

  async function restoreRuntimeState(): Promise<void> {
    try {
      const stored = await chrome.storage.local.get(RUNTIME_STATE_KEY);
      const raw = stored[RUNTIME_STATE_KEY] as Partial<PersistedRuntimeState> | undefined;
      if (!raw || typeof raw !== 'object') return;
      if (raw.gameState && typeof raw.gameState === 'object') {
        gameState = { ...createInitialGameState(), ...raw.gameState };
      }
      if (typeof raw.fdiScreen === 'string' && VALID_FDI_SCREENS.has(raw.fdiScreen as FdiScreen)) {
        fdiScreen = raw.fdiScreen as FdiScreen;
      }
      if (typeof raw.fdiDismissed === 'boolean') {
        fdiDismissed = raw.fdiDismissed;
      }
    } catch {
      // ignore storage read errors
    }
  }

  function persistRuntimeState(): Promise<void> {
    const payload: PersistedRuntimeState = { gameState, fdiScreen, fdiDismissed };
    persistQueue = persistQueue
      .then(() => chrome.storage.local.set({ [RUNTIME_STATE_KEY]: payload }))
      .catch(() => {
        // ignore storage write errors
      });
    return persistQueue;
  }

  const runtimeReady = restoreRuntimeState();

  function notifyViewsChanged(): void {
    chrome.runtime.sendMessage({ type: 'view-changed' }).catch(() => {
      // ignore when no UI is open
    });
  }

  async function buildAndPushFdi(tabId?: number): Promise<ReturnType<typeof evaluateFdi>> {
    const cfg = await loadExtensionConfig();
    const bundle = computeAllTimers(gameState, cfg.cloudSettings.calculation);
    const fdi = evaluateFdi(gameState, bundle, cfg.fdiSettings, fdiScreen, fdiDismissed);
    const targetTab = tabId ?? activeTabId;
    if (targetTab !== null) {
      chrome.tabs.sendMessage(targetTab, { type: 'fdiSnapshot', fdi }).catch(() => {
        // ignore if content script not present
      });
    }
    return fdi;
  }

  async function enqueueTimersIfChanged(
    timers: CentralTimer[],
    observedAt: number | null,
    reason: UpdateReason,
  ): Promise<void> {
    const sig = JSON.stringify(
      timers.map((t) => ({ id: t.id, state: t.state, endAt: t.endAt, events: t.events })),
    );
    if (reason === 'observation' && sig === lastSentTimerSignature) {
      return;
    }
    lastSentTimerSignature = sig;

    const sequence = await allocateNextSequence();
    const record: PendingBatchRecord = {
      sequence,
      observedAt,
      reason,
      timers,
      status: 'queued',
      attempts: 0,
      nextTryAt: Date.now(),
      lastError: null,
    };
    await putPendingBatch(record);
    await appendSyncHistory({
      sequence,
      observedAt,
      reason,
      status: 'queued',
      timerCount: timers.length,
      updatedAt: Date.now(),
    });
    void flushPendingBatches();
  }

  async function flushPendingBatches(): Promise<void> {
    if (flushing) return;
    flushing = true;
    try {
      const cfg = await loadExtensionConfig();
      if (!cfg.serverUrl || !cfg.deviceToken) {
        return;
      }
      const pending = await listPendingBatches();
      const now = Date.now();
      const due = pending.filter((p) => p.status !== 'failed' && p.nextTryAt <= now).slice(0, 25);
      if (due.length === 0) {
        const nextWait = pending.find((p) => p.status !== 'failed');
        if (nextWait) {
          chrome.alarms.create(RETRY_ALARM_NAME, { when: Math.max(Date.now() + 1000, nextWait.nextTryAt) });
        }
        return;
      }

      for (const item of due) {
        await putPendingBatch({ ...item, status: 'sending' });
      }
      notifyViewsChanged();

      try {
        const res = await sendTimerBatch(cfg.serverUrl, cfg.deviceToken, {
          updates: due.map((d) => ({
            sequence: d.sequence,
            observedAt: d.observedAt,
            reason: d.reason,
            timers: d.timers,
          })),
        });

        for (const receipt of res.results) {
          const orig = due.find((d) => d.sequence === receipt.sequence);
          if (!orig) continue;
          if ((receipt.status === 'accepted' || receipt.status === 'duplicate') && receipt.alarmArmed) {
            await deletePendingBatch(receipt.sequence);
            await appendSyncHistory({
              sequence: receipt.sequence,
              observedAt: orig.observedAt,
              reason: orig.reason,
              status: 'confirmed',
              timerCount: orig.timers.length,
              updatedAt: receipt.receivedAt,
            });
            await setKv('lastSyncedAt', receipt.receivedAt);
          } else {
            const errMsg = receipt.error?.message ?? 'Alarm 未確定';
            await putPendingBatch({
              ...orig,
              status: 'failed',
              attempts: orig.attempts + 1,
              lastError: errMsg,
            });
            await appendSyncHistory({
              sequence: receipt.sequence,
              observedAt: orig.observedAt,
              reason: orig.reason,
              status: receipt.alarmArmed ? 'failed' : 'unconfirmed',
              timerCount: orig.timers.length,
              updatedAt: Date.now(),
              error: errMsg,
            });
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        for (const item of due) {
          const attempts = item.attempts + 1;
          const delay = Math.min(300_000, 2000 * 2 ** Math.min(attempts, 6));
          await putPendingBatch({
            ...item,
            status: 'retrying',
            attempts,
            nextTryAt: Date.now() + delay,
            lastError: msg,
          });
          await appendSyncHistory({
            sequence: item.sequence,
            observedAt: item.observedAt,
            reason: item.reason,
            status: 'retrying',
            timerCount: item.timers.length,
            updatedAt: Date.now(),
            error: msg,
          });
        }
        chrome.alarms.create(RETRY_ALARM_NAME, { delayInMinutes: 0.1 });
      }
      notifyViewsChanged();
    } finally {
      flushing = false;
    }
  }

  async function buildViewSnapshot(): Promise<ExtensionViewSnapshot> {
    const cfg = await loadExtensionConfig();
    const bundle = computeAllTimers(gameState, cfg.cloudSettings.calculation);
    const fdiEvaluation = evaluateFdi(gameState, bundle, cfg.fdiSettings, fdiScreen, fdiDismissed);
    const pending = await listPendingBatches();
    const history = await listSyncHistory();
    const lastSyncedAt = await getKv<number>('lastSyncedAt');
    const connected = Boolean(cfg.serverUrl && cfg.deviceToken);

    let syncStatus: ReservationSyncStatus = connected ? 'confirmed' : 'unconfirmed';
    if (pending.some((p) => p.status === 'sending')) syncStatus = 'sending';
    else if (pending.some((p) => p.status === 'failed')) syncStatus = 'failed';
    else if (pending.some((p) => p.status === 'retrying')) syncStatus = 'retrying';
    else if (pending.some((p) => p.status === 'queued')) syncStatus = 'queued';
    else if (!lastSyncedAt) syncStatus = 'unconfirmed';

    const timerStatuses: Record<TimerKind, ReservationSyncStatus> = {
      expedition: syncStatus,
      repair: syncStatus,
      build: syncStatus,
      akashi: syncStatus,
      fatigue: syncStatus,
      manual: connected ? 'confirmed' : 'unconfirmed',
    };

    return {
      connected,
      serverUrl: cfg.serverUrl,
      collectorActive,
      collectorError,
      lastObservedAt: gameState.lastObservedAt,
      lastSyncedAt,
      syncStatus,
      pendingCount: pending.length,
      timers: bundle.timers,
      akashiDetails: bundle.akashiDetails,
      fatigueDetails: bundle.fatigueDetails,
      gameState,
      fdiSettings: cfg.fdiSettings,
      fdiEvaluation,
      cloudSettings: cfg.cloudSettings,
      timeMode: cfg.timeMode,
      history,
      manualTimers,
      timerStatuses,
    };
  }

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === RETRY_ALARM_NAME) {
      void runtimeReady.then(() => flushPendingBatches());
    }
  });

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name === 'keep-alive') {
      port.onMessage.addListener(() => {
        // keep-alive ping
      });
    }
  });

  chrome.runtime.onMessage.addListener((msg: ExtensionMessage, _sender, sendResponse) => {
    void (async () => {
      await runtimeReady;
      switch (msg.type) {
        case 'collector': {
          collectorActive = msg.active;
          collectorError = msg.error ?? null;
          notifyViewsChanged();
          sendResponse({ ok: true });
          return;
        }
        case 'enqueue': {
          activeTabId = msg.tabId;
          gameState = applyGameObservation(gameState, msg.observation);
          const screenNext = nextFdiScreen(fdiScreen, msg.observation.api);
          fdiScreen = screenNext.screen;
          if (screenNext.resetDismissed) {
            fdiDismissed = false;
          }
          await persistRuntimeState();
          const cfg = await loadExtensionConfig();
          const bundle = computeAllTimers(gameState, cfg.cloudSettings.calculation);
          await buildAndPushFdi(msg.tabId);
          await enqueueTimersIfChanged(bundle.timers, gameState.lastObservedAt, 'observation');
          notifyViewsChanged();
          sendResponse({ ok: true });
          return;
        }
        case 'fdi-read': {
          const fdi = await buildAndPushFdi();
          sendResponse({ ok: true, fdi });
          return;
        }
        case 'fdi-dismiss': {
          fdiDismissed = true;
          await persistRuntimeState();
          await buildAndPushFdi();
          notifyViewsChanged();
          sendResponse({ ok: true });
          return;
        }
        case 'fdi-settings': {
          const cfg = await loadExtensionConfig();
          await saveExtensionConfig({
            fdiSettings: { ...cfg.fdiSettings, ...msg.patch },
          });
          await buildAndPushFdi();
          notifyViewsChanged();
          sendResponse({ ok: true });
          return;
        }
        case 'view-read': {
          const snapshot = await buildViewSnapshot();
          sendResponse({ ok: true, snapshot });
          return;
        }
        case 'retry-sync': {
          const pending = await listPendingBatches();
          for (const p of pending) {
            await putPendingBatch({ ...p, status: 'queued', nextTryAt: Date.now() });
          }
          await flushPendingBatches();
          sendResponse({ ok: true });
          return;
        }
        case 'set-time-mode': {
          await saveExtensionConfig({ timeMode: msg.mode });
          notifyViewsChanged();
          sendResponse({ ok: true });
          return;
        }
        case 'configure-server': {
          if (!isValidServerUrl(msg.serverUrl)) {
            sendResponse({ ok: false, error: 'URL は https://*.workers.dev または localhost のみ指定できます' });
            return;
          }
          if (!isValidDeviceToken(msg.deviceToken)) {
            sendResponse({ ok: false, error: 'デバイストークンは32〜200文字の英数字・ハイフン・アンダースコアで入力してください' });
            return;
          }
          await saveExtensionConfig({
            serverUrl: msg.serverUrl.trim(),
            deviceToken: msg.deviceToken.trim(),
          });
          try {
            const settings = await fetchSettings(msg.serverUrl.trim(), msg.deviceToken.trim());
            await saveExtensionConfig({ cloudSettings: settings });
            const manual = await listManualTimers(msg.serverUrl.trim(), msg.deviceToken.trim());
            manualTimers = manual.timers;
          } catch (err) {
            sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
            return;
          }
          notifyViewsChanged();
          sendResponse({ ok: true });
          return;
        }
        case 'patch-cloud-settings': {
          const cfg = await loadExtensionConfig();
          const isCalculationOnly =
            msg.patch.calculation !== undefined &&
            msg.patch.offsetSec === undefined &&
            msg.patch.hideBuildName === undefined &&
            msg.patch.providers === undefined &&
            msg.patch.categories === undefined;
          if (!cfg.serverUrl || !cfg.deviceToken) {
            if (!isCalculationOnly || !msg.patch.calculation) {
              sendResponse({ ok: false, error: '中央サーバーが未設定です' });
              return;
            }
            const updated = applyCalculationPatch(cfg.cloudSettings, msg.patch.calculation);
            await saveExtensionConfig({ cloudSettings: updated });
            const bundle = computeAllTimers(gameState, updated.calculation);
            await buildAndPushFdi();
            await enqueueTimersIfChanged(bundle.timers, gameState.lastObservedAt, 'settings');
            notifyViewsChanged();
            sendResponse({ ok: true, data: updated });
            return;
          }
          try {
            const updated = await patchSettings(cfg.serverUrl, cfg.deviceToken, msg.patch);
            await saveExtensionConfig({ cloudSettings: updated });
            if (msg.patch.calculation) {
              const bundle = computeAllTimers(gameState, updated.calculation);
              await buildAndPushFdi();
              await enqueueTimersIfChanged(bundle.timers, gameState.lastObservedAt, 'settings');
            }
            notifyViewsChanged();
            sendResponse({ ok: true, data: updated });
          } catch (err) {
            sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        case 'refresh-cloud-settings': {
          const cfg = await loadExtensionConfig();
          if (!cfg.serverUrl || !cfg.deviceToken) {
            sendResponse({ ok: false, error: '中央サーバーが未設定です' });
            return;
          }
          try {
            const settings = await fetchSettings(cfg.serverUrl, cfg.deviceToken);
            await saveExtensionConfig({ cloudSettings: settings });
            notifyViewsChanged();
            sendResponse({ ok: true, data: settings });
          } catch (err) {
            sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        case 'manual-list': {
          const cfg = await loadExtensionConfig();
          if (!cfg.serverUrl || !cfg.deviceToken) {
            sendResponse({ ok: false, error: '中央サーバーが未設定です' });
            return;
          }
          try {
            const res = await listManualTimers(cfg.serverUrl, cfg.deviceToken);
            manualTimers = res.timers;
            notifyViewsChanged();
            sendResponse({ ok: true, data: res.timers });
          } catch (err) {
            sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        case 'manual-create': {
          const cfg = await loadExtensionConfig();
          if (!cfg.serverUrl || !cfg.deviceToken) {
            sendResponse({ ok: false, error: '中央サーバーが未設定です' });
            return;
          }
          try {
            await createManualTimer(cfg.serverUrl, cfg.deviceToken, {
              requestId: msg.requestId,
              name: msg.name,
              endAt: msg.endAt,
            });
            const res = await listManualTimers(cfg.serverUrl, cfg.deviceToken);
            manualTimers = res.timers;
            notifyViewsChanged();
            sendResponse({ ok: true });
          } catch (err) {
            sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        case 'manual-cancel': {
          const cfg = await loadExtensionConfig();
          if (!cfg.serverUrl || !cfg.deviceToken) {
            sendResponse({ ok: false, error: '中央サーバーが未設定です' });
            return;
          }
          try {
            await cancelManualTimer(cfg.serverUrl, cfg.deviceToken, msg.id);
            const res = await listManualTimers(cfg.serverUrl, cfg.deviceToken);
            manualTimers = res.timers;
            notifyViewsChanged();
            sendResponse({ ok: true });
          } catch (err) {
            sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        case 'notify-test': {
          const cfg = await loadExtensionConfig();
          if (!cfg.serverUrl || !cfg.deviceToken) {
            sendResponse({ ok: false, error: '中央サーバーが未設定です' });
            return;
          }
          try {
            const res = await sendNotifyTest(cfg.serverUrl, cfg.deviceToken, {
              provider: msg.provider ?? 'all',
            });
            sendResponse({ ok: true, data: res });
          } catch (err) {
            sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
        case 'create-invite': {
          const cfg = await loadExtensionConfig();
          if (!cfg.serverUrl || !cfg.deviceToken) {
            sendResponse({ ok: false, error: '中央サーバーが未設定です' });
            return;
          }
          try {
            const res = await createInvite(cfg.serverUrl, cfg.deviceToken);
            sendResponse({ ok: true, data: res });
          } catch (err) {
            sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
          }
          return;
        }
      }
    })();
    return true;
  });
});
