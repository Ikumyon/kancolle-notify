import { useEffect, useRef, useState } from 'react';
import {
  type DeviceInfo,
  type DiagLogEntry,
  type InviteCreateResponse,
} from '@kancolle-notify/contract';
import {
  createInvite, fetchDevices, fetchDiagnosticsLogs,
  revokeDevice, setDiagnostics, type LocalStateResponse,
} from './api.ts';
import './activity.css';

type ActivityData =
  | { page: 'devices'; rows: DeviceInfo[] }
  | { page: 'diagnostics'; rows: DiagLogEntry[] };

interface ActivityProps {
  page: ActivityData['page'] | null;
  state: LocalStateResponse;
  nowMs: number;
  revision: number;
  showInfo: (text: string) => void;
  showError: (error: unknown) => void;
}

const dateTime = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeStyle: 'medium' });

async function fetchPage(page: ActivityData['page']): Promise<ActivityData> {
  switch (page) {
    case 'devices':
      return { page, rows: (await fetchDevices()).devices };
    case 'diagnostics':
      return { page, rows: (await fetchDiagnosticsLogs()).logs };
  }
}

function CopyField({ label, value }: { label: string; value: string }) {
  const field = useRef<HTMLInputElement>(null);
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    if (!feedback) return;
    const timeout = window.setTimeout(() => setFeedback(''), 3000);
    return () => window.clearTimeout(timeout);
  }, [feedback]);
  return (
    <div className="activity-copy">
      <label>{label}
        <input ref={field} value={value} readOnly onFocus={e => e.currentTarget.select()} />
      </label>
      <button aria-label={label + 'をコピー'} onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setFeedback('コピーしました。');
        } catch {
          field.current?.focus();
          field.current?.select();
          setFeedback('選択した内容を手動でコピーしてください。');
        }
      }}>{feedback === 'コピーしました。' ? 'コピー済み' : 'コピー'}</button>
      {feedback && <span role="status">{feedback}</span>}
    </div>
  );
}

export function Activity(props: ActivityProps) {
  const { serverUrl, deviceId, deviceToken } = props.state.config;
  return <ActivitySession key={JSON.stringify([serverUrl, deviceId, deviceToken])} {...props} />;
}

function ActivitySession({ page, state, nowMs, revision, showInfo, showError }: ActivityProps) {
  const { connected, lastError, snapshot, wsParseError } = state.daemon;
  const [data, setData] = useState<ActivityData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [invite, setInvite] = useState<InviteCreateResponse | null>(null);
  const refreshPage = () => setRefresh(n => n + 1);

  useEffect(() => {
    setError('');
    if (!page || !connected) {
      setData(null);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    fetchPage(page).then(result => {
      if (active) setData(result);
    }).catch(e => {
      if (active) {
        setData(null);
        setError(e instanceof Error ? e.message : String(e));
      }
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [page, connected, revision, refresh]);

  async function run(action: () => Promise<void>) {
    setPending(true);
    try {
      await action();
    } catch (e) {
      showError(e);
    } finally {
      setPending(false);
    }
  }

  if (!page) return null;
  const diagnostics = snapshot?.diagnostics;
  const expiry = diagnostics?.expiresAt;
  const enabled = diagnostics?.enabled && (expiry == null || expiry > nowMs);
  const remaining = invite ? Math.ceil((invite.expiresAt - nowMs) / 1000) : 0;
  const current = data?.page === page ? data : null;
  const disabled = !connected || pending;
  const toggle = (on: boolean) => run(async () => {
    await setDiagnostics(on, 1800);
    showInfo(on ? '診断を開始しました。30分後に自動で停止します。' : '診断を停止しました。');
    refreshPage();
  });

  return (
    <div className="activity">
      {page === 'devices' && (
        <section className="stack">
          <h2>別の端末を招待</h2>
          <div className="activity-line">
            <span className="muted">追加する端末でサーバー URL と招待コードを入力します。</span>
            <button className="primary" disabled={disabled} onClick={() => run(async () => {
              setInvite(await createInvite());
              showInfo('招待コードを発行しました。');
            })}>{invite ? '招待コードを再発行' : '招待コードを発行'}</button>
          </div>
          {invite && (
            <div key={invite.code} className="stack">
              <CopyField label="サーバー URL" value={state.config.serverUrl} />
              {remaining > 0 ? (
                <>
                  <CopyField label="招待コード" value={invite.code} />
                  <span className="muted">
                    {dateTime.format(invite.expiresAt)} までに1回だけ使えます。
                    残り {Math.floor(remaining / 60)}分{remaining % 60}秒
                  </span>
                </>
              ) : <span role="status">有効期限が切れました。招待コードを再発行してください。</span>}
            </div>
          )}
        </section>
      )}
      {page === 'diagnostics' && (
        <section className="stack">
          <h2>デーモンの状態</h2>
          <div className={lastError ? 'alert alert-error' : 'muted'}>
            {lastError ? '直近の接続エラー　' + lastError : '接続エラーはありません。'}
          </div>
          {wsParseError && (
            <div role="status" className="alert alert-error">
              <strong>WebSocket 解析失敗（{wsParseError.count}件）</strong>
              <p>直近の発生　{dateTime.format(wsParseError.occurredAt)}</p>
              <p>{wsParseError.reason} 該当メッセージを破棄しました。</p>
              <p>繰り返す場合はサーバーとデーモンのバージョンを確認してください。</p>
            </div>
          )}
          <div className="activity-line">
            <div>
              <h3>クラウド診断</h3>
              <span className="muted">
                {!connected || !diagnostics ? '状態を確認できません' : enabled
                  ? '診断中' + (expiry ? '　' + dateTime.format(expiry) + ' まで' : '') : '停止中'}
              </span>
            </div>
            <div className="row">
              <button disabled={disabled} onClick={() => toggle(true)}>診断を開始（30分）</button>
              <button disabled={disabled || enabled === false} onClick={() => toggle(false)}>停止</button>
            </div>
          </div>
        </section>
      )}
      <section aria-busy={loading}>
        <div className="activity-line">
          <h2>{page === 'devices' ? '登録端末' : '診断ログ'}{current && '（' + current.rows.length + '件）'}</h2>
          <button disabled={disabled || loading} onClick={refreshPage}>{loading ? '更新中…' : '更新'}</button>
        </div>
        {!connected ? <p className="muted">クラウドに接続すると表示できます。</p>
          : error ? <p className="alert alert-error" role="alert">取得できませんでした。「更新」で再試行してください。{error}</p>
          : !current ? <p className="muted">読み込み中…</p>
          : !current.rows.length ? <p className="muted">{{
            devices: '登録された端末はありません。', diagnostics: '診断ログはありません。',
          }[page]}</p>
          : (
            <ul className="activity-list">
              {current.page === 'devices' && current.rows.map(device => {
                const self = state.config.deviceId === device.deviceId;
                return (
                  <li key={device.deviceId} className="activity-line">
                    <div>
                      <strong>{device.deviceName}</strong>{self && <span className="activity-self">この端末</span>}
                      <div className="muted">端末 ID　{device.deviceId}</div>
                      <div className="activity-dates muted">
                        <span>登録　{dateTime.format(device.createdAt)}</span>
                      </div>
                    </div>
                    <button className="danger" disabled={disabled} onClick={() => {
                      const warning = self ? 'この端末を使うには再登録が必要です。' : '';
                      if (!window.confirm('「' + device.deviceName + '」（' + device.deviceId + '）の登録を失効させますか？' + warning)) return;
                      void run(async () => {
                        await revokeDevice(device.deviceId);
                        showInfo('「' + device.deviceName + '」の登録を失効させました。');
                        refreshPage();
                      });
                    }}>失効</button>
                  </li>
                );
              })}
              {current.page === 'diagnostics' && current.rows.map(log => (
                <li className="activity-entry" key={log.id}>
                  <time className="muted">{dateTime.format(log.createdAt)}</time>
                  <div>
                    <strong className={log.level === 'error' ? 'activity-error' : ''}>{log.level === 'error' ? 'エラー' : '情報'}</strong>
                    <span className="muted">　{log.category}</span>
                    <div className="activity-body">{log.message}</div>
                  </div>
                </li>
              ))}
            </ul>
          )}
      </section>
    </div>
  );
}
