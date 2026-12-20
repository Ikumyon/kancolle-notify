import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CentralTimer,
  DeviceInfo,
  DiagLogEntry,
  HistoryEntry,
  Settings,
  StatusSnapshot,
  TimerKind,
} from '@kancolle-notify/contract';
import {
  cancelManualTimer,
  createInvite,
  createManualTimer,
  fetchCloudStatus,
  fetchDevices,
  fetchDiagnosticsLogs,
  fetchLocalState,
  getLocalToken,
  openLocalDir,
  patchCloudSettings,
  revokeDevice,
  setAutostart,
  setCustomAppid,
  setDiagnostics,
  stopDaemon,
  testCloudNotify,
  testLocalNotify,
  testLocalSound,
  updateConnectionConfig,
  updateLocalConfig,
  type LocalStateResponse,
} from './api.ts';

type Tab = 'timers' | 'cloud' | 'local' | 'devices';
type TestNotifyKind = TimerKind | 'default';

const KIND_ORDER: Record<TimerKind, number> = {
  expedition: 1,
  repair: 2,
  fatigue: 3,
  build: 4,
  akashi: 5,
  manual: 6,
};

const KIND_META: Record<TimerKind, { label: string; activeText: string; className: string }> = {
  expedition: { label: '遠征', activeText: '遠征中', className: 'kind-expedition' },
  repair: { label: '入渠', activeText: '入渠中', className: 'kind-repair' },
  build: { label: '建造', activeText: '建造中', className: 'kind-build' },
  fatigue: { label: '疲労回復', activeText: '回復待ち', className: 'kind-fatigue' },
  akashi: { label: '泊地修理', activeText: '修理中', className: 'kind-akashi' },
  manual: { label: '手動予約', activeText: '予約中', className: 'kind-manual' },
};

const CATEGORY_ITEMS: Array<{ key: keyof Settings['categories']; label: string }> = [
  { key: 'expedition', label: '遠征' },
  { key: 'repair', label: '入渠' },
  { key: 'build', label: '建造' },
  { key: 'akashi', label: '泊地修理' },
  { key: 'fatigue', label: '疲労回復' },
];

const TEST_KIND_OPTIONS: Array<{ value: TestNotifyKind; label: string }> = [
  { value: 'default', label: '一般 (default)' },
  { value: 'expedition', label: '遠征 (expedition)' },
  { value: 'repair', label: '入渠 (repair)' },
  { value: 'build', label: '建造 (build)' },
  { value: 'akashi', label: '泊地修理 (akashi)' },
  { value: 'fatigue', label: '疲労回復 (fatigue)' },
  { value: 'manual', label: '手動予約 (manual)' },
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatClockHms(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function formatDateTime(ms: number | null): string {
  if (!ms) return '—';
  const d = new Date(ms);
  return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function formatCountdown(diffMs: number): string {
  const totalSec = Math.max(0, Math.floor(diffMs / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
  }
  return `${pad2(m)}:${pad2(s)}`;
}

function formatSlotTarget(kind: TimerKind, slot: number | null): string {
  switch (kind) {
    case 'expedition':
    case 'fatigue':
      return slot ? `第 ${slot} 艦隊` : '艦隊';
    case 'repair':
    case 'build':
      return slot ? `第 ${slot} ドック` : 'ドック';
    case 'akashi':
      return slot ? `第 ${slot} 艦隊 (明石)` : '工作艦 明石';
    case 'manual':
      return '手動タイマー';
  }
}

interface TimerDisplayInfo {
  targetMs: number | null;
  finalMs: number | null;
  isAkashi20MinPhase: boolean;
  phaseNote: string | null;
}

function resolveTimerDisplay(
  timer: CentralTimer,
  offsetSec: number,
  nowMs: number,
): TimerDisplayInfo {
  const offsetMs =
    timer.kind === 'expedition' || timer.kind === 'repair' ? offsetSec * 1000 : 0;
  const finalMs = timer.endAt && timer.endAt > 0 ? timer.endAt + offsetMs : null;

  if (timer.kind === 'akashi' && timer.state === 'active') {
    const upcoming = timer.events
      .filter((ev) => ev.endAt !== null && ev.endAt + offsetMs > nowMs)
      .sort((a, b) => (a.endAt ?? 0) - (b.endAt ?? 0));

    const nextEv = upcoming[0];
    if (nextEv && nextEv.endAt !== null) {
      const is20Min = nextEv.phase === 'start' || nextEv.phase === '20min';
      return {
        targetMs: nextEv.endAt + offsetMs,
        finalMs,
        isAkashi20MinPhase: is20Min,
        phaseNote: nextEv.text ?? null,
      };
    }
  }

  return {
    targetMs: finalMs,
    finalMs,
    isAkashi20MinPhase: false,
    phaseNote: timer.events[0]?.text ?? null,
  };
}

export function App() {
  const [state, setState] = useState<LocalStateResponse | null>(null);
  const [tab, setTab] = useState<Tab>('timers');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [daemonStopped, setDaemonStopped] = useState(false);

  // タイマー手動予約
  const [manualName, setManualName] = useState('');
  const [manualMins, setManualMins] = useState('30');

  // クラウド設定フォーム
  const [offsetInput, setOffsetInput] = useState('0');
  const [fatigueTargetInput, setFatigueTargetInput] = useState(49);
  const [fatiguePresetsInput, setFatiguePresetsInput] = useState('40, 49, 53');
  const [fatiguePresetsList, setFatiguePresetsList] = useState<number[]>([40, 49, 53]);
  const [fleetTargetsInput, setFleetTargetsInput] = useState<Record<'1' | '2' | '3' | '4', string>>({
    '1': '',
    '2': '',
    '3': '',
    '4': '',
  });
  const offsetTimerRef = useRef<number | null>(null);
  const presetsTimerRef = useRef<number | null>(null);
  const lastSavedOffsetRef = useRef<number>(0);
  const lastSavedPresetsRef = useRef<string>('40,49,53');

  // ローカル接続設定フォーム
  const [connServerUrl, setConnServerUrl] = useState('');
  const [connDeviceId, setConnDeviceId] = useState('');
  const [connDeviceToken, setConnDeviceToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [testKind, setTestKind] = useState<TestNotifyKind>('default');

  // 端末・診断・履歴
  const [inviteInfo, setInviteInfo] = useState<{ code: string; expiresAt: number } | null>(null);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [diagLogs, setDiagLogs] = useState<DiagLogEntry[]>([]);
  const [cloudStatus, setCloudStatus] = useState<StatusSnapshot | null>(null);
  const [cloudDiagError, setCloudDiagError] = useState<string | null>(null);
  const [loadingDevices, setLoadingDevices] = useState(false);

  const showInfo = useCallback((text: string) => {
    setNotice({ kind: 'info', text });
  }, []);

  const showError = useCallback((err: unknown) => {
    setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
  }, []);

  const reload = useCallback(async () => {
    try {
      const next = await fetchLocalState();
      setState(next);
      setDaemonStopped(false);
    } catch (e) {
      showError(e);
    }
  }, [showError]);

  const reloadDiagnosticsData = useCallback(async () => {
    setLoadingDevices(true);
    setCloudDiagError(null);
    try {
      const [statusRes, devRes, logsRes] = await Promise.all([
        fetchCloudStatus(),
        fetchDevices(),
        fetchDiagnosticsLogs(),
      ]);
      setCloudStatus(statusRes);
      setDevices(devRes.devices);
      setDiagLogs(logsRes.logs);
    } catch (e) {
      setCloudDiagError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingDevices(false);
    }
  }, []);

  // 毎秒クロック更新
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // 初回取得＋SSE購読
  useEffect(() => {
    void reload();
    const token = getLocalToken();
    const es = new EventSource(`/local/v1/events?token=${encodeURIComponent(token)}`);
    es.onmessage = (ev) => {
      void reload();
      if (ev.data === 'notification' || ev.data === 'snapshot') {
        void reloadDiagnosticsData();
      }
    };
    return () => es.close();
  }, [reload, reloadDiagnosticsData]);

  // 設定フォームの同期（config）
  useEffect(() => {
    if (!state) return;
    setConnServerUrl(state.config.serverUrl);
    setConnDeviceId(state.config.deviceId);
    setConnDeviceToken(state.config.deviceToken);
  }, [state?.config.serverUrl, state?.config.deviceId, state?.config.deviceToken]);

  // 設定フォームの同期（cloud settings）
  const cloudSettings = state?.daemon.snapshot?.settings;
  useEffect(() => {
    if (!cloudSettings) return;
    setOffsetInput(String(cloudSettings.offsetSec));
    lastSavedOffsetRef.current = cloudSettings.offsetSec;
    setFatigueTargetInput(cloudSettings.calculation.fatigueTarget);
    setFatiguePresetsList(cloudSettings.calculation.fatiguePresets);
    setFatiguePresetsInput(cloudSettings.calculation.fatiguePresets.join(', '));
    lastSavedPresetsRef.current = cloudSettings.calculation.fatiguePresets.join(',');
    setFleetTargetsInput({
      '1': cloudSettings.calculation.fatigueTargets['1'] === null ? '' : String(cloudSettings.calculation.fatigueTargets['1']),
      '2': cloudSettings.calculation.fatigueTargets['2'] === null ? '' : String(cloudSettings.calculation.fatigueTargets['2']),
      '3': cloudSettings.calculation.fatigueTargets['3'] === null ? '' : String(cloudSettings.calculation.fatigueTargets['3']),
      '4': cloudSettings.calculation.fatigueTargets['4'] === null ? '' : String(cloudSettings.calculation.fatigueTargets['4']),
    });
  }, [cloudSettings]);

  // 端末・診断タブを開いた時、または接続状態が有効になった時に端末一覧・履歴を取得
  useEffect(() => {
    if (tab === 'devices' && state?.daemon.connected) {
      void reloadDiagnosticsData();
    }
  }, [tab, state?.daemon.connected, reloadDiagnosticsData]);

  const sortedTimers = useMemo(() => {
    const raw = state?.daemon.snapshot?.timers ?? [];
    return [...raw].sort((a, b) => {
      const ka = KIND_ORDER[a.kind] ?? 99;
      const kb = KIND_ORDER[b.kind] ?? 99;
      if (ka !== kb) return ka - kb;
      const sa = a.slot ?? 0;
      const sb = b.slot ?? 0;
      if (sa !== sb) return sa - sb;
      return a.id.localeCompare(b.id);
    });
  }, [state?.daemon.snapshot?.timers]);

  const sortedHistory = useMemo<HistoryEntry[]>(() => {
    const list = cloudStatus?.history ?? [];
    return [...list].sort((a, b) => b.occurredAt - a.occurredAt);
  }, [cloudStatus?.history]);

  if (!state) {
    return (
      <div className="container">
        <div className="card">読み込み中...</div>
      </div>
    );
  }

  const settings = state.daemon.snapshot?.settings;
  const offsetSec = settings?.offsetSec ?? 0;
  const offsetLabel =
    offsetSec === 0 ? '±0秒' : `${offsetSec > 0 ? '+' : ''}${offsetSec}秒`;
  const activeCount = sortedTimers.filter((t) => t.state === 'active').length;

  return (
    <div className="container">
      {/* トップヘッダー＆タブ */}
      <div className="card between">
        <div className="row">
          <strong>⚓ 艦これ 終了予定通知 管理 GUI</strong>
          <span className={`badge ${state.daemon.connected ? 'badge-ok' : 'badge-err'}`}>
            {state.daemon.connected ? '● クラウド接続中' : '○ 未接続'}
          </span>
          <span className="badge">
            {state.daemon.mode === 'daemon' ? '常駐モード' : '一時起動モード'}
          </span>
          <span className="badge mono">PID: {state.daemon.pid}</span>
        </div>
        <div className="row">
          <div className="clock-display" title="現在時刻">
            {formatClockHms(nowMs)}
          </div>
        </div>
      </div>

      <div className="card between">
        <div className="row">
          <button className={tab === 'timers' ? 'active' : ''} onClick={() => setTab('timers')}>
            タイマー一覧 ({activeCount})
          </button>
          <button className={tab === 'cloud' ? 'active' : ''} onClick={() => setTab('cloud')}>
            クラウド設定
          </button>
          <button className={tab === 'local' ? 'active' : ''} onClick={() => setTab('local')}>
            ローカル・OS統合
          </button>
          <button className={tab === 'devices' ? 'active' : ''} onClick={() => setTab('devices')}>
            端末・診断
          </button>
        </div>
        <button onClick={() => void reload()}>🔄 再読込</button>
      </div>

      {daemonStopped && (
        <div className="alert alert-error">
          デーモンへ停止シグナルを送信しました。再度管理 UI を開くにはランチャーから起動してください。
        </div>
      )}

      {state.daemon.lastError && (
        <div className="alert alert-error">
          <strong>デーモンエラー (daemon.lastError):</strong>{' '}
          <span className="mono">{state.daemon.lastError}</span>
        </div>
      )}

      {notice && (
        <div
          className={`alert between ${notice.kind === 'error' ? 'alert-error' : 'alert-info'}`}
        >
          <span>{notice.text}</span>
          <button onClick={() => setNotice(null)}>閉じる</button>
        </div>
      )}

      {/* タブ1: タイマー一覧（電光掲示板風テーブル） */}
      {tab === 'timers' && (
        <div className="stack">
          <div className="card board-card">
            <div className="board-header between">
              <div className="row">
                <strong>運行状況ボード</strong>
                <span className="badge badge-info">通知オフセット: {offsetLabel}</span>
              </div>
              <span className="muted">
                稼働中 {activeCount} 件 / 全 {sortedTimers.length} 件
              </span>
            </div>

            <div className="board-table-wrap">
              <table className="board-table">
                <thead>
                  <tr>
                    <th style={{ width: 96 }}>種別</th>
                    <th style={{ width: 150 }}>艦隊 / ドック</th>
                    <th>内容</th>
                    <th style={{ width: 115 }}>完了予定</th>
                    <th style={{ width: 115 }}>残り時間</th>
                    <th style={{ width: 120 }}>状態</th>
                    <th style={{ width: 76 }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedTimers.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="muted" style={{ textAlign: 'center', padding: 24 }}>
                        表示できるタイマーはありません（艦これ拡張機能の観測同期または手動予約を作成してください）
                      </td>
                    </tr>
                  ) : (
                    sortedTimers.map((t) => {
                      const meta = KIND_META[t.kind];
                      const display = resolveTimerDisplay(t, offsetSec, nowMs);
                      const isEmpty = t.state === 'empty';
                      const isPending = t.state === 'pending';
                      const isCancelled = t.state === 'cancelled';

                      let nameDisplay = t.name || '—';
                      if (isEmpty) {
                        nameDisplay = '—';
                      } else if (t.kind === 'build' && !t.name && settings?.hideBuildName) {
                        nameDisplay = '建造中（艦名非表示）';
                      }

                      const diffMs =
                        display.targetMs !== null ? display.targetMs - nowMs : null;
                      const isCompleted =
                        t.state === 'complete' ||
                        (t.state === 'active' && diffMs !== null && diffMs <= 0);
                      const isSoon =
                        t.state === 'active' &&
                        diffMs !== null &&
                        diffMs > 0 &&
                        diffMs <= 300_000;

                      let remText = '—';
                      let remClass = 'mono rem-time rem-empty';
                      if (isEmpty || isCancelled) {
                        remText = '—';
                      } else if (isPending || display.targetMs === null) {
                        remText = '未定';
                      } else if (isCompleted) {
                        remText = '00:00:00';
                        remClass = 'mono rem-time rem-done';
                      } else if (diffMs !== null) {
                        remText = formatCountdown(diffMs);
                        remClass = isSoon ? 'mono rem-time rem-soon' : 'mono rem-time';
                      }

                      let statusNode: React.ReactNode;
                      if (isEmpty) {
                        statusNode = <span className="muted">待機中</span>;
                      } else if (isCancelled) {
                        statusNode = <span className="muted">取消済</span>;
                      } else if (isPending) {
                        statusNode = <span className="muted">準備中</span>;
                      } else if (isCompleted) {
                        statusNode = <span className="rem-done">★ 完了</span>;
                      } else if (display.isAkashi20MinPhase) {
                        statusNode = <span className="phase-badge">20分フェーズ</span>;
                      } else {
                        statusNode = <span>{meta.activeText}</span>;
                      }

                      return (
                        <tr key={t.id}>
                          <td>
                            <span className={`kind-pill ${meta.className}`}>{meta.label}</span>
                          </td>
                          <td>{formatSlotTarget(t.kind, t.slot)}</td>
                          <td>
                            <div>{nameDisplay}</div>
                            {display.phaseNote && !isEmpty && (
                              <div className="sub-note">{display.phaseNote}</div>
                            )}
                          </td>
                          <td className="mono due-time">
                            {isEmpty || isCancelled || !display.targetMs ? (
                              <span className="muted">—</span>
                            ) : (
                              <>
                                <div>{formatClockHms(display.targetMs)}</div>
                                {display.isAkashi20MinPhase &&
                                  display.finalMs &&
                                  display.finalMs > display.targetMs && (
                                    <div className="sub-note">
                                      全快 {formatClockHms(display.finalMs)}
                                    </div>
                                  )}
                              </>
                            )}
                          </td>
                          <td className={remClass}>{remText}</td>
                          <td>{statusNode}</td>
                          <td>
                            {t.kind === 'manual' && t.state === 'active' && (
                              <button
                                className="danger"
                                onClick={async () => {
                                  try {
                                    await cancelManualTimer(t.id.replace(/^manual:/, ''));
                                    showInfo(`手動予約「${t.name}」を取り消しました`);
                                    await reload();
                                  } catch (e) {
                                    showError(e);
                                  }
                                }}
                              >
                                取消
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card">
            <h3>手動タイマー予約</h3>
            <div className="row">
              <input
                placeholder="予約名（例: キラ付け / 任務更新）"
                value={manualName}
                onChange={(e) => setManualName(e.target.value)}
                style={{ minWidth: 240, flex: 1 }}
              />
              <input
                type="number"
                min={1}
                max={1440}
                value={manualMins}
                onChange={(e) => setManualMins(e.target.value)}
                style={{ width: 90 }}
              />
              <span>分後</span>
              <button
                className="primary"
                onClick={async () => {
                  const trimmed = manualName.trim();
                  if (!trimmed) {
                    showError('手動予約名を入力してください');
                    return;
                  }
                  const mins = Math.max(1, Number(manualMins) || 1);
                  try {
                    await createManualTimer(trimmed, Date.now() + mins * 60_000);
                    setManualName('');
                    showInfo(`手動予約「${trimmed}」（${mins}分後）を作成しました`);
                    await reload();
                  } catch (e) {
                    showError(e);
                  }
                }}
              >
                予約作成
              </button>
            </div>
          </div>
        </div>
      )}

      {/* タブ2: クラウド設定 */}
      {tab === 'cloud' && (
        <div className="stack">
          {!settings ? (
            <div className="card">
              <h3>クラウド通知設定</h3>
              <p className="muted">
                クラウドサーバーから設定をまだ同期できていません。接続設定とクラウドの状態を確認してください。
              </p>
            </div>
          ) : (
            <>
              <div className="card stack">
                <h3>通知タイミング・カテゴリ設定</h3>
                <div className="row">
                  <label className="row">
                    <span>通知オフセット（秒）:</span>
                    <input
                      type="number"
                      min={-3600}
                      max={3600}
                      value={offsetInput}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setOffsetInput(raw);
                        if (offsetTimerRef.current !== null) {
                          window.clearTimeout(offsetTimerRef.current);
                        }
                        offsetTimerRef.current = window.setTimeout(() => {
                          offsetTimerRef.current = null;
                          const trimmed = raw.trim();
                          if (!trimmed) return;
                          const val = Number(trimmed);
                          if (!Number.isInteger(val) || val < -3600 || val > 3600) return;
                          if (val === lastSavedOffsetRef.current) return;
                          lastSavedOffsetRef.current = val;
                          void patchCloudSettings({ offsetSec: val })
                            .then(() => {
                              showInfo(`通知オフセットを ${val}秒 に保存しました`);
                              return reload();
                            })
                            .catch((err) => showError(err));
                        }, 500);
                      }}
                      style={{ width: 100 }}
                    />
                  </label>
                  <span className="muted">（負の値で事前通知、正の値で事後通知 / -3600〜+3600・自動保存）</span>
                </div>

                <div className="divider" />

                <div>
                  <h4>通知カテゴリ別 ON / OFF</h4>
                  <div className="row">
                    {CATEGORY_ITEMS.map((cat) => (
                      <label key={cat.key} className="row" style={{ marginRight: 10 }}>
                        <input
                          type="checkbox"
                          checked={settings.categories[cat.key]}
                          onChange={async (e) => {
                            try {
                              await patchCloudSettings({
                                categories: { [cat.key]: e.target.checked },
                              });
                              await reload();
                            } catch (err) {
                              showError(err);
                            }
                          }}
                        />
                        {cat.label}
                      </label>
                    ))}
                  </div>
                </div>

                <div className="divider" />

                <div>
                  <h4>配信チャネル・プライバシー</h4>
                  <div className="row">
                    <label className="row">
                      <input
                        type="checkbox"
                        checked={settings.hideBuildName}
                        onChange={async (e) => {
                          try {
                            await patchCloudSettings({ hideBuildName: e.target.checked });
                            await reload();
                          } catch (err) {
                            showError(err);
                          }
                        }}
                      />
                      建造艦名を隠す
                    </label>
                    <label className="row">
                      <input
                        type="checkbox"
                        checked={settings.providers.discord}
                        onChange={async (e) => {
                          try {
                            await patchCloudSettings({ providers: { discord: e.target.checked } });
                            await reload();
                          } catch (err) {
                            showError(err);
                          }
                        }}
                      />
                      Discord
                    </label>
                    <label className="row">
                      <input
                        type="checkbox"
                        checked={settings.providers.telegram}
                        onChange={async (e) => {
                          try {
                            await patchCloudSettings({ providers: { telegram: e.target.checked } });
                            await reload();
                          } catch (err) {
                            showError(err);
                          }
                        }}
                      />
                      Telegram
                    </label>
                    <button
                      onClick={async () => {
                        try {
                          await testCloudNotify();
                          showInfo('クラウドテスト通知を送信しました');
                        } catch (e) {
                          showError(e);
                        }
                      }}
                    >
                      クラウドテスト通知送信
                    </button>
                  </div>
                </div>
              </div>

              <div className="card stack">
                <h3>疲労回復 目標 cond 設定</h3>
                <div className="row">
                  <span className="muted">標準目標（選択中）:</span>
                  <div className="row">
                    {fatiguePresetsList.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        className={fatigueTargetInput === preset ? 'primary' : ''}
                        onClick={async () => {
                          if (preset === fatigueTargetInput) return;
                          setFatigueTargetInput(preset);
                          try {
                            await patchCloudSettings({ calculation: { fatigueTarget: preset } });
                            showInfo(`標準目標 cond を ${preset} に保存しました`);
                            await reload();
                          } catch (e) {
                            showError(e);
                          }
                        }}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="row">
                  <label className="row">
                    <span>目標候補 (カンマ区切り・最大12件):</span>
                    <input
                      value={fatiguePresetsInput}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setFatiguePresetsInput(raw);
                        if (presetsTimerRef.current !== null) {
                          window.clearTimeout(presetsTimerRef.current);
                        }
                        presetsTimerRef.current = window.setTimeout(() => {
                          presetsTimerRef.current = null;
                          const rawParts = raw
                            .split(/[,、\s]+/)
                            .map((s) => s.trim())
                            .filter(Boolean);
                          if (rawParts.length === 0 || rawParts.length > 12) return;
                          const parsed: number[] = [];
                          for (const p of rawParts) {
                            const n = Number(p);
                            if (!Number.isInteger(n) || n < 0 || n > 54) return;
                            if (!parsed.includes(n)) parsed.push(n);
                          }
                          const key = parsed.join(',');
                          if (key === lastSavedPresetsRef.current) return;
                          lastSavedPresetsRef.current = key;
                          const nextTarget = parsed.includes(fatigueTargetInput)
                            ? fatigueTargetInput
                            : (parsed[0] ?? 49);
                          setFatiguePresetsList(parsed);
                          setFatigueTargetInput(nextTarget);
                          void patchCloudSettings({
                            calculation: { fatiguePresets: parsed, fatigueTarget: nextTarget },
                          })
                            .then(() => {
                              showInfo('目標候補を保存しました');
                              return reload();
                            })
                            .catch((err) => showError(err));
                        }, 500);
                      }}
                      style={{ width: 200 }}
                    />
                  </label>
                </div>

                <div className="row">
                  {(['1', '2', '3', '4'] as const).map((slotKey) => (
                    <label key={slotKey} className="row">
                      <span>第{slotKey}艦隊:</span>
                      <select
                        value={fleetTargetsInput[slotKey]}
                        onChange={async (e) => {
                          const raw = e.target.value;
                          setFleetTargetsInput((prev) => ({ ...prev, [slotKey]: raw }));
                          const nextVal = raw === '' ? null : Number(raw);
                          try {
                            await patchCloudSettings({
                              calculation: { fatigueTargets: { [slotKey]: nextVal } },
                            });
                            showInfo(`第${slotKey}艦隊の目標 cond を保存しました`);
                            await reload();
                          } catch (err) {
                            showError(err);
                          }
                        }}
                      >
                        <option value="">共通</option>
                        {fatiguePresetsList.map((preset) => (
                          <option key={preset} value={String(preset)}>
                            {preset}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* タブ3: ローカル・OS統合 */}
      {tab === 'local' && (
        <div className="stack">
          <div className="card stack">
            <h3>クラウド接続設定</h3>
            <div className="form-grid">
              <label htmlFor="conn-server-url">サーバー URL</label>
              <input
                id="conn-server-url"
                placeholder="https://kancolle-notify.example.workers.dev"
                value={connServerUrl}
                onChange={(e) => setConnServerUrl(e.target.value)}
              />

              <label htmlFor="conn-device-id">端末 ID (deviceId)</label>
              <input
                id="conn-device-id"
                placeholder="owner-bootstrap など"
                value={connDeviceId}
                onChange={(e) => setConnDeviceId(e.target.value)}
              />

              <label htmlFor="conn-device-token">認証トークン (deviceToken)</label>
              <div className="row">
                <input
                  id="conn-device-token"
                  type={showToken ? 'text' : 'password'}
                  placeholder="デバイストークン"
                  value={connDeviceToken}
                  onChange={(e) => setConnDeviceToken(e.target.value)}
                  style={{ flex: 1, minWidth: 220 }}
                />
                <button type="button" onClick={() => setShowToken((v) => !v)}>
                  {showToken ? '隠す' : '表示'}
                </button>
              </div>
            </div>

            <div className="row">
              <button
                className="primary"
                onClick={async () => {
                  try {
                    await updateConnectionConfig({
                      serverUrl: connServerUrl,
                      deviceId: connDeviceId,
                      deviceToken: connDeviceToken,
                    });
                    showInfo('接続設定を保存し、サーバーへ再接続を開始しました');
                    await reload();
                  } catch (e) {
                    showError(e);
                  }
                }}
              >
                保存して再接続
              </button>
            </div>
          </div>

          <div className="card stack">
            <h3>ローカル通知・音声・アセット管理</h3>
            <div className="row">
              <label className="row">
                <input
                  type="checkbox"
                  checked={state.config.localNotify.muted}
                  onChange={async (e) => {
                    try {
                      await updateLocalConfig({
                        ...state.config,
                        localNotify: { ...state.config.localNotify, muted: e.target.checked },
                      });
                      await reload();
                    } catch (err) {
                      showError(err);
                    }
                  }}
                />
                ローカル通知音を消音 (muted)
              </label>
              <label className="row">
                <input
                  type="checkbox"
                  checked={state.config.localNotify.appWindowMode}
                  onChange={async (e) => {
                    try {
                      await updateLocalConfig({
                        ...state.config,
                        localNotify: {
                          ...state.config.localNotify,
                          appWindowMode: e.target.checked,
                        },
                      });
                      await reload();
                    } catch (err) {
                      showError(err);
                    }
                  }}
                />
                独立ウィンドウモード (--app=)
              </label>
            </div>

            <div className="row">
              <label className="row">
                <span>テスト種別:</span>
                <select
                  value={testKind}
                  onChange={(e) => setTestKind(e.target.value as TestNotifyKind)}
                >
                  {TEST_KIND_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="primary"
                onClick={async () => {
                  try {
                    await testLocalNotify(testKind);
                    showInfo(`ローカル OS 通知テスト（${testKind}）を実行しました`);
                  } catch (e) {
                    showError(e);
                  }
                }}
              >
                🔔 ローカル OS 通知テスト
              </button>
              <button
                onClick={async () => {
                  try {
                    await testLocalSound(testKind);
                    showInfo(`通知音試聴（${testKind}）を再生しました`);
                  } catch (e) {
                    showError(e);
                  }
                }}
              >
                🔊 通知音のみ試聴
              </button>
            </div>

            <div className="row">
              <button
                onClick={async () => {
                  try {
                    const res = await openLocalDir('icons');
                    showInfo(`アイコンフォルダを開きました${res.path ? `: ${res.path}` : ''}`);
                  } catch (e) {
                    showError(e);
                  }
                }}
              >
                📁 アイコンフォルダを開く (icons/)
              </button>
              <button
                onClick={async () => {
                  try {
                    const res = await openLocalDir('sounds');
                    showInfo(`音声フォルダを開きました${res.path ? `: ${res.path}` : ''}`);
                  } catch (e) {
                    showError(e);
                  }
                }}
              >
                🎵 音声フォルダを開く (sounds/)
              </button>
            </div>
          </div>

          <div className="card stack">
            <h3>デーモン状態・OS 統合</h3>
            <div className="row">
              <span className="badge">
                動作モード: {state.daemon.mode === 'daemon' ? '常駐モード' : '一時起動モード'}
              </span>
              <span className="badge mono">PID: {state.daemon.pid}</span>
              <span className={`badge ${state.daemon.connected ? 'badge-ok' : 'badge-err'}`}>
                {state.daemon.connected ? 'クラウド接続中' : '未接続'}
              </span>
              <button
                className="danger"
                onClick={async () => {
                  if (!window.confirm('デーモンプロセスを停止しますか？')) {
                    return;
                  }
                  try {
                    await stopDaemon();
                    setDaemonStopped(true);
                    showInfo('デーモンの停止を要求しました');
                  } catch (e) {
                    showError(e);
                  }
                }}
              >
                ■ デーモン停止
              </button>
            </div>

            <div className="row">
              <button
                onClick={async () => {
                  try {
                    await setAutostart(!state.autostart.enabled);
                    await reload();
                  } catch (e) {
                    showError(e);
                  }
                }}
              >
                OS 自動起動: {state.autostart.enabled ? '有効（解除する）' : '無効（登録する）'}
              </button>
              {state.autostart.pathMismatch && (
                <button
                  onClick={async () => {
                    try {
                      await setAutostart(true);
                      await reload();
                    } catch (e) {
                      showError(e);
                    }
                  }}
                >
                  パス不一致を修復（再登録）
                </button>
              )}
              <button
                onClick={async () => {
                  try {
                    await setCustomAppid(!state.customAppid);
                    await reload();
                  } catch (e) {
                    showError(e);
                  }
                }}
              >
                Windows 通知名 (AUMID): {state.customAppid ? '登録済み（解除）' : '未登録（登録）'}
              </button>
            </div>
            {state.autostart.registeredPath && (
              <div className="sub-note mono">登録パス: {state.autostart.registeredPath}</div>
            )}
          </div>
        </div>
      )}

      {/* タブ4: 端末・診断・通知履歴 */}
      {tab === 'devices' && (
        <div className="stack">
          <div className="card stack">
            <div className="between">
              <h3>デーモン診断・エラー状態</h3>
              <button
                disabled={!state.daemon.connected || loadingDevices}
                onClick={() => void reloadDiagnosticsData()}
              >
                🔄 端末・履歴を更新
              </button>
            </div>

            <div className={`alert ${state.daemon.lastError ? 'alert-error' : ''}`}>
              <div>
                <strong>daemon.lastError:</strong>{' '}
                {state.daemon.lastError ? (
                  <span className="mono">{state.daemon.lastError}</span>
                ) : (
                  <span className="muted">エラーなし</span>
                )}
              </div>
              {cloudDiagError && (
                <div className="sub-note" style={{ color: '#fca5a5' }}>
                  クラウド照会エラー: {cloudDiagError}
                </div>
              )}
            </div>

            <div className="row">
              <span className="badge">
                クラウド診断モード:{' '}
                {state.daemon.snapshot?.diagnostics.enabled ? '有効' : '無効'}
              </span>
              {state.daemon.snapshot?.diagnostics.expiresAt && (
                <span className="muted">
                  期限: {formatDateTime(state.daemon.snapshot.diagnostics.expiresAt)}
                </span>
              )}
              <button
                disabled={!state.daemon.connected}
                onClick={async () => {
                  try {
                    await setDiagnostics(true, 1800);
                    showInfo('診断モードを 30 分間有効にしました');
                    await reload();
                  } catch (e) {
                    showError(e);
                  }
                }}
              >
                診断開始（30分）
              </button>
              <button
                disabled={!state.daemon.connected}
                onClick={async () => {
                  try {
                    await setDiagnostics(false);
                    showInfo('診断モードを停止しました');
                    await reload();
                  } catch (e) {
                    showError(e);
                  }
                }}
              >
                診断停止
              </button>
            </div>
          </div>

          <div className="card stack">
            <h3>診断ログ ({diagLogs.length})</h3>
            <div className="board-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ width: 155 }}>発生時刻</th>
                    <th style={{ width: 80 }}>種別</th>
                    <th style={{ width: 140 }}>カテゴリ</th>
                    <th>メッセージ</th>
                  </tr>
                </thead>
                <tbody>
                  {diagLogs.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="muted">
                        {state.daemon.connected
                          ? '診断ログはまだありません'
                          : 'クラウド未接続のため診断ログを取得できません'}
                      </td>
                    </tr>
                  ) : (
                    diagLogs.map((log) => (
                      <tr key={log.id}>
                        <td className="mono">{formatDateTime(log.createdAt)}</td>
                        <td>
                          <span className={`badge ${log.level === 'error' ? 'badge-err' : 'badge-info'}`}>
                            {log.level}
                          </span>
                        </td>
                        <td className="mono">{log.category}</td>
                        <td style={{ whiteSpace: 'pre-wrap' }}>{log.message}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card stack">
            <div className="between">
              <h3>登録端末一覧 ({devices.length})</h3>
              <div className="row">
                <button
                  className="primary"
                  disabled={!state.daemon.connected}
                  onClick={async () => {
                    try {
                      const res = await createInvite();
                      setInviteInfo(res);
                      showInfo(`招待コード「${res.code}」を発行しました`);
                    } catch (e) {
                      showError(e);
                    }
                  }}
                >
                  招待コード発行
                </button>
              </div>
            </div>

            {inviteInfo && (
              <div className="alert alert-info">
                <strong>招待コード:</strong> <span className="mono">{inviteInfo.code}</span>{' '}
                <span className="muted">（有効期限: {formatDateTime(inviteInfo.expiresAt)}）</span>
              </div>
            )}

            <div className="board-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>端末名</th>
                    <th>端末 ID</th>
                    <th>登録日時</th>
                    <th>最終通信</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {devices.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="muted">
                        {state.daemon.connected
                          ? '登録端末データがありません'
                          : 'クラウド未接続のため端末一覧を取得できません'}
                      </td>
                    </tr>
                  ) : (
                    devices.map((dev) => {
                      const isSelf =
                        Boolean(state.config.deviceId) && dev.deviceId === state.config.deviceId;
                      return (
                        <tr key={dev.deviceId}>
                          <td>
                            <span>{dev.deviceName}</span>{' '}
                            {isSelf && <span className="badge badge-info">この端末</span>}
                          </td>
                          <td className="mono">{dev.deviceId}</td>
                          <td className="mono">{formatDateTime(dev.createdAt)}</td>
                          <td className="mono">{formatDateTime(dev.lastSeenAt)}</td>
                          <td>
                            <button
                              className="danger"
                              onClick={async () => {
                                const msg = isSelf
                                  ? `現在の端末「${dev.deviceName}」(${dev.deviceId}) を失効させますか？再登録が必要になります。`
                                  : `端末「${dev.deviceName}」(${dev.deviceId}) を失効させますか？`;
                                if (!window.confirm(msg)) {
                                  return;
                                }
                                try {
                                  await revokeDevice(dev.deviceId);
                                  showInfo(`端末「${dev.deviceName}」を失効させました`);
                                  await reloadDiagnosticsData();
                                } catch (e) {
                                  showError(e);
                                }
                              }}
                            >
                              失効
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card stack">
            <h3>通知履歴 ({sortedHistory.length})</h3>
            <div className="board-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ width: 155 }}>発生時刻</th>
                    <th style={{ width: 96 }}>種別</th>
                    <th style={{ width: 180 }}>タイトル</th>
                    <th>内容</th>
                    <th style={{ width: 140 }}>配信チャネル</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedHistory.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="muted">
                        {state.daemon.connected
                          ? '通知履歴はまだありません'
                          : 'クラウド未接続のため通知履歴を取得できません'}
                      </td>
                    </tr>
                  ) : (
                    sortedHistory.map((h) => {
                      const meta = KIND_META[h.kind];
                      return (
                        <tr key={h.id}>
                          <td className="mono">{formatDateTime(h.occurredAt)}</td>
                          <td>
                            <span className={`kind-pill ${meta.className}`}>{meta.label}</span>
                          </td>
                          <td>{h.title}</td>
                          <td style={{ whiteSpace: 'pre-wrap' }}>{h.body}</td>
                          <td>
                            <div className="row">
                              {h.channels.map((ch) => (
                                <span key={ch} className="badge">
                                  {ch}
                                </span>
                              ))}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
