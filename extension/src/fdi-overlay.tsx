import { StrictMode, useEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import type { FdiEvaluation } from './core/fdi';

const OVERLAY_CSS = `
:host {
  all: initial;
  font-family: system-ui, "Yu Gothic UI", "Hiragino Sans", sans-serif;
}
*, *::before, *::after { box-sizing: border-box; }

.kn-fdi-block {
  position: fixed;
  z-index: 2147483640;
  display: grid;
  align-items: end;
  justify-items: end;
  pointer-events: auto;
}

.fdi-list {
  display: grid;
  gap: 4px;
  max-height: 110px;
  overflow-y: auto;
  margin: 0;
  padding: 0;
  list-style: none;
}

.fdi-card {
  width: min(240px, 100%);
  padding: 8px;
  display: grid;
  gap: 6px;
  transform-origin: bottom right;
  color: #f4f7fc;
  background: linear-gradient(150deg, rgb(30 39 57 / 87%), rgb(14 20 33 / 89%));
  border: 1px solid rgb(226 234 250 / 24%);
  border-radius: 14px;
  box-shadow: 0 3px 10px rgb(4 8 16 / 24%), inset 0 1px rgb(255 255 255 / 8%);
  backdrop-filter: blur(3px);
}

.reason {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 0;
  padding: 4px 8px;
  background: rgb(248 250 255 / 7%);
  border: 1px solid rgb(248 250 255 / 9%);
  border-radius: 9px;
  font-size: 14px;
  line-height: 1.45;
}

.reason::before {
  content: "";
  flex: 0 0 3px;
  height: 16px;
  border-radius: 3px;
  background: #ff9495;
}

.reason strong { font-weight: 700; }

.rail {
  --inset: 2px;
  --thumb-size: 24px;
  --travel: 0px;
  --rail-radius: 8px;
  --rail-border: 1px;
  --rail-navy: #171e2c;
  position: relative;
  display: grid;
  place-items: center;
  isolation: isolate;
  min-height: 30px;
  overflow: hidden;
  border: var(--rail-border) solid rgb(237 242 255 / 16%);
  border-radius: var(--rail-radius);
  background: linear-gradient(90deg, rgb(246 180 83 / 12%), rgb(246 180 83 / 31%)), var(--rail-navy);
  background-clip: padding-box;
  user-select: none;
  -webkit-user-select: none;
  touch-action: none;
}

.rail-rest {
  position: absolute;
  z-index: -1;
  inset: 0 0 0 var(--travel);
  border-radius: calc(var(--rail-radius) - var(--rail-border));
  background: var(--rail-navy);
  box-shadow: inset 0 1px 4px rgb(0 0 0 / 24%);
  transition: left 180ms ease-out;
  pointer-events: none;
}

.rail-label {
  padding-inline: calc(var(--thumb-size) + var(--inset));
  text-align: center;
  color: #edf1f9;
  font-size: 14px;
  font-weight: 650;
  line-height: 1.35;
  pointer-events: none;
}

.thumb {
  position: absolute;
  inset-inline-start: var(--inset);
  top: 50%;
  display: grid;
  place-items: center;
  width: var(--thumb-size);
  height: var(--thumb-size);
  padding: 0;
  border: 1px solid rgb(255 242 205 / 68%);
  border-radius: 5px;
  background: linear-gradient(#ffcf7c, #f2a844);
  box-shadow: 0 2px 8px rgb(2 5 10 / 32%);
  color: #231708;
  cursor: grab;
  transform: translate(var(--travel), -50%);
  transition: transform 180ms ease-out;
  touch-action: none;
}

.thumb:focus-visible { outline: 2px solid #fff1cd; outline-offset: -2px; }

.thumb-arrow {
  width: 14px;
  height: 2px;
  background: currentColor;
  border-radius: 2px;
  position: relative;
  pointer-events: none;
}

.thumb-arrow::after {
  content: "";
  position: absolute;
  right: 0;
  top: 50%;
  width: 7px;
  height: 7px;
  border-top: 2px solid;
  border-right: 2px solid;
  border-radius: 1px;
  transform: translateY(-50%) rotate(45deg);
}

.rail.is-dragging .thumb,
.rail.is-dragging .rail-rest { transition: none; }

.rail.is-dragging .thumb { cursor: grabbing; }

@media (prefers-reduced-motion: reduce) {
  .thumb, .rail-rest { transition: none; }
}
`;

let latestFdi: FdiEvaluation | null = null;
const listeners = new Set<(val: FdiEvaluation | null) => void>();

function updateFdi(next: FdiEvaluation | null) {
  latestFdi = next;
  for (const fn of listeners) fn(next);
}

chrome.runtime.onMessage.addListener((message: { type?: string; fdi?: FdiEvaluation }) => {
  if (message?.type === 'fdiSnapshot' && message.fdi) {
    updateFdi(message.fdi);
  }
});

async function refreshFdi() {
  try {
    const res = (await chrome.runtime.sendMessage({ type: 'fdi-read' })) as
      | { value?: FdiEvaluation }
      | undefined;
    if (res?.value) updateFdi(res.value);
  } catch {
    // 拡張更新中などは無視
  }
}

interface BoxRect {
  left: number;
  top: number;
  width: number;
  height: number;
  scale: number;
}

function computeDecisionAreaRect(): BoxRect | null {
  const canvas = document.querySelector('canvas');
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 200 || rect.height < 120) return null;

  // ゲーム画面(1200x720比率)の右下「出撃開始 / 遠征開始」ボタン付近をピンポイントで覆う
  const width = Math.max(240, Math.round(rect.width * 0.34));
  const height = Math.max(150, Math.round(rect.height * 0.32));
  const marginX = Math.round(rect.width * 0.02);
  const marginY = Math.round(rect.height * 0.02);
  const scale = Math.max(1.5, Math.min(2.0, (rect.width / 1200) * 1.5));

  return {
    left: Math.round(rect.right - width - marginX),
    top: Math.round(rect.bottom - height - marginY),
    width,
    height,
    scale,
  };
}

function DismissSlider() {
  const railRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; startX: number; distance: number; scale: number } | null>(null);
  const [pending, setPending] = useState(false);

  function start(event: PointerEvent<HTMLButtonElement>) {
    const rail = railRef.current;
    if (!rail || drag.current || pending || !event.isPrimary || event.button !== 0) return;

    const thumb = event.currentTarget;
    const distance = rail.clientWidth - thumb.offsetWidth - 2 * thumb.offsetLeft;
    if (distance <= 0) return;

    const scale = rail.clientWidth > 0 ? rail.getBoundingClientRect().width / rail.clientWidth : 1;
    drag.current = { pointerId: event.pointerId, startX: event.clientX, distance, scale };
    rail.classList.add('is-dragging');
    thumb.setPointerCapture(event.pointerId);
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;

    const deltaX = (event.clientX - active.startX) / active.scale;
    const travel = Math.max(0, Math.min(active.distance, deltaX));
    railRef.current?.style.setProperty('--travel', `${travel}px`);
  }

  function cancel(event: PointerEvent<HTMLButtonElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;

    drag.current = null;
    railRef.current?.classList.remove('is-dragging');
    railRef.current?.style.setProperty('--travel', '0px');
  }

  async function finish(event: PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    const rail = railRef.current;
    if (!active || active.pointerId !== event.pointerId || !rail) return;

    const { top, bottom } = rail.getBoundingClientRect();
    const deltaX = (event.clientX - active.startX) / active.scale;
    if (deltaX < active.distance || event.clientY < top - 12 || event.clientY > bottom + 12) {
      cancel(event);
      return;
    }

    rail.style.setProperty('--travel', `${active.distance}px`);
    drag.current = null;
    rail.classList.remove('is-dragging');
    setPending(true);
    try {
      await chrome.runtime.sendMessage({ type: 'fdi-dismiss' });
    } catch {
      // 通信に失敗した場合は警告を残し、再操作できるようにする。
    } finally {
      rail.style.setProperty('--travel', '0px');
      setPending(false);
    }
  }

  return (
    <div className="rail" ref={railRef}>
      <div className="rail-rest" aria-hidden="true" />
      <span id="kn-fdi-slide-label" className="rail-label">スライドして解除</span>
      <button type="button" className="thumb" aria-labelledby="kn-fdi-slide-label" disabled={pending}
        onPointerDown={start} onPointerMove={move} onPointerUp={finish}
        onPointerCancel={cancel} onLostPointerCapture={cancel}>
        <span className="thumb-arrow" aria-hidden="true" />
      </button>
    </div>
  );
}

function FdiOverlayApp() {
  const [fdi, setFdi] = useState<FdiEvaluation | null>(latestFdi);
  const [boxRect, setBoxRect] = useState<BoxRect | null>(() => computeDecisionAreaRect());

  useEffect(() => {
    listeners.add(setFdi);
    void refreshFdi();
    return () => {
      listeners.delete(setFdi);
    };
  }, []);

  useEffect(() => {
    const syncRect = () => setBoxRect(computeDecisionAreaRect());
    syncRect();
    window.addEventListener('resize', syncRect);
    const observer = new MutationObserver(syncRect);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    return () => {
      window.removeEventListener('resize', syncRect);
      observer.disconnect();
    };
  }, [fdi?.shouldBlock]);

  if (!fdi?.shouldBlock || !boxRect) return null;
  return (
    <div
      className="kn-fdi-block"
      onClick={event => {
        event.preventDefault();
        event.stopPropagation();
      }}
      style={{
        left: `${boxRect.left}px`,
        top: `${boxRect.top}px`,
        width: `${boxRect.width}px`,
        minHeight: `${boxRect.height}px`,
      }}
    >
      <section className="fdi-card" role="dialog"
        aria-label={fdi.screen === 'expedition' ? '遠征ガード' : '出撃ガード'}
        style={{ transform: `scale(${boxRect.scale})` }}>
        <ul className="fdi-list">
          {fdi.alerts.map((alert) => (
            <li key={alert.deckId} className="reason">
              <span><strong>第{alert.deckId}艦隊：</strong>{alert.reasons.join(' / ')}</span>
            </li>
          ))}
        </ul>
        <DismissSlider key={fdi.screen} />
      </section>
    </div>
  );
}

function mountFdiOverlay() {
  if (document.getElementById('kn-fdi-host')) return;
  const host = document.createElement('div');
  host.id = 'kn-fdi-host';
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = OVERLAY_CSS;
  shadow.appendChild(style);
  const root = document.createElement('div');
  shadow.appendChild(root);
  (document.body ?? document.documentElement).appendChild(host);
  createRoot(root).render(
    <StrictMode>
      <FdiOverlayApp />
    </StrictMode>
  );
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountFdiOverlay, { once: true });
} else {
  mountFdiOverlay();
}
void refreshFdi();
