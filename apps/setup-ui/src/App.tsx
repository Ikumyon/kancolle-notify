import React, { useEffect, useState } from 'react';
import {
  checkServerHealth,
  fetchCloudflareAccounts,
  fetchLocalStatus,
  getLocalToken,
  runDeleteCloud,
  runDeployUpdate,
  runJoinSetup,
  runNewSetup,
  shutdownSetup,
  testConnection,
  testNotify,
  type LocalStatusResponse,
  type ServerCheckResponse,
} from './api.ts';

type Mode = 'new' | 'deploy' | 'join' | 'delete';
type Preset = 'both' | 'notify_only' | 'play_only';

export function App() {
  const [mode, setMode] = useState<Mode>('new');
  const [localStatus, setLocalStatus] = useState<LocalStatusResponse | null>(null);
  const [targetDir, setTargetDir] = useState('');
  const [apiToken, setApiToken] = useState('');
  const [accounts, setAccounts] = useState<Array<{ id: string; name: string }>>([]);
  const [accountId, setAccountId] = useState('');
  const [preset, setPreset] = useState<Preset>('both');

  // 任意 Secrets
  const [discordWebhookUrl, setDiscordWebhookUrl] = useState('');
  const [telegramBotToken, setTelegramBotToken] = useState('');
  const [telegramChatId, setTelegramChatId] = useState('');
  const [telegramWebhookSecret, setTelegramWebhookSecret] = useState('');

  // 既存サーバー・参加
  const [serverUrl, setServerUrl] = useState('');
  const [serverCheck, setServerCheck] = useState<ServerCheckResponse | null>(null);
  const [inviteCode, setInviteCode] = useState('');
  const [deviceName, setDeviceName] = useState('My-PC');

  // テスト用資格情報（構築・参加直後に自動セット）
  const [lastDeviceToken, setLastDeviceToken] = useState('');
  const [resultMsg, setResultMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void fetchLocalStatus().then((st) => {
      setLocalStatus(st);
      setTargetDir(st.defaultDir);
      if (st.existingServerUrl) {
        setServerUrl(st.existingServerUrl);
      }
    });
    const token = getLocalToken();
    const es = new EventSource(`/setup/v1/events?token=${encodeURIComponent(token)}`);
    return () => es.close();
  }, []);

  const secretsPayload = {
    discordWebhookUrl,
    telegramBotToken,
    telegramChatId,
    telegramWebhookSecret,
  };

  const needsCloudflareAuth =
    mode === 'new' || mode === 'delete' || (mode === 'deploy' && Boolean(serverCheck?.needsServerUpdate));

  return (
    <div className="container">
      <div className="card between">
        <div>
          <strong>艦これ通知 セットアップ＆更新ツール</strong>
          {localStatus && (
            <div style={{ fontSize: 12, opacity: 0.75, marginTop: 4 }}>
              リリース版: {localStatus.releaseVersion} / serverHash: {localStatus.serverHash}
              {!localStatus.hasEmbeddedBundle && ' （開発ビルド：アセット未同梱）'}
            </div>
          )}
        </div>
        <button onClick={() => void shutdownSetup()}>終了</button>
      </div>

      <div className="card row">
        <button className={mode === 'new' ? 'active' : ''} onClick={() => setMode('new')}>
          新規構築
        </button>
        <button className={mode === 'deploy' ? 'active' : ''} onClick={() => setMode('deploy')}>
          展開・更新
        </button>
        <button className={mode === 'join' ? 'active' : ''} onClick={() => setMode('join')}>
          既存環境へ参加
        </button>
        <button className={mode === 'delete' ? 'active' : ''} onClick={() => setMode('delete')}>
          クラウド削除
        </button>
      </div>

      {errorMsg && (
        <div className="card" style={{ borderColor: '#ef4444', color: '#fecaca' }}>
          {errorMsg}
        </div>
      )}
      {resultMsg && <div className="card">{resultMsg}</div>}

      {needsCloudflareAuth && (
        <div className="card">
          <h3>Cloudflare 認証（トークンは保存しません）</h3>
          <div className="row">
            <input
              type="password"
              style={{ flex: 1 }}
              placeholder="Cloudflare API トークン"
              value={apiToken}
              onChange={(e) => setApiToken(e.target.value)}
            />
            <button
              disabled={busy}
              onClick={async () => {
                setErrorMsg(null);
                try {
                  const res = await fetchCloudflareAccounts(apiToken);
                  setAccounts(res.accounts);
                  if (res.accounts[0]) setAccountId(res.accounts[0].id);
                } catch (e) {
                  setErrorMsg(e instanceof Error ? e.message : String(e));
                }
              }}
            >
              アカウント取得
            </button>
          </div>
          {accounts.length > 0 && (
            <div className="row" style={{ marginTop: 8 }}>
              <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.id})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}

      {mode === 'new' && (
        <div className="card">
          <h3>新規構築設定</h3>
          <div className="row">
            <input
              style={{ flex: 1 }}
              placeholder="配置フォルダ"
              value={targetDir}
              onChange={(e) => setTargetDir(e.target.value)}
            />
            <select value={preset} onChange={(e) => setPreset(e.target.value as Preset)}>
              <option value="both">プレイ兼通知</option>
              <option value="notify_only">通知専用</option>
              <option value="play_only">プレイ専用</option>
            </select>
          </div>

          <h4 style={{ marginTop: 12, marginBottom: 6 }}>通知先 Secrets（任意・空欄はスキップ）</h4>
          <div className="row">
            <input
              style={{ flex: 1 }}
              placeholder="Discord Webhook URL"
              value={discordWebhookUrl}
              onChange={(e) => setDiscordWebhookUrl(e.target.value)}
            />
          </div>
          <div className="row" style={{ marginTop: 6 }}>
            <input
              style={{ flex: 1 }}
              placeholder="Telegram Bot Token"
              value={telegramBotToken}
              onChange={(e) => setTelegramBotToken(e.target.value)}
            />
            <input
              placeholder="Telegram Chat ID"
              value={telegramChatId}
              onChange={(e) => setTelegramChatId(e.target.value)}
            />
            <input
              placeholder="Telegram Webhook Secret"
              value={telegramWebhookSecret}
              onChange={(e) => setTelegramWebhookSecret(e.target.value)}
            />
          </div>

          <div className="row" style={{ marginTop: 12 }}>
            <button
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setErrorMsg(null);
                try {
                  const res = await runNewSetup({
                    apiToken,
                    accountId,
                    targetDir,
                    preset,
                    secrets: secretsPayload,
                  });
                  setServerUrl(res.serverUrl);
                  setLastDeviceToken(res.deviceToken);
                  setResultMsg(`構築完了: ${res.serverUrl} （配置先: ${res.targetDir}）`);
                } catch (e) {
                  setErrorMsg(e instanceof Error ? e.message : String(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              構築を実行
            </button>
          </div>
        </div>
      )}

      {mode === 'deploy' && (
        <div className="card">
          <h3>ローカル展開・サーバー更新判定</h3>
          <div className="row">
            <input
              style={{ flex: 1 }}
              placeholder="配置フォルダ"
              value={targetDir}
              onChange={(e) => setTargetDir(e.target.value)}
            />
            <select value={preset} onChange={(e) => setPreset(e.target.value as Preset)}>
              <option value="both">プレイ兼通知</option>
              <option value="notify_only">通知専用</option>
              <option value="play_only">プレイ専用</option>
            </select>
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <input
              style={{ flex: 1 }}
              placeholder="既存サーバーURL（更新判定用・任意）"
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
            />
            <button
              disabled={busy || !serverUrl.trim()}
              onClick={async () => {
                setBusy(true);
                setErrorMsg(null);
                try {
                  const res = await checkServerHealth(serverUrl);
                  setServerCheck(res);
                } catch (e) {
                  setErrorMsg(e instanceof Error ? e.message : String(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              サーバー状態確認
            </button>
          </div>
          {serverCheck && (
            <div style={{ marginTop: 8, fontSize: 13 }}>
              {!serverCheck.reachable ? (
                <span>接続不可: {serverCheck.error}</span>
              ) : serverCheck.needsServerUpdate ? (
                <span>
                  サーバー更新あり（稼働中: {serverCheck.serverHash} → 内蔵:{' '}
                  {localStatus?.serverHash}）。上の Cloudflare 認証を入力して更新できます。
                </span>
              ) : (
                <span>
                  サーバー変更なし（{serverCheck.serverHash}）。ローカル部品のみ上書き展開します。
                </span>
              )}
            </div>
          )}
          <div className="row" style={{ marginTop: 12 }}>
            <button
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setErrorMsg(null);
                try {
                  const updateServer = Boolean(serverCheck?.needsServerUpdate && apiToken && accountId);
                  const res = await runDeployUpdate({
                    targetDir,
                    preset,
                    updateServer,
                    ...(updateServer ? { apiToken, accountId, secrets: secretsPayload } : {}),
                  });
                  setResultMsg(
                    `展開完了: ${res.targetDir}${res.serverUpdated ? '（サーバーも更新デプロイ済み）' : ''}`,
                  );
                } catch (e) {
                  setErrorMsg(e instanceof Error ? e.message : String(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              展開・更新を実行
            </button>
          </div>
        </div>
      )}

      {mode === 'join' && (
        <div className="card">
          <h3>既存環境へ参加（2台目以降）</h3>
          <div className="row">
            <input
              style={{ flex: 1 }}
              placeholder="サーバーURL"
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
            />
            <input
              placeholder="招待コード"
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value)}
            />
            <input
              placeholder="端末名"
              value={deviceName}
              onChange={(e) => setDeviceName(e.target.value)}
            />
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <input
              style={{ flex: 1 }}
              placeholder="配置フォルダ"
              value={targetDir}
              onChange={(e) => setTargetDir(e.target.value)}
            />
            <select value={preset} onChange={(e) => setPreset(e.target.value as Preset)}>
              <option value="both">プレイ兼通知</option>
              <option value="notify_only">通知専用</option>
              <option value="play_only">プレイ専用</option>
            </select>
            <button
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setErrorMsg(null);
                try {
                  const res = await runJoinSetup({
                    serverUrl,
                    inviteCode,
                    deviceName,
                    targetDir,
                    preset,
                  });
                  setLastDeviceToken(res.deviceToken);
                  setResultMsg(`参加完了: deviceId=${res.deviceId}`);
                } catch (e) {
                  setErrorMsg(e instanceof Error ? e.message : String(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              参加する
            </button>
          </div>
        </div>
      )}

      {lastDeviceToken && serverUrl && (
        <div className="card row">
          <button
            disabled={busy}
            onClick={async () => {
              setErrorMsg(null);
              try {
                await testConnection(serverUrl, lastDeviceToken);
                setResultMsg('接続テスト成功（/api/v1/status 応答 OK）');
              } catch (e) {
                setErrorMsg(e instanceof Error ? e.message : String(e));
              }
            }}
          >
            接続テスト
          </button>
          <button
            disabled={busy}
            onClick={async () => {
              setErrorMsg(null);
              try {
                const res = await testNotify(serverUrl, lastDeviceToken, 'all');
                setResultMsg(`通知テスト結果: ${JSON.stringify(res.results)}`);
              } catch (e) {
                setErrorMsg(e instanceof Error ? e.message : String(e));
              }
            }}
          >
            通知テスト
          </button>
        </div>
      )}

      {mode === 'delete' && (
        <div className="card">
          <h3>クラウド環境の完全削除</h3>
          <button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setErrorMsg(null);
              try {
                await runDeleteCloud({ apiToken, accountId });
                setResultMsg('Cloudflare 上の Worker・DO データを削除しました');
              } catch (e) {
                setErrorMsg(e instanceof Error ? e.message : String(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            クラウド環境を削除する
          </button>
        </div>
      )}
    </div>
  );
}
