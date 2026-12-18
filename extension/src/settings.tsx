import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { providers, timerKinds } from './contracts';
import type { Connection, ManualCommand, NotificationSettings, Reservation, TimerState } from './contracts';
import { defaultCalculationSettings } from './core/calculation-settings';
import { DEFAULT_FDI_SETTINGS, type FdiSettings } from './core/fdi';
import { call, errorText, mount, timerLabels } from './ui';

const providerLabels = { discord: 'Discord', telegram: 'Telegram' };
const bookingLabels: Record<TimerState, string> = {
  active: '予約中', cancelled: '取消済み', complete: '完了', pending: '情報待ち', empty: '対象なし',
};
const reservationTime = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo', dateStyle: 'medium', timeStyle: 'medium',
});

function useOperation() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function run(action: () => Promise<void>, success = '') {
    setBusy(true);
    setMessage('');
    try {
      await action();
      setMessage(success);
    } catch (error) {
      setMessage(`操作に失敗しました。 ${errorText(error)}`);
    } finally {
      setBusy(false);
    }
  }
  return { busy, message, run };
}

function Feedback({ message }: { message: string }) {
  return message ? <p className="feedback" role="status">{message}</p> : null;
}

function Settings() {
  const defaults = defaultCalculationSettings();
  const [connection, setConnection] = useState<Connection>({ url: '', token: '' });
  const [target, setTarget] = useState(String(defaults.fatigueTarget));
  const [presets, setPresets] = useState(defaults.fatiguePresets.join(', '));
  const presetParts = presets.trim().split(/[,、\s]+/);
  const targetChoices = [...new Set(presetParts
    .filter(value => /^\d{1,2}$/.test(value) && Number(value) <= 54)
    .map(Number))];
  const selectedTarget = targetChoices.includes(Number(target)) ? String(Number(target)) : '';
  const [notification, setNotification] = useState<NotificationSettings>();
  const [fdiSettings, setFdiSettings] = useState<FdiSettings>(DEFAULT_FDI_SETTINGS);
  const [reservations, setReservations] = useState<Reservation[]>();
  const [mode, setMode] = useState<'minutes' | 'absolute'>('minutes');
  const [name, setName] = useState('');
  const [minutes, setMinutes] = useState('10');
  const [absolute, setAbsolute] = useState('');
  const pending = useRef<{ key: string; requestId: string } | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [initialError, setInitialError] = useState('');
  const connectionAction = useOperation();
  const calculationAction = useOperation();
  const fdiAction = useOperation();
  const notificationsAction = useOperation();
  const manualAction = useOperation();
  async function loadSettings() {
    const result = await call('settings', {});
    setNotification({
      offsetSec: result.offsetSec, hideBuildName: result.hideBuildName,
      providers: result.providers, categories: result.categories,
    });
  }
  async function loadManual() {
    const result = await call('manual-list', {});
    setReservations(result.reservations);
  }
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [configured, calculation, fdi] = await Promise.all([
          call('connection', {}),
          call('calculation-settings', {}),
          chrome.runtime.sendMessage({ type: 'fdi-settings' }).then(r => (r?.value ?? DEFAULT_FDI_SETTINGS) as FdiSettings).catch(() => DEFAULT_FDI_SETTINGS),
        ]);
        if (!active) return;
        setConnection(configured);
        setTarget(String(calculation.fatigueTarget));
        setPresets(calculation.fatiguePresets.join(', '));
        setFdiSettings(fdi);
        if (configured.url) {
          await Promise.all([
            notificationsAction.run(loadSettings),
            manualAction.run(loadManual),
          ]);
        }
      } catch (error) {
        if (active) setInitialError(errorText(error));
      } finally {
        if (active) setInitializing(false);
      }
    })();
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (location.hash === '#reservations') document.getElementById('reservations')?.scrollIntoView();
  }, []);

  function saveConnection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void connectionAction.run(async () => {
      await call('configure', { url: connection.url.trim(), token: connection.token.trim() });
      setNotification(undefined);
      setReservations(undefined);
      await Promise.all([notificationsAction.run(loadSettings), manualAction.run(loadManual)]);
    }, '接続情報を保存しました。');
  }
  function saveCalculation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void calculationAction.run(async () => {
      if (presetParts.some(value => !/^\d{1,2}$/.test(value) || Number(value) > 54)) {
        throw new Error('目標には0〜54の整数を入力してください。');
      }
      if (!selectedTarget) throw new Error('疲労の目標condを候補から選んでください。');
      const result = await call('calculation-settings', {
        patch: { fatigueTarget: Number(selectedTarget), fatiguePresets: presetParts.map(Number) },
      });
      setTarget(String(result.fatigueTarget));
      setPresets(result.fatiguePresets.join(', '));
    }, '回復計算設定を保存しました。');
  }
  function saveFdi(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void fdiAction.run(async () => {
      const res = (await chrome.runtime.sendMessage({ type: 'fdi-settings', patch: fdiSettings })) as { value?: FdiSettings; error?: string };
      if (res?.error) throw new Error(res.error);
      if (res?.value) setFdiSettings(res.value);
    }, 'FDI設定を保存しました。');
  }
  function saveNotifications(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!notification) return;
    void notificationsAction.run(async () => {
      const saved = await call('settings', { patch: notification });
      setNotification({
        offsetSec: saved.offsetSec, hideBuildName: saved.hideBuildName,
        providers: saved.providers, categories: saved.categories,
      });
    }, '通知設定を保存しました。');
  }
  function createReservation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void manualAction.run(async () => {
      const form = { name, ...(mode === 'minutes' ? { minutes: Number(minutes) } : { endAt: Date.parse(absolute + '+09:00') }) };
      const key = JSON.stringify(form);
      if (pending.current?.key !== key) pending.current = { key, requestId: crypto.randomUUID() };
      const command: ManualCommand = { ...form, requestId: pending.current.requestId };
      await call('manual-create', { command });
      pending.current = null;
      setName('');
      setMode('minutes');
      setMinutes('10');
      setAbsolute('');
    }, '予約を作成しました。').then(() => { if (!pending.current) void loadManual().catch(() => {}); });
  }
  function cancelReservation(reservation: Reservation) {
    void manualAction.run(async () => {
      await call('manual-cancel', { id: reservation.id.slice(7) });
      await loadManual();
    }, '予約を取り消しました。');
  }
  return <main className="full-page settings">
    <header className="topbar"><h1>設定・手動予約</h1>
      <nav aria-label="関連画面"><a href="panel.html">観測・送信</a><a href="#reservations">手動予約</a></nav>
    </header>
    {initialError && <p className="warning" role="alert">{initialError}</p>}
    <section className="surface settings-section">
      <h2>中央サーバー接続</h2>
      <form onSubmit={saveConnection}>
        <fieldset disabled={initializing || connectionAction.busy || notificationsAction.busy || manualAction.busy}>
          <label>中央サーバーURL<input type="url" placeholder="https://example.workers.dev" required value={connection.url}
            onChange={event => setConnection({ ...connection, url: event.target.value })} /></label>
          <label>デバイストークン<input type="password" autoComplete="off" minLength={32} maxLength={200} required
            value={connection.token} onChange={event => setConnection({ ...connection, token: event.target.value })} /></label>
          <button className="primary">接続情報を保存</button>
        </fieldset>
      </form>
      <Feedback message={connectionAction.message} />
    </section>
    <section className="surface settings-section">
      <h2>回復計算</h2>
      <form onSubmit={saveCalculation}>
        <fieldset disabled={initializing || calculationAction.busy}>
          <label>疲労の目標cond
            <select required value={selectedTarget} onChange={event => setTarget(event.target.value)}>
              <option value="" disabled>目標候補から選択</option>
              {targetChoices.map(value => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
          <label>ダッシュボードに出す目標候補<input value={presets} required onChange={event => setPresets(event.target.value)} /></label>
          <p className="muted">0〜54の整数を、カンマ区切りで最大12件指定できます。</p>
          <button className="primary">回復計算設定を保存</button>
        </fieldset>
      </form>
      <Feedback message={calculationAction.message} />
    </section>
    <section className="surface settings-section">
      <h2>FDI（艦隊進発安全機構）</h2>
      <form onSubmit={saveFdi}>
        <fieldset disabled={initializing || fdiAction.busy}>
          <label className="check"><input type="checkbox" checked={fdiSettings.enabled}
            onChange={event => setFdiSettings({ ...fdiSettings, enabled: event.target.checked })} />FDI インターロックを有効にする</label>
          <label className="check"><input type="checkbox" checked={fdiSettings.guardAnchorageRepair}
            onChange={event => setFdiSettings({ ...fdiSettings, guardAnchorageRepair: event.target.checked })} />泊地修理中の艦隊を保護する</label>
          <label className="check"><input type="checkbox" checked={fdiSettings.guardFatigue}
            onChange={event => setFdiSettings({ ...fdiSettings, guardFatigue: event.target.checked })} />疲労抜き中の艦隊を保護する</label>
          <p className="muted">疲労抜きの目標値や艦隊ごとの手動ロックはポップアップ画面で設定できます。</p>
          <button className="primary">FDI設定を保存</button>
        </fieldset>
      </form>
      <Feedback message={fdiAction.message} />
    </section>
    <section className="surface settings-section">
      <div className="section-line"><h2>通知設定</h2>
        <button type="button" disabled={initializing || notificationsAction.busy || connectionAction.busy}
          onClick={() => void notificationsAction.run(loadSettings, '中央から通知設定を取得しました。')}>中央から再取得</button></div>
      {notification ? <form onSubmit={saveNotifications}>
        <fieldset disabled={initializing || notificationsAction.busy || connectionAction.busy}>
          <label>通知オフセット（秒）<input type="number" min={-3600} max={3600} step={1} required
            value={Number.isNaN(notification.offsetSec) ? '' : notification.offsetSec}
            onChange={event => setNotification({ ...notification, offsetSec: event.target.valueAsNumber })} /></label>
          <label className="check"><input type="checkbox" checked={notification.hideBuildName}
            onChange={event => setNotification({ ...notification, hideBuildName: event.target.checked })} />建造艦名を隠す</label>
          <fieldset className="checkbox-group"><legend>通知先</legend>
            {providers.map(provider => <label className="check" key={provider}>
              <input type="checkbox" checked={notification.providers[provider]}
                onChange={event => setNotification({ ...notification, providers: { ...notification.providers, [provider]: event.target.checked } })} />
              {providerLabels[provider]}</label>)}
          </fieldset>
          <fieldset className="checkbox-group"><legend>通知カテゴリ</legend>
            {timerKinds.map(kind => <label className="check" key={kind}>
              <input type="checkbox" checked={notification.categories[kind]}
                onChange={event => setNotification({ ...notification, categories: { ...notification.categories, [kind]: event.target.checked } })} />
              {timerLabels[kind]}</label>)}
          </fieldset>
          <button className="primary">中央へ保存</button>
        </fieldset>
      </form> : <p className="muted">接続情報を保存すると、通知設定を取得できます。</p>}
      <Feedback message={notificationsAction.message} />
    </section>
    <section id="reservations" className="surface settings-section">
      <h2>手動予約</h2>
      <form onSubmit={createReservation}>
        <fieldset disabled={initializing || manualAction.busy || connectionAction.busy}>
          <label>予約名<input maxLength={80} required value={name} onChange={event => setName(event.target.value)} /></label>
          <label>指定方法<select value={mode} onChange={event => setMode(event.target.value === 'absolute' ? 'absolute' : 'minutes')}>
            <option value="minutes">指定分数後</option><option value="absolute">日時指定（日本時間）</option></select></label>
          {mode === 'minutes'
            ? <label>何分後<input type="number" min={1} max={525600} step={1} required value={minutes}
              onChange={event => setMinutes(event.target.value)} /></label>
            : <label>日本時間<input type="datetime-local" step={1} required value={absolute}
              onChange={event => setAbsolute(event.target.value)} /></label>}
          <button className="primary">予約する</button>
        </fieldset>
      </form>
      <div className="section-line"><h3>予約一覧</h3>
        <button type="button" disabled={initializing || manualAction.busy || connectionAction.busy}
          onClick={() => void manualAction.run(loadManual, '予約一覧を更新しました。')}>一覧を更新</button></div>
      <Feedback message={manualAction.message} />
      {reservations?.length ? <ul className="reservation-list">
        {reservations.map(reservation => <li key={reservation.id}>
          <div><strong>{reservation.name}</strong>
            <p className="muted">{reservation.endAt ? reservationTime.format(reservation.endAt) : '時刻未設定'} · {bookingLabels[reservation.state]}</p></div>
          {reservation.state === 'active' && <button type="button" disabled={manualAction.busy || connectionAction.busy}
            onClick={() => cancelReservation(reservation)}>取消</button>}
        </li>)}
      </ul> : <p className="muted">{reservations ? '手動予約はありません。' : '予約一覧は未取得です。'}</p>}
    </section>
  </main>;
}

mount(<Settings />);
