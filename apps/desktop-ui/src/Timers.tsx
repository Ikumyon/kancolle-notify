import React, { useState } from 'react';
import type { CentralTimer, TimerKind } from '@kancolle-notify/contract';
import { cancelManualTimer, createManualTimer, type LocalStateResponse } from './api.ts';
import { Icon } from './Icon.tsx';

const names: Record<TimerKind, string> = {
  expedition: '遠征', repair: '入渠', build: '建造', akashi: '泊地修理', fatigue: '疲労回復', manual: '手動予約',
};
const pad = (n: number) => String(n).padStart(2, '0');
export function clock(ms: number) {
  const date = new Date(ms);
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join(':');
}
function duration(ms: number) {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  return [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60].map(pad).join(':');
}
function due(ms: number, now: number) {
  const d = new Date(ms);
  return (d.toDateString() === new Date(now).toDateString() ? '' :
    (d.getMonth() + 1) + '/' + d.getDate() + ' ') + clock(ms);
}

function describe(t: CentralTimer, now: number, hideName: boolean) {
  const active = t.state === 'active';
  const next = t.kind === 'akashi' && active
    ? t.events.filter(e => e.endAt !== null && e.endAt > now)
      .sort((a, b) => a.endAt! - b.endAt!)[0]
    : undefined;
  const phase = next?.phase === 'start' || next?.phase === '20min';
  const end = next?.endAt ?? t.endAt;
  const running = active && end !== null && end > now;
  const complete = t.state === 'complete' || (active && end !== null && !running);
  const idle = t.state === 'empty' || t.state === 'cancelled';
  const title = idle ? names[t.kind] : hideName && t.kind === 'build'
    ? '建造（艦名非表示）' : t.name || names[t.kind];
  const target = !t.slot ? '' : '第' + t.slot + (t.kind === 'repair' || t.kind === 'build' ? 'ドック' : '艦隊');
  const status = complete ? '完了' : t.state === 'empty' ? '待機中' : t.state === 'cancelled' ? '取消済み'
    : t.state === 'pending' || !end ? '準備中' : phase ? '20分経過まで' : '進行中';
  const progress = running && t.startAt && t.startAt < end
    ? Math.max(0, Math.min(100, (now - t.startAt) / (end - t.startAt) * 100)) : null;
  const note = idle || (hideName && t.kind === 'build') ? '' : (next ?? t.events[0])?.text;
  return { t, title, target, status, progress, phase, note, running, complete, idle, end,
    group: running ? 0 : complete ? 1 : idle ? 3 : 2 };
}

interface Props {
  state: LocalStateResponse;
  now: number;
  connected: boolean;
  reload: () => Promise<void>;
  showInfo: (s: string) => void;
  showError: (e: unknown) => void;
}

export function Timers({ state, now, connected, reload, showInfo, showError }: Props) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [minutes, setMinutes] = useState('30');
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('all');
  const snapshot = state.daemon.snapshot;
  const offset = snapshot?.settings.offsetSec ?? 0;
  const rows = (snapshot?.timers ?? []).map(t => describe(t, now, !!snapshot?.settings.hideBuildName))
    .sort((a,b) => a.group - b.group || (a.end ?? Infinity) - (b.end ?? Infinity));
  const running = rows.filter(r => r.running);
  const first = running[0];
  const shown = rows.filter(r => filter === 'all' || (filter === 'running' ? r.running : r.complete));
  const notify = (t: CentralTimer) => {
    if (!offset || (t.kind !== 'expedition' && t.kind !== 'repair') || !t.endAt ||
        !snapshot?.settings.categories[t.kind]) return null;
    return <small>通知 {due(t.endAt + offset * 1000, now)}</small>;
  };

  async function reserve(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !connected) return;
    const mins = Number(minutes);
    if (!name.trim()) return showError('予約名を入力してください。');
    if (!Number.isInteger(mins) || mins < 1 || mins > 1440) return showError('1～1440分の整数で指定してください。');
    setBusy(true);
    try {
      await createManualTimer(name.trim(), Date.now() + mins * 60000);
      showInfo(name.trim() + ' を' + mins + '分後に予約しました。');
      setName('');
      setAdding(false);
      setFilter('all');
      await reload();
    } catch (e) { showError(e); } finally { setBusy(false); }
  }

  async function cancel(t: CentralTimer) {
    if (busy || !connected) return;
    setBusy(true);
    try {
      await cancelManualTimer(t.id.replace(/^manual:/, ''));
      showInfo(t.name + ' の予約を取り消しました。');
      await reload();
    } catch (e) { showError(e); } finally { setBusy(false); }
  }

  return <>
    <section className="up-next" aria-label="次の予定">
      {first && first.end ? <>
        <div className="next-detail">
          <div className="next-label">
            <Icon name={first.t.kind} />{first.phase ? '次の修理判定' : '次の完了'} ・ {names[first.t.kind]} {first.target}
          </div>
          <h2>{first.title}</h2>
          <div className="next-clock">{due(first.end, now)} {first.phase ? '判定予定' : '完了予定'}{notify(first.t)}</div>
        </div>
        <div className="countdown">
          <span>残り時間</span>
          <strong>{duration(first.end - now)}</strong>
        </div>
      </> : <div className="next-detail">
        <h2>{!connected ? 'クラウド未接続' : !snapshot ? 'タイマーを同期中…' : '進行中の予定はありません'}</h2>
        <p>{!connected ? '接続後に最新の予定が表示されます。' : !snapshot ? 'クラウドからの応答を待っています。' :
          '拡張機能で観測した予定と手動予約がここに表示されます。'}</p>
      </div>}
    </section>
    {!connected && snapshot && <p className="stale">最終同期時点の予定です。</p>}
    <div className="timer-actions">
      <div className="filters" role="group" aria-label="状態で絞り込み">
        {([['all', 'すべて', rows.length], ['running', '進行中', running.length],
          ['done', '完了', rows.filter(r => r.complete).length]] as const).map(([id, label, count]) =>
          <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label} <span>{count}</span></button>)}
      </div>
      <button className="primary row" aria-expanded={adding} disabled={!connected && !adding}
        onClick={() => setAdding(!adding)}><Icon name={adding ? 'close' : 'plus'} size={17} />{adding ? '閉じる' : '手動予約'}</button>
    </div>
    {adding && <form onSubmit={reserve} className="reservation">
      <label>予約名<input autoFocus required value={name} maxLength={200} placeholder="例：任務の確認"
        onChange={e => setName(e.target.value)} /></label>
      <label>何分後<input type="number" min={1} max={1440} required value={minutes}
        onChange={e => setMinutes(e.target.value)} /></label>
      <button className="primary" disabled={!connected || busy}>予約する</button>
    </form>}
    <section aria-label="完了予定順" className="schedule">
      <div className="schedule-head">
        <span>種別・対象</span><span>内容</span><span>完了予定</span><span>残り時間</span><span>状態</span>
      </div>
      {shown.length === 0 && <p className="empty-list">
        {rows.length ? 'この状態のタイマーはありません。' : '表示するタイマーはありません。'}
      </p>}
      {shown.map(({ t, title, target, note, end, idle, status, phase, progress, running, complete }) =>
        <article className="schedule-line" key={t.id}>
          <div className="kind-cell">
            <span className={'kind-icon ' + t.kind}><Icon name={t.kind} /></span>
            <div>{names[t.kind]}{target && <small>{target}</small>}</div>
          </div>
          <div className="item-title">{idle ? '—' : title}{note && note !== title && <small>{note}</small>}</div>
          <div className="due-time">
            {!idle && end ? <>{due(end, now)}{notify(t)}
              {phase && t.endAt && t.endAt > end && <small>全快 {due(t.endAt, now)}</small>}</> : '—'}
          </div>
          <div className={'remaining' + (running && end && end - now <= 300000 ? ' soon' : '')}>
            {running && end ? duration(end - now) : complete ? '00:00:00' : idle ? '—' : '未定'}
            {progress !== null && <progress aria-label="経過率" value={progress} max={100} />}
          </div>
          <div className={complete ? 'finished' : running ? 'running' : 'muted'}>
            {t.kind === 'manual' && running ?
              <button className="cancel" disabled={busy || !connected} onClick={() => void cancel(t)}>予約取消</button> : status}
          </div>
        </article>)}
    </section>
    <p className="timer-foot">遠征・入渠の通知　{offset === 0 ? '完了時' : '完了の' + Math.abs(offset) + '秒' + (offset < 0 ? '前' : '後')}</p>
  </>;
}
