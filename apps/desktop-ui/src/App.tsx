import React, { useCallback, useEffect, useRef, useState } from 'react';
import { fetchLocalState, getLocalToken, type LocalStateResponse } from './api.ts';
import { Activity } from './Activity.tsx';
import { Preferences } from './Preferences.tsx';
import { Icon } from './Icon.tsx';
import { Timers, clock } from './Timers.tsx';

const screens = {
  timers: 'タイマー',
  history: '通知履歴',
  cloud: 'クラウド通知',
  local: '通知音・OS設定',
  connection: '接続設定',
  devices: '登録端末・招待',
  diagnostics: '診断ログ',
};
type Page = keyof typeof screens;
const groups: { label: string; pages: Page[] }[] = [
  { label: '', pages: ['timers', 'history'] },
  { label: '設定', pages: ['cloud', 'local', 'connection'] },
  { label: '管理', pages: ['devices', 'diagnostics'] },
];

export function App() {
  const [state, setState] = useState<LocalStateResponse | null>(null);
  const [page, setPage] = useState<Page>('timers');
  const [now, setNow] = useState(Date.now);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const [offline, setOffline] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [menu, setMenu] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const request = useRef(0);
  const menuButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const showInfo = useCallback((text: string) => setNotice({ text, error: false }), []);
  const showError = useCallback((error: unknown) => {
    setNotice({ error: true, text: error instanceof Error ? error.message : String(error) });
  }, []);
  const reload = useCallback(async () => {
    const id = ++request.current;
    try {
      const next = await fetchLocalState();
      if (request.current !== id) return;
      setState(next);
      setOffline(false);
    } catch {
      if (request.current === id) setOffline(true);
    }
  }, []);
  useEffect(() => {
    if (stopped) return;
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    void reload();
    const events = new EventSource('/local/v1/events?token=' + encodeURIComponent(getLocalToken()));
    events.onopen = () => { void reload(); };
    events.onerror = () => setOffline(true);
    events.onmessage = ({ data }) => {
      void reload();
      if (data === 'snapshot' || data === 'notification' || data === 'diagnostics') {
        setRevision(n => n + 1);
      }
    };
    return () => {
      window.clearInterval(tick);
      events.close();
    };
  }, [reload, stopped]);

  function navigate(next: Page) {
    setPage(next);
    setMenu(false);
    setNotice(null);
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }
  const connected = !offline && state?.daemon.connected;
  const status = offline ? 'デーモン未接続' : !state ? '読み込み中' : connected ? 'クラウド接続中' : 'クラウド未接続';
  const callbacks = { reload, showError, showInfo };
  if (stopped) return <main className="stopped">
    <div className="brand">艦これ通知</div>
    <h1>デーモンに停止を要求しました</h1>
    <p>再度開くにはランチャーを起動してください。</p>
  </main>;

  return <div className="workspace" onKeyDown={e => {
    if (menu && e.key === 'Escape') { setMenu(false); menuButton.current?.focus(); }
  }}>
    <div className="compact-head">
      <button className="icon-btn" ref={menuButton} aria-controls="navigation" aria-expanded={menu}
        aria-label="メニュー" onClick={() => setMenu(!menu)}><Icon name={menu ? 'close' : 'menu'} /></button>
      <div className="brand">艦これ通知</div>
      <span className="live-clock">{clock(now)}</span>
    </div>
    <aside id="navigation" className={menu ? 'open' : ''}>
      <div className="brand">艦これ通知</div>
      <nav aria-label="管理メニュー">
        {groups.map(group => <div key={group.label}>
          {group.label && <div className="group-label">{group.label}</div>}
          {group.pages.map(key => <button key={key} aria-current={page === key ? 'page' : undefined}
            onClick={() => navigate(key)}><Icon name={key} />{screens[key]}
            {key === 'diagnostics' && state?.daemon.wsParseError &&
              <span className="parse-count" aria-label="WebSocket 解析失敗">{state.daemon.wsParseError.count}件</span>}
          </button>)}
        </div>)}
      </nav>
      <div className="side-status">
        <span className={connected ? 'online' : ''}>{status}</span>
        {state && <small>{state.daemon.mode === 'daemon' ? '常駐' : '一時起動'} ・ PID {state.daemon.pid}</small>}
      </div>
    </aside>
    <main className="page">
      <header className="page-head">
        <h1 ref={heading} tabIndex={-1}>{screens[page]}</h1>
        <span className="live-clock" aria-label="現在時刻">{clock(now)}</span>
        <button className="icon-btn" title="再読み込み" aria-label="再読み込み" disabled={refreshing}
          onClick={async () => {
            setRefreshing(true);
            await reload();
            setRevision(n => n + 1);
            setRefreshing(false);
          }}><Icon name="refresh" /></button>
      </header>
      {offline ? <div role="alert" className="alert alert-error">
        デーモンとの通信が途切れました。起動状態を確認して再読み込みしてください。
      </div> : !state ? <p role="status">読み込み中…</p> : !connected &&
        <div className="alert connection-warning">
          <span>{state.daemon.lastError || 'クラウドに接続していません。'}</span>
          {page !== 'connection' && <button onClick={() => navigate('connection')}>接続設定を開く</button>}
        </div>}
      {notice && <div className={'alert feedback' + (notice.error ? ' alert-error' : '')} role={notice.error ? 'alert' : 'status'}>
        <span>{notice.text}</span>
        <button className="icon-btn" aria-label="閉じる" onClick={() => setNotice(null)}><Icon name="close" /></button>
      </div>}
      {state && <>
        <div hidden={page !== 'timers'}>
          <Timers state={state} now={now} connected={!!connected} {...callbacks} />
        </div>
        <div hidden={page !== 'connection'}>
          <Preferences page="connection" hidden={page !== 'connection'} state={state} {...callbacks} onStop={() => setStopped(true)} />
        </div>
        {(page === 'local' || page === 'cloud') &&
          <Preferences page={page} state={state} {...callbacks} onStop={() => setStopped(true)} />}
        <Activity page={page === 'devices' || page === 'diagnostics' || page === 'history' ? page : null}
          state={state} nowMs={now} revision={revision} {...callbacks} />
      </>}
    </main>
  </div>;
}
