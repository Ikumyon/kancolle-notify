import { useEffect, useRef, useState } from 'react';
import {
  checkServerHealth, fetchCloudflareAccounts, fetchLocalStatus, getLocalToken,
  runDeleteCloud, runDeployUpdate, runJoinSetup, runNewSetup, shutdownSetup,
  testConnection, testNotify,
  type LocalStatusResponse, type OptionalSecretsPayload, type ServerCheckResponse,
} from './api.ts';

const purposes = {
  new: ['初めてセットアップする', 'Cloudflare にサーバーを作成し、この端末に必要なファイルを配置します。'],
  deploy: ['既存の環境を更新する', 'この端末のファイルを更新します。必要に応じてサーバーも更新できます。'],
  join: ['既存の環境に参加する', 'サーバーの URL と招待コードを使って、この端末を登録します。'],
  delete: ['クラウド環境を削除する', 'Cloudflare 上のサーバーを削除します。この端末のファイルは残ります。'],
};
const presets = {
  both: 'プレイと通知（拡張機能とデスクトップアプリ）',
  play_only: 'プレイのみ（拡張機能）',
  notify_only: '通知のみ（デスクトップアプリ）',
};
const secretLabels = {
  discordWebhookUrl: 'Discord Webhook URL',
  telegramBotToken: 'Telegram ボットトークン',
  telegramChatId: 'Telegram チャット ID',
  telegramWebhookSecret: 'Telegram Webhook シークレット',
};
const labels = {
  start: '目的の選択', update: '更新範囲', account: 'Cloudflare 認証', invite: '招待情報',
  local: 'この端末の設定', notify: '通知先の設定', review: '実行内容の確認', done: '完了',
};
type Mode = keyof typeof purposes;
type Step = keyof typeof labels;
type Preset = keyof typeof presets;
type Registration = { serverUrl: string; deviceToken: string; deviceId?: string };

export function App() {
  const [status, setStatus] = useState<LocalStatusResponse>();
  const [mode, setMode] = useState<Mode>();
  const [error, setError] = useState('');
  const [closed, setClosed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [step, setStep] = useState<Step>('start');
  const [updateServer, setUpdateServer] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const cloud = mode === 'new' || (mode === 'deploy' && updateServer);
  const steps: Step[] = ['start'];
  if (mode === 'deploy') steps.push('update');
  if (mode === 'join') steps.push('invite');
  if (cloud || mode === 'delete') steps.push('account');
  if (mode && mode !== 'delete') steps.push('local');
  if (cloud) steps.push('notify');
  if (mode) steps.push('review', 'done');

  useEffect(() => {
    if (closed) return;
    const es = new EventSource('/setup/v1/events?token=' + encodeURIComponent(getLocalToken()));
    return () => es.close();
  }, [closed]);

  useEffect(() => {
    let active = true;
    fetchLocalStatus().then(st => {
      if (active) setStatus(st);
    }).catch(() => {
      if (active) setError('セットアップ情報を取得できません。再読み込みしてください。');
    });
    return () => { active = false; };
  }, [attempt]);

  useEffect(() => { heading.current?.focus(); }, [step, closed]);

  function home() {
    setStep('start');
    setMode(undefined);
    setUpdateServer(false);
    setError('');
  }

  async function exit() {
    setBusy(true);
    setError('');
    try {
      await shutdownSetup();
      setClosed(true);
    } catch {
      setError('終了を確認できませんでした。このタブを閉じてください。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="setup">
      <aside>
        <div className="brand">艦これ通知</div>
        <strong>セットアップ</strong>
        {!closed && <ol aria-label="セットアップの進行状況">
          {steps.map((id, i) => (
            <li key={id} aria-current={id === step ? 'step' : undefined}>
              <span>{i + 1}</span>{labels[id]}
            </li>
          ))}
        </ol>}
        {status && <details className="setup-version">
          <summary>バージョン {status.releaseVersion}</summary>
          サーバーハッシュ<br />{status.serverHash}
        </details>}
      </aside>
      <main>
        <header>
          <h1 ref={heading} tabIndex={-1}>{closed ? 'セットアップを終了しました' :
            mode ? labels[step] : 'セットアップの目的を選択'}</h1>
          {!closed && <button disabled={busy} onClick={exit}>終了</button>}
        </header>
        {closed ? <p>このタブを閉じてください。</p> : <>
          {error && <p className="alert alert-error" role="alert">{error}</p>}
          {!status ? (error ? <button onClick={() => { setError(''); setAttempt(attempt + 1); }}>再読み込み</button>
            : <p role="status">セットアップ情報を読み込んでいます…</p>) : <>
            {!status.hasEmbeddedBundle && <p className="alert">開発版のため、配布ファイルがすべて揃っていません。</p>}
            {!mode ? <div className="setup-choices">
              {(Object.keys(purposes) as Mode[]).map(id => (
                <button key={id} disabled={busy} onClick={() => {
                  setError('');
                  setMode(id);
                  setStep(id === 'deploy' ? 'update' : id === 'join' ? 'invite' : 'account');
                }}>
                  <span><strong>{purposes[id][0]}</strong><span>{purposes[id][1]}</span></span>
                  <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                    <path d="m7 4 6 6-6 6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              ))}
            </div> : <Wizard {...{status, mode, step, steps, setStep, updateServer, setUpdateServer, home, busy, setBusy}} />}
          </>}
        </>}
      </main>
    </div>
  );
}

function Wizard({status, mode, steps, step, setStep, updateServer, setUpdateServer, home, busy, setBusy}: {
  status: LocalStatusResponse; mode: Mode; steps: Step[]; step: Step; setStep: (s: Step) => void;
  updateServer: boolean; setUpdateServer: (v: boolean) => void; home: () => void;
  busy: boolean; setBusy: (b: boolean) => void;
}) {
  const [targetDir, setTargetDir] = useState(status.defaultDir);
  const [preset, setPreset] = useState<Preset>('both');
  const [serverUrl, setServerUrl] = useState(status.existingServerUrl);
  const [health, setHealth] = useState<ServerCheckResponse>();
  const [inviteCode, setInviteCode] = useState('');
  const [deviceName, setDeviceName] = useState('My-PC');
  const [apiToken, setApiToken] = useState('');
  const [accounts, setAccounts] = useState<Array<{ id: string; name: string }>>([]);
  const [accountId, setAccountId] = useState('');
  const [secrets, setSecrets] = useState<OptionalSecretsPayload>({});
  const [confirmed, setConfirmed] = useState(false);
  const [registration, setRegistration] = useState<Registration>();
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  const [activity, setActivity] = useState('');
  const url = serverUrl.trim().replace(/\/+$/, '');
  const local = { targetDir: targetDir.trim(), preset };
  const auth = { apiToken: apiToken.trim(), accountId };
  const account = accounts.find(a => a.id === accountId);
  const index = steps.indexOf(step);
  const deleting = mode === 'delete';
  const executeLabel = { new: '新規構築する', join: 'この端末を登録する', deploy: '更新する', delete: 'サーバーを削除する' }[mode];

  function move(next: Step) {
    setError('');
    setConfirmed(false);
    if (next === 'start') home();
    else setStep(next);
  }

  async function run(message: string, task: () => Promise<void>) {
    setError('');
    setResult('');
    setBusy(true);
    setActivity(message);
    try {
      await task();
    } catch (err) {
      setError(err instanceof Error ? err.message : '処理に失敗しました。入力内容を確認してください。');
    } finally {
      setBusy(false);
      setActivity('');
    }
  }

  async function execute() {
    if (mode === 'new') {
      const res = await runNewSetup({ ...auth, ...local, secrets });
      setRegistration(res);
      setResult('サーバーを作成し、この端末にファイルを配置しました。');
    } else if (mode === 'join') {
      const res = await runJoinSetup({ ...local, serverUrl: url, inviteCode: inviteCode.trim(), deviceName: deviceName.trim() });
      setRegistration(res);
      setResult('この端末を登録し、ファイルを配置しました。');
    } else if (mode === 'deploy') {
      const res = await runDeployUpdate({ ...local, updateServer, ...(updateServer ? { ...auth, secrets } : {}) });
      setResult(res.serverUpdated ? 'この端末とサーバーを更新しました。' : 'この端末のファイルを更新しました。');
    } else {
      if (!confirmed) return;
      await runDeleteCloud(auth);
      setResult('Cloudflare 上のサーバーを削除しました。');
    }
    setApiToken('');
    setSecrets({});
    setInviteCode('');
    move('done');
  }

  const canContinue =
    step === 'account' ? !!account :
    step === 'invite' ? !!url && !!inviteCode.trim() && !!deviceName.trim() :
    step === 'local' ? !!local.targetDir :
    step === 'review' && deleting ? confirmed : true;

  return (
    <div className="setup-wizard">
      <p className="muted">{purposes[mode][0]}</p>
      <fieldset disabled={busy}>
        {step === 'update' && <>
          <p>この端末だけを更新する場合は、そのまま次へ進んでください。サーバーも更新する場合は、先に稼働状況を確認します。</p>
          <label>サーバー URL
            <input type="url" value={serverUrl} onChange={e => {
              setServerUrl(e.target.value); setHealth(undefined); setUpdateServer(false);
            }} />
          </label>
          <button disabled={!url} onClick={() => run('サーバーを確認しています…', async () => {
            setUpdateServer(false);
            setHealth(undefined);
            setHealth(await checkServerHealth(url));
          })}>サーバーの状態を確認</button>
          {health && (!health.reachable ? <p className="alert alert-error" role="alert">{health.error || 'サーバーに接続できません。URL を確認してください。'}</p> :
            <div className="stack" role="status">
              <p>稼働中のバージョン {health.serverVersion}。{health.needsServerUpdate ? '同梱版と内容が異なります。' : '同梱版と同じ内容です。'}</p>
              <details><summary>ハッシュを比較</summary>稼働中　{health.serverHash}<br />同梱版　{status.serverHash}</details>
              {health.protocolCompatible === false && <p className="alert alert-error">{health.protocolError || '通信仕様に互換性がありません。'}</p>}
              {health.needsServerUpdate && <label className="setup-check"><input type="checkbox" checked={updateServer}
                onChange={e => setUpdateServer(e.target.checked)} />サーバーも同梱版に更新する（Cloudflare 認証が必要）</label>}
            </div>)}
        </>}
        {step === 'account' && <>
          <p>対象のアカウントを取得します。API トークンは保存されません。</p>
          <label>Cloudflare API トークン
            <input type="password" autoComplete="off" value={apiToken} onChange={e => {
              setApiToken(e.target.value); setAccounts([]); setAccountId('');
            }} />
          </label>
          <button disabled={!auth.apiToken} onClick={() => run('アカウントを取得しています…', async () => {
            setAccounts([]); setAccountId('');
            const res = await fetchCloudflareAccounts(auth.apiToken);
            if (!res.accounts.length) throw new Error('アカウントが見つかりません。トークンの権限を確認してください。');
            setAccounts(res.accounts);
            if (res.accounts.length === 1) setAccountId(res.accounts[0]!.id);
          })}>アカウントを取得</button>
          {accounts.length > 0 && <label>Cloudflare アカウント
            <select value={accountId} onChange={e => setAccountId(e.target.value)}>
              <option value="">選択してください</option>
              {accounts.map(a => <option key={a.id} value={a.id}>{a.name}（{a.id}）</option>)}
            </select>
          </label>}
        </>}
        {step === 'invite' && <>
          <p>登録済みの端末で発行した招待コードを入力してください。コードは一度だけ使えます。</p>
          <label>サーバー URL<input type="url" value={serverUrl} onChange={e => setServerUrl(e.target.value)} /></label>
          <label>招待コード<input autoComplete="off" type="password" maxLength={128} value={inviteCode} onChange={e => setInviteCode(e.target.value)} /></label>
          <label>端末名<input maxLength={100} value={deviceName} onChange={e => setDeviceName(e.target.value)} /></label>
        </>}
        {step === 'local' && <>
          <label>配置先フォルダー<input value={targetDir} onChange={e => setTargetDir(e.target.value)} /></label>
          <label>この端末で使う機能
            <select value={preset} onChange={e => setPreset(e.target.value as Preset)}>
              {(Object.keys(presets) as Preset[]).map(id => <option key={id} value={id}>{presets[id]}</option>)}
            </select>
          </label>
          {mode === 'deploy' && <p className="muted">既存の接続設定は変更しません。</p>}
        </>}
        {step === 'notify' && <>
          <p>外部通知を設定する場合だけ入力してください。{mode === 'deploy' && '空欄の項目は送信しません。'}</p>
          {(Object.keys(secretLabels) as (keyof OptionalSecretsPayload)[]).map(key => (
            <label key={key}>{secretLabels[key]}
              <input type="password" autoComplete="off" value={secrets[key] ?? ''} onChange={e => {
                setSecrets({ ...secrets, [key]: e.target.value || undefined });
              }} />
            </label>
          ))}
        </>}
        {step === 'review' && <>
          <dl>
            {steps.includes('account') && <>
              <dt>アカウント</dt><dd>{account?.name}（{accountId}）</dd>
              <dt>対象の Worker</dt><dd>kancolle-notify</dd>
            </>}
            {mode === 'deploy' && <><dt>更新範囲</dt><dd>{updateServer ? 'この端末とサーバー' : 'この端末のみ'}</dd></>}
            {mode === 'join' && <>
              <dt>サーバー URL</dt><dd>{url}</dd>
              <dt>端末名</dt><dd>{deviceName.trim()}</dd>
            </>}
            {!deleting && <>
              <dt>配置先</dt><dd>{local.targetDir}</dd>
              <dt>機能</dt><dd>{presets[preset]}</dd>
            </>}
            {steps.includes('notify') && <>
              <dt>通知先の設定</dt><dd>{(Object.keys(secretLabels) as (keyof OptionalSecretsPayload)[])
                .filter(k => secrets[k]).map(k => secretLabels[k]).join('、') || '指定なし'}</dd>
            </>}
          </dl>
          {mode === 'new' && <p className="alert">既存のサーバーを更新する場合は「既存の環境を更新する」を選んでください。新規構築では初期トークンを作り直します。</p>}
          {mode === 'join' && <p>配置先にある接続設定を上書きします。登録後に配置が失敗した場合も、招待コードは使用済みになることがあります。</p>}
          {deleting && <>
            <p className="alert alert-error">すべての端末がこのサーバーに接続できなくなります。削除は取り消せません。</p>
            <label className="setup-check"><input type="checkbox" checked={confirmed}
              onChange={e => setConfirmed(e.target.checked)} />対象のアカウントを確認し、サーバーの削除に同意します</label>
          </>}
        </>}
        {step === 'done' && <>
          {!deleting && <p>配置先　{local.targetDir}</p>}
          {registration && <>
            <p>サーバー URL　{registration.serverUrl}</p>
            {registration.deviceId && <p>端末 ID　{registration.deviceId}</p>}
            <p className="muted">通知テストは有効な通知先と接続中の端末に送信します。</p>
            <div className="row">
              <button onClick={() => run('接続を確認しています…', async () => {
                await testConnection(registration.serverUrl, registration.deviceToken);
                setResult('サーバーへの接続を確認しました。');
              })}>接続テスト</button>
              <button onClick={() => run('テスト通知を送信しています…', async () => {
                const { results } = await testNotify(registration.serverUrl, registration.deviceToken);
                const providers: Record<string, string> = { desktop: 'デスクトップ', discord: 'Discord', telegram: 'Telegram' };
                setResult(Object.entries(results).map(([key, ok]) =>
                  (providers[key] ?? key) + (ok ? ' 成功' : ' 失敗')).join('、') || '通知先がありません。');
              })}>テスト通知を送信</button>
            </div>
          </>}
        </>}
        {error && <p className="alert alert-error" role="alert">{error}</p>}
        {(result || activity) && <p className="alert" role="status">{activity || result}</p>}
        <footer>
          {step === 'done' ? <button onClick={home}>目的の選択に戻る</button> : <>
            <button onClick={() => move(steps[index - 1]!)}>戻る</button>
            {index > 1 && <button className="setup-reset" onClick={home}>最初に戻る</button>}
            {step === 'review' ? <button className={deleting ? 'danger' : 'primary'}
              disabled={!canContinue} onClick={() => run('処理中です。この画面を閉じないでください。', execute)}>{executeLabel}</button>
              : <button className="primary" disabled={!canContinue} onClick={() => move(steps[index + 1]!)}>次へ</button>}
          </>}
        </footer>
      </fieldset>
    </div>
  );
}
