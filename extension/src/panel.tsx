import { useState } from 'react';
import type { CentralTimer, Receipt, TimerKind, TimerState } from './contracts';
import { remainingText, statusLabels, time } from './core/display';
import { call, errorText, mount, timerLabels, useClock, useLiveView } from './ui';

const stateLabels: Record<TimerState, string> = {
  active: '予定あり', pending: '情報待ち', complete: '完了（観測・計算結果）', empty: '対象なし', cancelled: '取消',
};
const groupings: { title: string; kinds: TimerKind[] }[] = [
  { title: '艦隊・遠征・回復予定', kinds: ['expedition', 'fatigue', 'akashi'] },
  { title: '入渠', kinds: ['repair'] },
  { title: '建造', kinds: ['build'] },
];

function SendReceipt({ receipt }: { receipt: Receipt }) {
  return <span className="status" data-state={receipt.status === 'sent' ? 'ready' : receipt.error ? 'warning' : 'active'}>
    {statusLabels[receipt.status]}{receipt.error && `（${receipt.error}）`}
  </span>;
}

function TimerCard({ timer, receipt, now }: { timer: CentralTimer; receipt?: Receipt; now: number }) {
  return <article className="surface observation-card">
    <div className="section-line">
      <h3>{timerLabels[timer.kind]} · 第{timer.slot}{timer.kind === 'repair' || timer.kind === 'build' ? 'ドック' : '艦隊'}</h3>
      <span className="status" data-state={timer.state === 'active' ? 'active' : 'unknown'}>{stateLabels[timer.state]}</span>
    </div>
    {timer.name && <div>{timer.name}</div>}
    {timer.events.map(event => {
      const phase = event.phase === 'start' ? '開始予定' : event.phase === 'full' ? '全回復予定'
        : event.phase.startsWith('repair_') ? '艦別回復予定' : '終了予定';
      return <div className="timer-event" key={event.id}>
        <div className="section-line"><span>{phase} {time(event.endAt)}</span>
          {event.endAt && <span className="number active-text">残り {remainingText(event.endAt, now)}</span>}</div>
        {event.text && timer.kind === 'akashi' && <p className="event-text">{event.text}</p>}
      </div>;
    })}
    {receipt && <div className="section-line"><small>{time(receipt.observedAt)}</small><SendReceipt receipt={receipt} /></div>}
  </article>;
}

function Panel() {
  const { snapshot, error } = useLiveView('view');
  const [retrying, setRetrying] = useState(false);
  const [notice, setNotice] = useState('');
  const view = snapshot?.data;
  const now = useClock();
  async function retry() {
    setRetrying(true);
    setNotice('');
    try {
      await call('retry', {});
    } catch (error) {
      setNotice(`送信を再試行できません。 ${errorText(error)}`);
    } finally {
      setRetrying(false);
    }
  }
  const timers = Object.values(view?.timers ?? {});
  return <main className="full-page">
    <header className="topbar">
      <div><h1>観測・送信</h1>
        <p className="muted">{view?.observedAt ? `最終観測 ${time(view.observedAt)}` : '未観測'}</p></div>
      <nav aria-label="関連画面">
        <button type="button" disabled={!view?.configured || retrying} onClick={retry}>
          {retrying ? '再試行中' : '送信を再試行'}
        </button>
        <a href="settings.html" target="_blank">設定・手動予約</a>
      </nav>
    </header>
    {(error || view?.error || notice) && <p className="warning" role="alert">{error || view?.error || notice}</p>}
    {view && !view.configured && <p className="warning">中央サーバーが未設定です。
      <a href="settings.html" target="_blank">接続情報を設定</a></p>}
    {groupings.map(({ title, kinds }) => {
      const group = timers.filter(({ data }) => kinds.includes(data.kind));
      return <section key={title} className="page-section">
        <h2>{title}</h2>
        {group.length ? <div className="observation-grid">
          {group.map(({ data, observationId }) => <TimerCard key={data.id} timer={data}
            receipt={view?.receipts[observationId]} now={now} />)}
        </div> : <p className="muted">未観測</p>}
      </section>;
    })}
    <section className="page-section">
      <h2>送信履歴</h2>
      {view?.updates.length ? view.updates.map(update => {
        const receipt = view.receipts[update.observationId];
        return <details key={update.observationId} className="surface log">
          <summary>
            <span className="number">{time(update.observedAt)}</span>
            <span>{update.reason === 'settings' ? '疲労目標を変更' : '観測データを更新'}</span>
            {!view.configured && (!receipt || receipt.status === 'queued') ? <span className="status">未設定・未送信</span>
              : receipt ? <SendReceipt receipt={receipt} /> : <span className="status">送信待ち</span>}
          </summary>
          <div className="observation-grid">
            {update.timers.map(timer => <TimerCard key={timer.id} timer={timer} receipt={receipt} now={now} />)}
          </div>
        </details>;
      }) : <p className="muted">送信履歴はありません。</p>}
    </section>
  </main>;
}

mount(<Panel />);
