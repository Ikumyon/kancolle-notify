import { dequal } from 'dequal/lite';
import React, { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { MAX_FATIGUE_TARGET, type Settings, type SettingsPatch } from '@kancolle-notify/contract';
import type { FdiSettings } from '../../core/types.ts';
import { formatJstDateTime } from '../../ui/format.ts';
import { sendBgMessage, useExtensionView } from '../../ui/hooks.ts';
import './options.css';

const sections = [
  ['recovery', '疲労回復・母港給糧', 'M3 12h4l3-8 4 16 3-8h4'],
  ['safety', '進発安全機構', 'M12 3 4 6v5q0 7 8 11 8-4 8-11V6z M8 12l3 3 5-6'],
  ['notifications', '通知設定', 'M5 10a7 7 0 0 1 14 0v4l2 3H3l2-3z M10 20q2 2 4 0'],
  ['reservations', '手動予約', 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l3 2'],
  ['connection', 'サーバー接続', 'M3 4h18v6H3z M3 14h18v6H3z M6 7h1 M6 17h1'],
] as const;

function Navigation() {
  const [current, setCurrent] = useState('recovery');
  useEffect(() => {
    const update = () => {
      const atBottom = window.scrollY > 0 &&
        window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
      let active = 'recovery';
      for (const [id] of sections) {
        const section = document.getElementById(id);
        if (section && section.getBoundingClientRect().top <= 72) active = id;
      }
      const target = document.getElementById(location.hash.slice(1));
      if (atBottom) {
        active = target && target.getBoundingClientRect().top >= 0 ? target.id : 'connection';
      }
      setCurrent(active);
    };
    document.getElementById(location.hash.slice(1))?.scrollIntoView();
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('hashchange', update);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('hashchange', update);
    };
  }, []);
  return (
    <nav aria-label="設定項目">
      {sections.map(([id, label, path]) => (
        <a key={id} href={'#' + id} aria-current={current === id ? 'location' : undefined}>
          <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
            <path d={path} />
          </svg>
          {label}
        </a>
      ))}
    </nav>
  );
}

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
  const { snapshot } = useExtensionView('settings');
  const previous = useRef<typeof snapshot>(null);

  // 接続設定フォーム
  const [serverUrl, setServerUrl] = useState('');
  const [deviceToken, setDeviceToken] = useState('');
  const [inviteInfo, setInviteInfo] = useState<{ code: string; expiresAt: number } | null>(null);

  // ローカル回復計算設定フォーム
  const [fatigueTarget, setFatigueTarget] = useState(49);
  const [nosakiTarget, setNosakiTarget] = useState<number>();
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

  // 通知設定フォーム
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
    setNosakiTarget(calc.nosakiTarget);
    setPresetList(calc.fatiguePresets);
    setFatiguePresets(calc.fatiguePresets.join(', '));
    lastSavedPresetsRef.current = calc.fatiguePresets.join(',');
  }

  // snapshot 更新のたびに編集中フォームがリセットされないよう初回のみ初期化
  useEffect(() => {
    if (!snapshot) return;
    if (previous.current?.serverUrl !== snapshot.serverUrl) setServerUrl(snapshot.serverUrl);
    if (!dequal(previous.current?.cloudSettings, snapshot.cloudSettings)) {
      syncCalculationForm(snapshot.cloudSettings.calculation);
      syncNotificationForm(snapshot.cloudSettings);
    }
    if (!dequal(previous.current?.fdiSettings, snapshot.fdiSettings)) setFdiForm(snapshot.fdiSettings);
    previous.current = snapshot;
  }, [snapshot]);

  useEffect(() => {
    return () => {
      if (presetsTimerRef.current !== null) window.clearTimeout(presetsTimerRef.current);
      if (offsetTimerRef.current !== null) window.clearTimeout(offsetTimerRef.current);
    };
  }, []);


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
      setDeviceToken('');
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
    patch: NonNullable<SettingsPatch['calculation']>,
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
        if (!Number.isInteger(n) || n < 0 || n > MAX_FATIGUE_TARGET) return;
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
        {
          fatiguePresets: parsedPresets,
          fatigueTarget: nextTarget,
          ...(nosakiTarget !== undefined && !parsedPresets.includes(nosakiTarget) ? { nosakiTarget: null } : {}),
        },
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

    }, 'FDI設定を保存しました');
  }

  async function saveNotificationPatch(
    patch: SettingsPatch,
    successMessage: string,
  ) {
    await notifOp.run(async () => {
      const res = await sendBgMessage<{ ok: boolean; error?: string; data?: Settings }>({
        type: 'patch-cloud-settings',
        patch,
      });
      if (!res.ok) throw new Error(res.error ?? '通知設定の保存に失敗しました');
      if (res.data) syncNotificationForm(res.data);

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

    }, '手動予約を作成しました');
  }

  return (
    <div className="settings">
      <header>
        <div className="brand">
          <img src="/icons/icon-48.png" width="32" height="32" alt="" />
          艦これ通知
        </div>
        <span className={snapshot.connected ? 'online' : 'offline'}>
          {snapshot.connected ? '接続設定済み' : '未接続'}
        </span>
        <a href="devtools-panel.html" target="_blank" rel="noreferrer">観測・送信パネル ↗</a>
      </header>
      <div className="layout">
        <aside>
          <h1>設定</h1>
          <Navigation />
          {!snapshot.connected && <a className="connect" href="#connection">サーバーを設定する</a>}
        </aside>
        <main>
          <section id="recovery">
            <h2>疲労回復・母港給糧</h2>
            <p>{snapshot.connected ? '目標Condを変更すると自動で保存します。' : '未接続の間は、この端末に保存します。'}</p>
            <div className="setting">
              <div><strong>通常の目標Cond</strong><small>艦隊ごとの指定がない場合に使います。</small></div>
              <div className="presets" role="group" aria-label="通常の目標Cond">
                {presetList.map((preset) => (
                  <button key={preset} type="button" disabled={calcOp.busy}
                    aria-pressed={fatigueTarget === preset}
                    onClick={() => handleSelectFatigueTarget(preset)}>
                    {preset}
                  </button>
                ))}
              </div>
            </div>
            <div className="setting">
              <span><strong>野埼配置時の目標Cond</strong>
                <small>野埼・野埼改を旗艦か2番艦に置くと適用し、<br />外すと元の目標に戻ります。</small>
              </span>
              <div className="presets" role="group" aria-label="野埼配置時の目標Cond">
                {presetList.map((preset) => (
                  <button key={preset} type="button" disabled={calcOp.busy}
                    aria-pressed={preset === (nosakiTarget ?? fatigueTarget)}
                    onClick={() => void saveCalculationPatch(
                      { nosakiTarget: preset }, '野埼の標準目標を保存しました',
                    )}>
                    {preset}
                  </button>
                ))}
              </div>
            </div>
            <label className="setting">
              <span><strong>ポップアップの目標候補</strong>
                <small>0～54の整数をカンマ区切りで最大12件。0で通知を停止します。</small>
              </span>
              <input value={fatiguePresets} onChange={(e) => handlePresetsChange(e.target.value)} />
            </label>
            <SectionFeedback feedback={calcOp.feedback} />
          </section>

          <section id="safety">
            <h2>進発安全機構（FDI）</h2>
            <div className="options-fieldset">
              <div className="row">
                <label className="row">
                  <input
                    type="checkbox"
                    checked={fdiForm.enabled}
                    onChange={(e) => void handleFdiToggle({ enabled: e.target.checked })}
                  />
                  進発ロックを有効にする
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

          <section id="notifications">
            <div className="between">
              <h2>通知設定</h2>
              {snapshot.connected && <small>{snapshot.initialized ? '前回同期時の設定' : 'サーバー未確認'}</small>}
            </div>
            <fieldset className="options-fieldset" disabled={!snapshot.connected}>
              <div className="row">
                <label>
                  <span>通知オフセット（秒）<small>遠征・入渠のみ。−300で5分前に通知します。</small></span>
                  <input
                    type="number"
                    min={-3600}
                    max={3600}
                    value={offsetSec}
                    onChange={(e) => handleOffsetChange(e.target.value)}
                    aria-label="通知オフセット（秒）"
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
                <span className="group-label">
                  通知先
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
                            { providers: { [key]: next[key] } },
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
                <span className="group-label">
                  通知カテゴリ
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
                            { categories: { [key]: next[key] } },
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

          <section id="reservations">
            <div className="between">
              <h2>手動予約</h2>
              <button
                type="button"
                disabled={!snapshot.connected || manualOp.busy}
                onClick={() =>
                  void manualOp.run(async () => {
                    const res = await sendBgMessage({ type: 'manual-list' });
                    if (!res.ok) throw new Error(res.error ?? '一覧の取得に失敗しました');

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
                    aria-label="予約名" placeholder="予約名（最大80文字）"
                    maxLength={80}
                    required
                    value={manualName}
                    onChange={(e) => setManualName(e.target.value)}
                    style={{ flex: 1, minWidth: 200 }}
                  />
                  <select
                    aria-label="予約方法" value={manualMode}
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
                      {m.name} <small>{m.endAt ? formatJstDateTime(m.endAt) : ''}　{m.state === 'active' ? '予約中' : m.state === 'cancelled' ? '取消済み' : '終了'}</small>
                    </span>
                    {m.state === 'active' && (
                      <button
                        type="button"
                        disabled={!snapshot.connected || manualOp.busy}
                        onClick={() =>
                          void manualOp.run(async () => {
                            const res = await sendBgMessage({
                              type: 'manual-cancel',
                              id: m.id,
                            });
                            if (!res.ok) throw new Error(res.error ?? '取消に失敗しました');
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

          <section id="connection">
            <h2>サーバー接続</h2>
            <form onSubmit={(e) => void handleSaveConnection(e)}>
              <fieldset className="options-fieldset" disabled={connOp.busy}>
                <div className="connection-fields">
                  <label>サーバーURL<input
                    type="url"
                    required
                    placeholder="https://kancolle-notify.example.workers.dev"
                    value={serverUrl}
                    onChange={(e) => setServerUrl(e.target.value)}
                  /></label>
                  <label>デバイストークン<input
                    type="password"
                    required
                    minLength={32}
                    maxLength={200}
                    autoComplete="off"
                    placeholder="デバイストークン"
                    value={deviceToken}
                    onChange={(e) => setDeviceToken(e.target.value)}
                  /></label>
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
                      招待コード　 {inviteInfo.code}（期限: {formatJstDateTime(inviteInfo.expiresAt)}）
                    </span>
                  )}
                </div>
              </fieldset>
            </form>
            {snapshot.syncError && <p role="alert">{snapshot.syncError}</p>}
            <SectionFeedback feedback={connOp.feedback} />
          </section>
        </main>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<OptionsApp />);
