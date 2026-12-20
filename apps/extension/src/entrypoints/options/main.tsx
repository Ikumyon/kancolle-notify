import React, { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import type { Settings } from '@kancolle-notify/contract';
import type { FdiSettings } from '../../core/types.ts';
import { formatJstDateTime } from '../../ui/format.ts';
import { sendBgMessage, useExtensionView } from '../../ui/hooks.ts';
import '../../ui/styles.css';

type CategoryKey = keyof Settings['categories'];
type ProviderKey = keyof Settings['providers'];

const CATEGORY_ITEMS: Array<{ key: CategoryKey; label: string }> = [
  { key: 'expedition', label: '遠征' },
  { key: 'repair', label: '入渠' },
  { key: 'build', label: '建造' },
  { key: 'akashi', label: '泊地修理' },
  { key: 'fatigue', label: '疲労回復' },
];

const PROVIDER_ITEMS: Array<{ key: ProviderKey; label: string }> = [
  { key: 'discord', label: 'Discord' },
  { key: 'telegram', label: 'Telegram' },
];

function useSectionOperation() {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; isError: boolean } | null>(null);

  async function run(action: () => Promise<void>, successMessage: string) {
    setBusy(true);
    setFeedback(null);
    try {
      await action();
      setFeedback({ text: successMessage, isError: false });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFeedback({ text: `エラー: ${msg}`, isError: true });
    } finally {
      setBusy(false);
    }
  }

  return { busy, feedback, run };
}

function SectionFeedback({ feedback }: { feedback: { text: string; isError: boolean } | null }) {
  if (!feedback) return null;
  return (
    <div
      className={`section-feedback ${feedback.isError ? 'is-error' : 'is-success'}`}
      role={feedback.isError ? 'alert' : 'status'}
    >
      {feedback.text}
    </div>
  );
}

function OptionsApp() {
  const { snapshot, refresh } = useExtensionView();
  const initializedRef = useRef(false);

  // 接続設定フォーム
  const [serverUrl, setServerUrl] = useState('');
  const [deviceToken, setDeviceToken] = useState('');
  const [inviteInfo, setInviteInfo] = useState<{ code: string; expiresAt: number } | null>(null);

  // ローカル回復計算設定フォーム
  const [fatigueTarget, setFatigueTarget] = useState(49);
  const [fatiguePresets, setFatiguePresets] = useState('40, 49, 53');
  const [presetList, setPresetList] = useState<number[]>([40, 49, 53]);
  const presetsTimerRef = useRef<number | null>(null);
  const offsetTimerRef = useRef<number | null>(null);
  const lastSavedOffsetRef = useRef<number>(0);
  const lastSavedPresetsRef = useRef<string>('40,49,53');

  // FDI 設定フォーム
  const [fdiForm, setFdiForm] = useState<FdiSettings>({
    enabled: true,
    guardAnchorageRepair: true,
    guardFatigue: true,
    manualLockedFleets: [],
  });

  // 中央通知設定フォーム
  const [offsetSec, setOffsetSec] = useState('0');
  const [hideBuildName, setHideBuildName] = useState(true);
  const [providers, setProviders] = useState<Settings['providers']>({
    discord: false,
    telegram: false,
  });
  const [categories, setCategories] = useState<Settings['categories']>({
    expedition: true,
    repair: true,
    build: true,
    akashi: true,
    fatigue: true,
  });

  // 手動予約フォーム
  const [manualName, setManualName] = useState('');
  const [manualMode, setManualMode] = useState<'minutes' | 'absolute'>('minutes');
  const [manualMinutes, setManualMinutes] = useState('30');
  const [manualAbsolute, setManualAbsolute] = useState('');
  const pendingManualRef = useRef<{ key: string; requestId: string } | null>(null);

  const connOp = useSectionOperation();
  const calcOp = useSectionOperation();
  const fdiOp = useSectionOperation();
  const notifOp = useSectionOperation();
  const manualOp = useSectionOperation();

  function syncNotificationForm(settings: Settings) {
    setOffsetSec(String(settings.offsetSec));
    lastSavedOffsetRef.current = settings.offsetSec;
    setHideBuildName(settings.hideBuildName);
    setProviders({ ...settings.providers });
    setCategories({ ...settings.categories });
  }

  function syncCalculationForm(calc: Settings['calculation']) {
    setFatigueTarget(calc.fatigueTarget);
    setPresetList(calc.fatiguePresets);
    setFatiguePresets(calc.fatiguePresets.join(', '));
    lastSavedPresetsRef.current = calc.fatiguePresets.join(',');
  }

  // snapshot 更新のたびに編集中フォームがリセットされないよう初回のみ初期化
  useEffect(() => {
    if (!snapshot || initializedRef.current) return;
    initializedRef.current = true;
    setServerUrl(snapshot.serverUrl);
    syncCalculationForm(snapshot.cloudSettings.calculation);
    setFdiForm(snapshot.fdiSettings);
    syncNotificationForm(snapshot.cloudSettings);
  }, [snapshot]);

  useEffect(() => {
    return () => {
      if (presetsTimerRef.current !== null) window.clearTimeout(presetsTimerRef.current);
      if (offsetTimerRef.current !== null) window.clearTimeout(offsetTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (location.hash === '#reservations') {
      document.getElementById('reservations')?.scrollIntoView();
    }
  }, [snapshot !== null]);

  if (!snapshot) {
    return <div className="page">読み込み中...</div>;
  }

  async function handleSaveConnection(e: FormEvent) {
    e.preventDefault();
    await connOp.run(async () => {
      const res = await sendBgMessage({
        type: 'configure-server',
        serverUrl,
        deviceToken,
      });
      if (!res.ok) throw new Error(res.error ?? '接続設定の保存に失敗しました');
      const settingsRes = await sendBgMessage<{ ok: boolean; data?: Settings }>({
        type: 'refresh-cloud-settings',
      });
      if (settingsRes.ok && settingsRes.data) {
        syncNotificationForm(settingsRes.data);
        syncCalculationForm(settingsRes.data.calculation);
      }
      refresh();
    }, '接続設定を保存しました');
  }

  async function handleNotifyTest() {
    await connOp.run(async () => {
      const res = await sendBgMessage({ type: 'notify-test', provider: 'all' });
      if (!res.ok) throw new Error(res.error ?? 'テスト通知の送信に失敗しました');
    }, 'テスト通知を送信しました');
  }

  async function handleCreateInvite() {
    await connOp.run(async () => {
      const res = await sendBgMessage<{
        ok: boolean;
        error?: string;
        data?: { code: string; expiresAt: number };
      }>({ type: 'create-invite' });
      if (!res.ok || !res.data) throw new Error(res.error ?? '招待コードの発行に失敗しました');
      setInviteInfo(res.data);
    }, '招待コードを発行しました');
  }

  async function saveCalculationPatch(
    patch: { fatigueTarget?: number; fatiguePresets?: number[] },
    successMessage: string,
  ) {
    await calcOp.run(async () => {
      const res = await sendBgMessage<{ ok: boolean; error?: string; data?: Settings }>({
        type: 'patch-cloud-settings',
        patch: { calculation: patch },
      });
      if (!res.ok) throw new Error(res.error ?? '回復計算設定の保存に失敗しました');
      if (res.data) {
        syncCalculationForm(res.data.calculation);
      }
      refresh();
    }, successMessage);
  }

  function handlePresetsChange(rawValue: string) {
    setFatiguePresets(rawValue);
    if (presetsTimerRef.current !== null) {
      window.clearTimeout(presetsTimerRef.current);
    }
    presetsTimerRef.current = window.setTimeout(() => {
      presetsTimerRef.current = null;
      const rawParts = rawValue
        .split(/[,、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (rawParts.length === 0 || rawParts.length > 12) return;
      const parsedPresets: number[] = [];
      for (const part of rawParts) {
        const n = Number(part);
        if (!Number.isInteger(n) || n < 0 || n > 54) return;
        if (!parsedPresets.includes(n)) parsedPresets.push(n);
      }
      const key = parsedPresets.join(',');
      if (key === lastSavedPresetsRef.current) return;
      lastSavedPresetsRef.current = key;
      const nextTarget = parsedPresets.includes(fatigueTarget)
        ? fatigueTarget
        : (parsedPresets[0] ?? 49);
      setPresetList(parsedPresets);
      setFatigueTarget(nextTarget);
      void saveCalculationPatch(
        { fatiguePresets: parsedPresets, fatigueTarget: nextTarget },
        '目標候補を保存しました',
      );
    }, 500);
  }

  function handleSelectFatigueTarget(targetNum: number) {
    if (targetNum === fatigueTarget) return;
    setFatigueTarget(targetNum);
    void saveCalculationPatch({ fatigueTarget: targetNum }, `目標 cond を ${targetNum} に保存しました`);
  }

  async function handleFdiToggle(patch: Partial<FdiSettings>) {
    const next = { ...fdiForm, ...patch };
    setFdiForm(next);
    await fdiOp.run(async () => {
      const res = await sendBgMessage({ type: 'fdi-settings', patch });
      if (!res.ok) throw new Error(res.error ?? 'FDI設定の保存に失敗しました');
      refresh();
    }, 'FDI設定を保存しました');
  }

  async function handleRefreshCloudSettings() {
    await notifOp.run(async () => {
      const res = await sendBgMessage<{ ok: boolean; error?: string; data?: Settings }>({
        type: 'refresh-cloud-settings',
      });
      if (!res.ok || !res.data) throw new Error(res.error ?? '中央設定の再取得に失敗しました');
      syncNotificationForm(res.data);
      syncCalculationForm(res.data.calculation);
      refresh();
    }, '中央サーバーから通知設定を再取得しました');
  }

  async function saveNotificationPatch(
    patch: Parameters<typeof sendBgMessage>[0] extends never
      ? never
      : {
          offsetSec?: number;
          hideBuildName?: boolean;
          providers?: Settings['providers'];
          categories?: Settings['categories'];
        },
    successMessage: string,
  ) {
    await notifOp.run(async () => {
      const res = await sendBgMessage<{ ok: boolean; error?: string; data?: Settings }>({
        type: 'patch-cloud-settings',
        patch,
      });
      if (!res.ok) throw new Error(res.error ?? '通知設定の保存に失敗しました');
      if (res.data) syncNotificationForm(res.data);
      refresh();
    }, successMessage);
  }

  function handleOffsetChange(rawValue: string) {
    setOffsetSec(rawValue);
    if (offsetTimerRef.current !== null) {
      window.clearTimeout(offsetTimerRef.current);
    }
    offsetTimerRef.current = window.setTimeout(() => {
      offsetTimerRef.current = null;
      const trimmed = rawValue.trim();
      if (!trimmed) return;
      const offsetNum = Number(trimmed);
      if (!Number.isInteger(offsetNum) || offsetNum < -3600 || offsetNum > 3600) {
        return;
      }
      if (offsetNum === lastSavedOffsetRef.current) return;
      lastSavedOffsetRef.current = offsetNum;
      void saveNotificationPatch({ offsetSec: offsetNum }, `通知オフセット（${offsetNum}秒）を保存しました`);
    }, 500);
  }

  async function handleCreateManual(e: FormEvent) {
    e.preventDefault();
    await manualOp.run(async () => {
      const trimmedName = manualName.trim();
      if (!trimmedName) {
        throw new Error('予約名を入力してください');
      }

      let endAt: number;
      if (manualMode === 'minutes') {
        const mins = Number(manualMinutes);
        if (!Number.isInteger(mins) || mins < 1 || mins > 525600) {
          throw new Error('指定分数は 1〜525600 の整数で入力してください');
        }
        endAt = Date.now() + mins * 60_000;
      } else {
        if (!manualAbsolute) {
          throw new Error('日時（日本時間）を入力してください');
        }
        const normalized = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(manualAbsolute)
          ? `${manualAbsolute}:00`
          : manualAbsolute;
        endAt = Date.parse(`${normalized}+09:00`);
        if (!Number.isFinite(endAt)) {
          throw new Error('有効な日時（日本時間）を入力してください');
        }
        if (endAt <= Date.now()) {
          throw new Error('現在時刻より後の日時を指定してください');
        }
      }

      const key = JSON.stringify({
        name: trimmedName,
        mode: manualMode,
        value: manualMode === 'minutes' ? manualMinutes : manualAbsolute,
      });
      if (pendingManualRef.current?.key !== key) {
        pendingManualRef.current = { key, requestId: crypto.randomUUID() };
      }

      const res = await sendBgMessage({
        type: 'manual-create',
        requestId: pendingManualRef.current.requestId,
        name: trimmedName,
        endAt,
      });
      if (!res.ok) throw new Error(res.error ?? '手動予約の作成に失敗しました');

      pendingManualRef.current = null;
      setManualName('');
      if (manualMode === 'absolute') setManualAbsolute('');
      refresh();
    }, '手動予約を作成しました');
  }

  return (
    <div className="page" style={{ maxWidth: 820, margin: '0 auto' }}>
      <header className="between">
        <h2 style={{ margin: 0 }}>艦これ 終了予定通知 設定</h2>
        <nav className="row" aria-label="関連画面">
          <a href="devtools-panel.html" target="_blank" rel="noreferrer">
            観測・送信パネル
          </a>
          <a href="#reservations">手動予約</a>
        </nav>
      </header>

      <section className="card">
        <h3 style={{ marginTop: 0 }}>中央サーバー接続</h3>
        <form onSubmit={(e) => void handleSaveConnection(e)}>
          <fieldset className="options-fieldset" disabled={connOp.busy}>
            <div className="row">
              <input
                style={{ flex: 1, minWidth: 220 }}
                type="url"
                required
                placeholder="https://kancolle-notify.example.workers.dev"
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
              />
              <input
                style={{ flex: 1, minWidth: 180 }}
                type="password"
                required
                minLength={32}
                maxLength={200}
                autoComplete="off"
                placeholder="デバイストークン"
                value={deviceToken}
                onChange={(e) => setDeviceToken(e.target.value)}
              />
              <button type="submit" className="active">
                {connOp.busy ? '処理中...' : '保存して接続'}
              </button>
            </div>
            <div className="row">
              <button
                type="button"
                disabled={!snapshot.connected || connOp.busy}
                onClick={() => void handleNotifyTest()}
              >
                通知テスト送信
              </button>
              <button
                type="button"
                disabled={!snapshot.connected || connOp.busy}
                onClick={() => void handleCreateInvite()}
              >
                招待コードを発行
              </button>
              {inviteInfo && (
                <span className="badge badge-ok">
                  招待コード: {inviteInfo.code}（期限: {formatJstDateTime(inviteInfo.expiresAt)}）
                </span>
              )}
            </div>
          </fieldset>
        </form>
        <SectionFeedback feedback={connOp.feedback} />
      </section>

      <section className="card">
        <div className="between" style={{ marginBottom: 8 }}>
          <h3 style={{ margin: 0 }}>回復計算設定</h3>
          {!snapshot.connected && <span className="badge badge-warn">未接続（ローカルのみ）</span>}
        </div>
        <div className="options-fieldset">
          <div className="row">
            <span className="muted" style={{ fontWeight: 600 }}>
              目標 cond（選択中）:
            </span>
            <div className="row">
              {presetList.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={fatigueTarget === preset ? 'active' : ''}
                  onClick={() => handleSelectFatigueTarget(preset)}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>
          <div className="row">
            <label>
              目標候補（カンマ区切り・最大12件）:
              <input
                value={fatiguePresets}
                onChange={(e) => handlePresetsChange(e.target.value)}
                style={{ width: 200, marginLeft: 6 }}
              />
            </label>
          </div>
        </div>
        <SectionFeedback feedback={calcOp.feedback} />
      </section>

      <section className="card">
        <h3 style={{ marginTop: 0 }}>FDI（進発安全機構）</h3>
        <div className="options-fieldset">
          <div className="row">
            <label className="row">
              <input
                type="checkbox"
                checked={fdiForm.enabled}
                onChange={(e) => void handleFdiToggle({ enabled: e.target.checked })}
              />
              FDI インターロックを有効にする
            </label>
            <label className="row">
              <input
                type="checkbox"
                checked={fdiForm.guardAnchorageRepair}
                onChange={(e) =>
                  void handleFdiToggle({ guardAnchorageRepair: e.target.checked })
                }
              />
              泊地修理中の艦隊を保護する
            </label>
            <label className="row">
              <input
                type="checkbox"
                checked={fdiForm.guardFatigue}
                onChange={(e) => void handleFdiToggle({ guardFatigue: e.target.checked })}
              />
              疲労抜き中の艦隊を保護する
            </label>
          </div>
        </div>
        <SectionFeedback feedback={fdiOp.feedback} />
      </section>

      <section className="card">
        <div className="between" style={{ marginBottom: 8 }}>
          <h3 style={{ margin: 0 }}>中央通知設定</h3>
          <button
            type="button"
            disabled={!snapshot.connected || notifOp.busy}
            onClick={() => void handleRefreshCloudSettings()}
          >
            中央から再取得
          </button>
        </div>
        <fieldset className="options-fieldset" disabled={!snapshot.connected}>
          <div className="row">
            <label>
              通知オフセット（秒）:
              <input
                type="number"
                min={-3600}
                max={3600}
                value={offsetSec}
                onChange={(e) => handleOffsetChange(e.target.value)}
                style={{ width: 92, marginLeft: 6 }}
              />
            </label>
            <label className="row">
              <input
                type="checkbox"
                checked={hideBuildName}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setHideBuildName(checked);
                  void saveNotificationPatch({ hideBuildName: checked }, '建造艦名マスクを保存しました');
                }}
              />
              建造艦名を隠す
            </label>
          </div>

          <div className="options-group">
            <span className="muted" style={{ fontWeight: 600 }}>
              通知先:
            </span>
            <div className="row">
              {PROVIDER_ITEMS.map(({ key, label }) => (
                <label key={key} className="row">
                  <input
                    type="checkbox"
                    checked={providers[key]}
                    onChange={(e) => {
                      const next = { ...providers, [key]: e.target.checked };
                      setProviders(next);
                      void saveNotificationPatch(
                        { providers: next },
                        `${label} 通知設定を保存しました`,
                      );
                    }}
                  />
                  {label}
                </label>
              ))}
            </div>
          </div>

          <div className="options-group">
            <span className="muted" style={{ fontWeight: 600 }}>
              通知カテゴリ:
            </span>
            <div className="row">
              {CATEGORY_ITEMS.map(({ key, label }) => (
                <label key={key} className="row">
                  <input
                    type="checkbox"
                    checked={categories[key]}
                    onChange={(e) => {
                      const next = { ...categories, [key]: e.target.checked };
                      setCategories(next);
                      void saveNotificationPatch(
                        { categories: next },
                        `${label} の通知設定を保存しました`,
                      );
                    }}
                  />
                  {label}
                </label>
              ))}
            </div>
          </div>
        </fieldset>
        {!snapshot.connected && (
          <div className="muted" style={{ marginTop: 6 }}>
            中央サーバーへ接続すると通知設定を変更できます。
          </div>
        )}
        <SectionFeedback feedback={notifOp.feedback} />
      </section>

      <section id="reservations" className="card">
        <div className="between" style={{ marginBottom: 8 }}>
          <h3 style={{ margin: 0 }}>手動予約</h3>
          <button
            type="button"
            disabled={!snapshot.connected || manualOp.busy}
            onClick={() =>
              void manualOp.run(async () => {
                const res = await sendBgMessage({ type: 'manual-list' });
                if (!res.ok) throw new Error(res.error ?? '一覧の取得に失敗しました');
                refresh();
              }, '予約一覧を更新しました')
            }
          >
            一覧を更新
          </button>
        </div>

        <form onSubmit={(e) => void handleCreateManual(e)}>
          <fieldset className="options-fieldset" disabled={!snapshot.connected || manualOp.busy}>
            <div className="row">
              <input
                placeholder="予約名（最大80文字）"
                maxLength={80}
                required
                value={manualName}
                onChange={(e) => setManualName(e.target.value)}
                style={{ flex: 1, minWidth: 200 }}
              />
              <select
                value={manualMode}
                onChange={(e) =>
                  setManualMode(e.target.value === 'absolute' ? 'absolute' : 'minutes')
                }
              >
                <option value="minutes">何分後</option>
                <option value="absolute">日時指定（JST）</option>
              </select>
              {manualMode === 'minutes' ? (
                <label className="row">
                  <input
                    type="number"
                    min={1}
                    max={525600}
                    required
                    value={manualMinutes}
                    onChange={(e) => setManualMinutes(e.target.value)}
                    style={{ width: 90 }}
                  />
                  <span>分後</span>
                </label>
              ) : (
                <label className="row">
                  <input
                    type="datetime-local"
                    step={1}
                    required
                    value={manualAbsolute}
                    onChange={(e) => setManualAbsolute(e.target.value)}
                  />
                  <span className="muted">JST</span>
                </label>
              )}
              <button type="submit" className="active" disabled={!manualName.trim()}>
                {manualOp.busy ? '作成中...' : '予約作成'}
              </button>
            </div>
          </fieldset>
        </form>

        <SectionFeedback feedback={manualOp.feedback} />

        <div style={{ marginTop: 8 }}>
          {snapshot.manualTimers.length === 0 ? (
            <div className="muted">手動予約はありません</div>
          ) : (
            snapshot.manualTimers.map((m) => (
              <div
                key={m.id}
                className="between"
                style={{ padding: '5px 0', borderTop: '1px solid var(--border)' }}
              >
                <span>
                  {m.name} ({m.state}) {m.endAt ? formatJstDateTime(m.endAt) : ''}
                </span>
                {m.state === 'active' && (
                  <button
                    type="button"
                    disabled={!snapshot.connected || manualOp.busy}
                    onClick={() =>
                      void manualOp.run(async () => {
                        const res = await sendBgMessage({
                          type: 'manual-cancel',
                          id: m.id.replace(/^manual:/, ''),
                        });
                        if (!res.ok) throw new Error(res.error ?? '取消に失敗しました');
                        refresh();
                      }, '予約を取り消しました')
                    }
                  >
                    取消
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<OptionsApp />);
