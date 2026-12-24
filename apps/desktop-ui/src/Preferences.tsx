import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MAX_FATIGUE_TARGET, type Settings, type SettingsPatch, type TimerKind } from '@kancolle-notify/contract';
import {
  joinDevice, openLocalDir, patchCloudSettings, setAutostart, setCustomAppid, stopDaemon,
  testCloudNotify, testLocalNotify, testLocalSound, updateConnectionConfig, updateLocalConfig,
  type LocalStateResponse,
} from './api.ts';
import './preferences.css';

type Props = {
  page: 'cloud' | 'local' | 'connection';
  state: LocalStateResponse;
  showInfo: (text: string) => void;
  showError: (error: unknown) => void;
  onStop: () => void;
  hidden?: boolean;
};

const categories = [
  ['expedition', '遠征'], ['repair', '入渠'], ['build', '建造'],
  ['akashi', '泊地修理'], ['fatigue', '疲労回復'],
] as const;

export function Preferences(props: Props) {
  return (
    <div className="preferences">
      {props.page === 'connection' && <Connection {...props} />}
      {props.page === 'local' && <Local {...props} />}
      {props.page === 'cloud' && (
        props.state.daemon.snapshot ? (
          <Cloud {...props} settings={props.state.daemon.snapshot.settings} />
        ) : (
          <p className="muted">クラウドの設定をまだ取得できていません。接続設定を確認してください。</p>
        )
      )}
    </div>
  );
}

function Connection({ state: { config, daemon }, showInfo, showError, hidden }: Props) {
  const [invite, setInvite] = useState(true);
  const [joiningUrl, setJoiningUrl] = useState(config.serverUrl);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [url, setUrl] = useState(config.serverUrl);
  const [id, setId] = useState(config.deviceId);
  const [token, setToken] = useState(config.deviceToken);
  const [visible, setVisible] = useState(false);
  useEffect(() => { if (hidden) setVisible(false); }, [hidden]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setJoiningUrl(config.serverUrl);
    setUrl(config.serverUrl);
    setId(config.deviceId);
    setToken(config.deviceToken);
    setVisible(false);
  }, [config.serverUrl, config.deviceId, config.deviceToken]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const serverUrl = (invite ? joiningUrl : url).trim();
    const deviceName = name.trim();
    const deviceToken = token.trim();
    if (!/^https?:\/\//i.test(serverUrl) || !URL.canParse(serverUrl)) {
      return showError('https:// または http:// で始まるサーバー URL を入力してください。');
    }
    if (invite) {
      if (!deviceName || deviceName.length > 100) return showError('端末名は1～100文字で入力してください。');
      if (!/^[A-Za-z0-9]{8}$/.test(code.trim())) return showError('招待コードは半角英数字8文字で入力してください。');
    } else if (deviceToken.length < 16 || deviceToken.length > 256) {
      return showError('認証トークンは16～256文字で入力してください。');
    }
    setSaving(true);
    try {
      if (invite) {
        await joinDevice({ serverUrl, deviceName, code: code.trim() });
        setCode('');
        showInfo('端末を登録し、サーバーへの接続を開始しました。');
      } else {
        await updateConnectionConfig({ serverUrl, deviceId: id.trim(), deviceToken });
        setVisible(false);
        showInfo('接続設定を確認しました。');
      }
    } catch (error) {
      showError(error);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <section>
        <h2>現在の接続先</h2>
        <div className="row">
          <strong>{daemon.connected ? '接続中' : '未接続'}</strong>
          <span className="muted">{config.serverUrl || 'サーバー未設定'}</span>
        </div>
      </section>
      <section>
        <h2>接続方法</h2>
        <form onSubmit={submit}>
          <fieldset className="pref-fields" disabled={saving}>
            <div className="row">
              <button type="button" aria-pressed={invite} className={invite ? 'active' : ''}
                onClick={() => { setVisible(false); setInvite(true); }}>招待コードで登録</button>
              <button type="button" aria-pressed={!invite} className={!invite ? 'active' : ''}
                onClick={() => setInvite(false)}>認証トークンを直接入力</button>
            </div>
            <p className="muted">
              {invite
                ? '接続済みの端末で発行した招待コードを使います。登録すると、この端末の接続設定が置き換わります。'
                : '登録時の端末 ID と認証トークンを入力してください。'}
            </p>
            <label>サーバー URL
              <input type="url" placeholder="https://example.workers.dev" value={invite ? joiningUrl : url}
                onChange={(e) => (invite ? setJoiningUrl : setUrl)(e.target.value)} />
            </label>
            {invite ? (
              <>
                <label>端末名
                  <input placeholder="自宅のPC" value={name} onChange={(e) => setName(e.target.value)} />
                </label>
                <label>招待コード
                  <input autoComplete="off" placeholder="半角英数字8文字" value={code} onChange={(e) => setCode(e.target.value)} />
                </label>
              </>
            ) : (
              <>
                <label>端末 ID
                  <input value={id} onChange={(e) => setId(e.target.value)} />
                </label>
                <div className="pref-token">
                  <label htmlFor="pref-token">認証トークン</label>
                  <input id="pref-token" type={visible ? 'text' : 'password'} value={token}
                    placeholder="16～256文字" autoComplete="off"
                    onChange={(e) => setToken(e.target.value)} />
                  <button type="button" aria-pressed={visible} onClick={() => setVisible(!visible)}>
                    {visible ? '隠す' : '表示'}
                  </button>
                </div>
              </>
            )}
            <button type="submit" className="primary">{saving ? '接続中…' : invite ? '登録して接続' : '保存して再接続'}</button>
          </fieldset>
        </form>
      </section>
    </>
  );
}

function Local({ state, showInfo, showError, onStop }: Props) {
  const { daemon, config, autostart, customAppid } = state;
  const [kind, setKind] = useState<TimerKind | 'default'>('default');
  const [busy, setBusy] = useState(false);
  async function run(action: () => Promise<unknown>, message?: string) {
    setBusy(true);
    try {
      await action();
      if (message) showInfo(message);
    } catch (error) {
      showError(error);
    } finally {
      setBusy(false);
    }
  }
  function toggle(key: 'muted' | 'appWindowMode') {
    void run(() => updateLocalConfig({ [key]: !config.localNotify[key] }));
  }
  async function openFolder(target: 'icons' | 'sounds') {
    try {
      const { path } = await openLocalDir(target);
      showInfo(path ? 'フォルダを開きました。' + path : 'フォルダを開きました。');
    } catch (error) {
      showError(error);
    }
  }
  async function stop() {
    if (!window.confirm('デーモンを停止しますか？ この端末での通知受信も停止します。')) return;
    setBusy(true);
    try {
      await stopDaemon();
      onStop();
      showInfo('デーモンの停止を要求しました。');
    } catch (error) {
      showError(error);
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy}>
      <section>
        <h2>この端末の通知</h2>
        <label><input type="checkbox" checked={config.localNotify.muted} onChange={() => toggle('muted')} />通知音を消音する</label>
        <div className="row">
          <label>通知の種類
            <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
              <option value="default">一般</option>
              {categories.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              <option value="manual">手動予約</option>
            </select>
          </label>
          <button onClick={() => run(() => testLocalNotify(kind), 'OS のテスト通知を送信しました。')}>OS 通知をテスト</button>
          <button onClick={() => run(() => testLocalSound(kind), '通知音を再生しました。')}>通知音を試聴</button>
        </div>
        <div className="row">
          <button onClick={() => openFolder('icons')}>アイコンフォルダを開く</button>
          <button onClick={() => openFolder('sounds')}>音声フォルダを開く</button>
        </div>
      </section>
      <section>
        <h2>起動と表示</h2>
        <label><input type="checkbox" checked={config.localNotify.appWindowMode} onChange={() => toggle('appWindowMode')} />管理画面を独立したウィンドウで開く</label>
        <label><input type="checkbox" checked={autostart.enabled} onChange={() => run(() => setAutostart(!autostart.enabled))} />OS 起動時にデーモンを自動起動する</label>
        {autostart.registeredPath && <p className="muted">登録先　{autostart.registeredPath}</p>}
        {autostart.pathMismatch && (
          <div className="row">
            <span>登録先が現在の実行ファイルと異なります。</span>
            <button onClick={() => run(() => setAutostart(true))}>登録先を修復</button>
          </div>
        )}
        <label><input type="checkbox" checked={customAppid} onChange={() => run(() => setCustomAppid(!customAppid))} />Windows の通知名を登録する（AUMID）</label>
      </section>
      <section>
        <h2>デーモン</h2>
        <div className="row">
          <span>{daemon.mode === 'daemon' ? '常駐' : '一時起動'}（PID {daemon.pid}）</span>
          <span className="muted">{daemon.connected ? 'クラウド接続中' : 'クラウド未接続'}</span>
          <button className="danger" onClick={stop}>デーモンを停止</button>
        </div>
      </section>
    </fieldset>
  );
}

function useAutosave(value: string, save: (draft: string) => void) {
  const [draft, setDraft] = useState<string | null>(null);
  const pending = useRef<number | null>(null);
  const cancel = () => {
    if (pending.current !== null) window.clearTimeout(pending.current);
    pending.current = null;
  };
  useEffect(() => cancel, []);
  function change(next: string) {
    cancel();
    setDraft(next);
    pending.current = window.setTimeout(() => {
      pending.current = null;
      save(next);
    }, 500);
  }
  function blur() {
    if (pending.current !== null && draft !== null) save(draft);
    cancel();
    setDraft(null);
  }
  return { value: draft ?? value, onChange: (e: React.ChangeEvent<HTMLInputElement>) => change(e.target.value), onBlur: blur };
}

function Cloud({ settings, state, showInfo, showError }: Props & { settings: Settings }) {
  const { fatigueTarget, nosakiTarget, fatigueTargets, fatiguePresets } = settings.calculation;
  async function update(patch: SettingsPatch, message?: string) {
    try {
      await patchCloudSettings(patch);
      if (message) showInfo(message);
    } catch (error) {
      showError(error);
    }
  }
  const offset = useAutosave(String(settings.offsetSec), (raw) => {
    const val = Number(raw);
    if (!raw.trim() || !Number.isInteger(val) || Math.abs(val) > 3600) {
      return showError('通知時刻の調整は −3600～3600 秒の整数で入力してください。');
    }
    if (val !== settings.offsetSec) void update({ offsetSec: val }, '通知時刻を保存しました。');
  });
  const presets = useAutosave(fatiguePresets.join(', '), (raw) => {
    const parts = raw.split(/[,、\s]+/).filter(Boolean).map(Number);
    if (!parts.length || parts.length > 12 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > MAX_FATIGUE_TARGET)) {
      return showError('目標候補は0～54の整数で、1～12件入力してください。');
    }
    const values = [...new Set(parts)];
    if (values.join() === fatiguePresets.join()) return;
    void update({
      calculation: {
        fatiguePresets: values,
        ...(!values.includes(fatigueTarget) ? { fatigueTarget: values[0] } : {}),
        ...(nosakiTarget !== undefined && !values.includes(nosakiTarget) ? { nosakiTarget: null } : {}),
      },
    }, '目標候補を保存しました。');
  });
  const [testing, setTesting] = useState(false);
  async function test() {
    setTesting(true);
    try {
      await testCloudNotify();
      showInfo('クラウドのテスト通知を送信しました。');
    } catch (error) {
      showError(error);
    } finally {
      setTesting(false);
    }
  }
  return (
    <>
      {!state.daemon.connected && <p className="muted">クラウド未接続のため、最後に取得した設定を表示しています。</p>}
      <fieldset disabled={!state.daemon.connected}>
        <section>
          <h2>通知する種類</h2>
          <div className="pref-options">
            {categories.map(([key, label]) => (
              <label key={key}>
                <input type="checkbox" checked={settings.categories[key]}
                  onChange={(e) => update({ categories: { [key]: e.target.checked } })} />
                {label}
              </label>
            ))}
          </div>
          <label>
            <input type="checkbox" checked={settings.hideBuildName}
              onChange={(e) => update({ hideBuildName: e.target.checked })} />
            建造中の艦名を隠す
          </label>
        </section>
        <section>
          <h2>通知時刻</h2>
          <label>遠征と入渠
            <input type="number" min={-3600} max={3600} {...offset} />秒
          </label>
          <p className="muted">マイナスで完了前、プラスで完了後に通知します。−3600～3600 秒の範囲で自動保存します。</p>
        </section>
        <section>
          <h2>配信先</h2>
          <div className="pref-options">
            {(['discord', 'telegram'] as const).map((key) => (
              <label key={key}>
                <input type="checkbox" checked={settings.providers[key]}
                  onChange={(e) => update({ providers: { [key]: e.target.checked } })} />
                {key === 'discord' ? 'Discord' : 'Telegram'}
              </label>
            ))}
            <button onClick={test} disabled={testing}>{testing ? '送信中…' : 'テスト通知を送信'}</button>
          </div>
        </section>
        <section>
          <h2>疲労回復の目標 cond</h2>
          <div className="row">
            <span>標準目標</span>
            {fatiguePresets.map((value) => (
              <button key={value} className={value === fatigueTarget ? 'active' : ''}
                aria-pressed={value === fatigueTarget}
                onClick={() => value !== fatigueTarget && update({ calculation: { fatigueTarget: value } }, '標準目標を保存しました。')}>
                {value}
              </button>
            ))}
          </div>
          <div className="row" role="group" aria-label="野埼の標準目標">
            <span>野埼の標準目標</span>
            {fatiguePresets.map((value) => (
              <button key={value} className={value === (nosakiTarget ?? fatigueTarget) ? 'active' : ''}
                aria-pressed={value === (nosakiTarget ?? fatigueTarget)}
                onClick={() => value !== nosakiTarget && update({ calculation: { nosakiTarget: value } }, '野埼の標準目標を保存しました。')}>
                {value}
              </button>
            ))}
          </div>
          <label>目標候補<input {...presets} /></label>
          <p className="muted">0～54の整数をカンマで区切って入力してください。最大12件まで自動保存します。</p>
          <div className="pref-options">
            {(['1', '2', '3', '4'] as const).map((slot) => {
              const current = fatigueTargets[slot];
              return (
                <label key={slot}>第{slot}艦隊
                  <select value={current ?? ''} onChange={(e) => {
                    const next = e.target.value;
                    void update({ calculation: { fatigueTargets: { [slot]: next ? Number(next) : null } } },
                      '第' + slot + '艦隊の目標を保存しました。');
                  }}>
                    <option value="">標準</option>
                    {current !== null && !fatiguePresets.includes(current) && <option value={current}>{current}</option>}
                    {fatiguePresets.map((value) => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
              );
            })}
          </div>
        </section>
      </fieldset>
    </>
  );
}
