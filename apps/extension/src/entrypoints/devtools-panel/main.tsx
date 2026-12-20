import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { CentralTimer, TimerKind, TimerState } from '@kancolle-notify/contract';
import { formatJstDateTime, formatRemaining, syncStatusLabel } from '../../ui/format.ts';
import { sendBgMessage, useClock, useExtensionView } from '../../ui/hooks.ts';
import '../../ui/styles.css';

const KIND_LABELS: Record<TimerKind, string> = {
  expedition: '遠征',
  repair: '入渠',
  build: '建造',
  akashi: '泊地修理',
  fatigue: '疲労回復',
  manual: '手動予約',
};

const STATE_LABELS: Record<TimerState, string> = {
  active: '予定あり',
  pending: '情報待ち',
  complete: '完了',
  empty: '対象なし',
  cancelled: '取消',
};

const TIMER_GROUPS: Array<{ title: string; kinds: TimerKind[] }> = [
  { title: '艦隊（遠征・疲労・泊地修理）', kinds: ['expedition', 'fatigue', 'akashi'] },
  { title: '入渠', kinds: ['repair'] },
  { title: '建造', kinds: ['build'] },
];

function stateBadgeClass(state: TimerState): string {
  if (state === 'active') return 'badge-accent';
  if (state === 'complete') return 'badge-ok';
  if (state === 'pending') return 'badge-warn';
  return '';
}

function syncBadgeClass(status: string): string {
  if (status === 'confirmed') return 'badge-ok';
  if (status === 'failed') return 'badge-err';
  return 'badge-warn';
}

function eventPhaseLabel(kind: TimerKind, phase: string): string {
  if (kind === 'akashi' && phase === 'start') return '初回回復予定（20分）';
  if (phase === 'start') return '開始予定';
  if (phase === 'full') return '全回復予定';
  if (phase.startsWith('repair_')) return '艦別回復予定';
  return '終了予定';
}

function TimerCard({
  timer,
  syncStatus,
  hideBuildName,
  now,
}: {
  timer: CentralTimer;
  syncStatus: ReturnType<typeof syncStatusLabel>;
  syncRawStatus: string;
  hideBuildName: boolean;
  now: number;
}) {
  const slotLabel =
    timer.slot === null
      ? ''
      : timer.kind === 'repair' || timer.kind === 'build'
        ? `#${timer.slot}ドック`
        : `第${timer.slot}艦隊`;
  const displayName =
    timer.kind === 'build' && hideBuildName
      ? timer.state === 'active' || timer.state === 'complete'
        ? '艦名非表示'
        : ''
      : timer.name;

  return (
    <article className="panel-timer-card">
      <div className="between">
        <strong>
          {KIND_LABELS[timer.kind]}
          {slotLabel ? ` · ${slotLabel}` : ''}
        </strong>
        <div className="row" style={{ gap: 4 }}>
          <span className={`badge ${stateBadgeClass(timer.state)}`}>
            {STATE_LABELS[timer.state]}
          </span>
          <span className="badge">{syncStatus}</span>
        </div>
      </div>
      {displayName && <div className="muted">{displayName}</div>}
      <div className="panel-events">
        {timer.events.map((ev) => (
          <div key={ev.id} className="panel-event">
            <div className="between">
              <span className="muted">
                {eventPhaseLabel(timer.kind, ev.phase)}
                {ev.endAt ? ` ${formatJstDateTime(ev.endAt)}` : ''}
              </span>
              <span className="tabular" style={{ fontWeight: 600 }}>
                {ev.endAt ? `残り ${formatRemaining(ev.endAt, now)}` : '-'}
              </span>
            </div>
            {ev.text && <pre className="panel-event-text">{ev.text}</pre>}
          </div>
        ))}
      </div>
    </article>
  );
}

function DevToolsPanelApp() {
  const { snapshot, refresh } = useExtensionView();
  const now = useClock(1000);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);

  if (!snapshot) {
    return <div className="page">読み込み中...</div>;
  }

  async function handleRetry() {
    setRetrying(true);
    setRetryError(null);
    try {
      const res = await sendBgMessage<{ ok: boolean; error?: string }>({ type: 'retry-sync' });
      if (!res?.ok) {
        setRetryError(res?.error ?? '送信の再試行に失敗しました');
      } else {
        refresh();
      }
    } catch (err) {
      setRetryError(err instanceof Error ? err.message : String(err));
    } finally {
      setRetrying(false);
    }
  }

  return (
    <div className="page" style={{ maxWidth: 1080, margin: '0 auto' }}>
      <div className="card between">
        <div className="row">
          <strong>観測・送信パネル</strong>
          <span className={`badge ${snapshot.collectorActive ? 'badge-ok' : 'badge-warn'}`}>
            {snapshot.collectorActive ? '観測中' : '観測待ち'}
          </span>
          <span className={`badge ${syncBadgeClass(snapshot.syncStatus)}`}>
            {syncStatusLabel(snapshot.syncStatus)}（保留: {snapshot.pendingCount}）
          </span>
          {snapshot.lastObservedAt && (
            <span className="muted">最終観測: {formatJstDateTime(snapshot.lastObservedAt)}</span>
          )}
        </div>
        <div className="row">
          <button
            type="button"
            disabled={!snapshot.connected || retrying}
            onClick={() => void handleRetry()}
          >
            {retrying ? '再試行中...' : '送信を再試行'}
          </button>
          <a href="options.html" target="_blank" rel="noreferrer">
            設定・手動予約
          </a>
        </div>
      </div>

      {!snapshot.connected && (
        <div className="card badge-warn">
          中央サーバーが未設定です。
          <a href="options.html" target="_blank" rel="noreferrer" style={{ marginLeft: 8 }}>
            設定画面から接続してください
          </a>
        </div>
      )}
      {snapshot.collectorError && (
        <div className="card badge-err" role="alert">
          観測エラー: {snapshot.collectorError}
        </div>
      )}
      {retryError && (
        <div className="card badge-err" role="alert">
          再試行エラー: {retryError}
        </div>
      )}

      {TIMER_GROUPS.map((group) => {
        const groupTimers = snapshot.timers.filter((t) => group.kinds.includes(t.kind));
        return (
          <section key={group.title} className="card">
            <div className="between" style={{ marginBottom: 8 }}>
              <strong>{group.title}</strong>
              <span className="muted">{groupTimers.length}件</span>
            </div>
            {groupTimers.length === 0 ? (
              <div className="muted">未観測</div>
            ) : (
              <div className="panel-timer-grid">
                {groupTimers.map((t) => (
                  <TimerCard
                    key={t.id}
                    timer={t}
                    syncStatus={syncStatusLabel(snapshot.timerStatuses[t.kind])}
                    syncRawStatus={snapshot.timerStatuses[t.kind]}
                    hideBuildName={snapshot.cloudSettings.hideBuildName}
                    now={now}
                  />
                ))}
              </div>
            )}
          </section>
        );
      })}

      <section className="card">
        <div className="between" style={{ marginBottom: 8 }}>
          <strong>送信履歴（直近30件）</strong>
          <span className="muted">{snapshot.history.length}件</span>
        </div>
        {snapshot.history.length === 0 ? (
          <div className="muted">履歴はありません</div>
        ) : (
          <div className="history-list">
            {snapshot.history.map((h) => (
              <details key={`${h.sequence}-${h.updatedAt}`} className="history-item">
                <summary className="history-summary">
                  <span className="row" style={{ gap: 6 }}>
                    <span className="tabular">#{h.sequence}</span>
                    <span>[{h.reason === 'settings' ? '設定反映' : '観測更新'}]</span>
                    <span>{h.timerCount}件</span>
                    <span className="muted">{formatJstDateTime(h.updatedAt)}</span>
                  </span>
                  <span className="row" style={{ gap: 6 }}>
                    {h.error && <span className="badge badge-err">エラーあり</span>}
                    <span className={`badge ${syncBadgeClass(h.status)}`}>
                      {syncStatusLabel(h.status)}
                    </span>
                  </span>
                </summary>
                <div className="history-body">
                  <div className="muted">
                    観測時刻: {h.observedAt ? formatJstDateTime(h.observedAt) : 'なし'} / 状態:{' '}
                    {syncStatusLabel(h.status)}
                  </div>
                  {h.error && (
                    <div className="history-error" role="alert">
                      エラー内容: {h.error}
                    </div>
                  )}
                </div>
              </details>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<DevToolsPanelApp />);
