import React, { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { HEAVY_DAMAGE_REASON } from '../core/fdi.ts';
import type { FdiEvaluation } from '../core/types.ts';
import type { FdiReadResponse } from '../messaging/protocol.ts';

const OVERLAY_CSS = `
:host {
  all: initial;
  font-family: system-ui, 'Segoe UI', 'Yu Gothic UI', 'Hiragino Sans', sans-serif;
}
*, *::before, *::after {
  box-sizing: border-box;
}
.kn-fdi-backdrop {
  position: fixed;
  z-index: 2147483640;
  display: grid;
  grid-template-rows: minmax(0, 1fr);
  align-items: end;
  justify-items: end;
  pointer-events: auto;
}
.kn-fdi-card {
  width: min(240px, 100%);
  padding: 14px;
  border-radius: 13px;
  background: #20242a;
  color: #f6f8fa;
  font-size: 13px;
  line-height: 22px;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 10px 24px -9px #16283955, 0 2px 5px #16283920;
  transform-origin: bottom right;
}
.kn-fdi-title, .kn-fdi-danger {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 700;
  font-size: 15px;
}
.kn-fdi-title {
  padding-bottom: 11px;
  border-bottom: 1px solid #434952;
}
.kn-fdi-danger {
  color: #ff958a;
}
.kn-fdi-card svg {
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.kn-fdi-list {
  margin: 0 0 4px;
  padding: 0;
  list-style: none;
  max-height: 215px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: #717d89 transparent;
}
.kn-fdi-list li {
  display: grid;
  gap: 3px;
  padding: 11px 0;
  overflow-wrap: anywhere;
}
.kn-fdi-list li + li {
  border-top: 1px solid #3c424b;
}
.kn-fdi-deck {
  font-size: 12px;
  color: #c1ccd8;
}
.kn-fdi-rail {
  --inset: 2px;
  --thumb-size: 24px;
  --travel: 0px;
  --rail-radius: 8px;
  --rail-border: 1px;
  --rail-base: #353c45;
  position: relative;
  display: grid;
  place-items: center;
  isolation: isolate;
  min-height: 30px;
  overflow: hidden;
  border: var(--rail-border) solid rgba(237, 242, 255, 0.18);
  border-radius: var(--rail-radius);
  background: #596676;
  background-clip: padding-box;
  user-select: none;
  -webkit-user-select: none;
  touch-action: none;
}
.kn-fdi-rail-rest {
  position: absolute;
  z-index: -1;
  inset: 0 0 0 var(--travel);
  border-radius: calc(var(--rail-radius) - var(--rail-border));
  background: var(--rail-base);
  box-shadow: inset 0 1px 4px rgba(0, 0, 0, 0.28);
  transition: left 180ms ease-out;
  pointer-events: none;
}
.kn-fdi-rail-label {
  padding-inline: calc(var(--thumb-size) + var(--inset));
  text-align: center;
  color: #edf1f9;
  font-size: 11.5px;
  font-weight: 650;
  line-height: 1.3;
  pointer-events: none;
}
.kn-fdi-thumb {
  position: absolute;
  inset-inline-start: var(--inset);
  top: 50%;
  display: grid;
  place-items: center;
  width: var(--thumb-size);
  height: var(--thumb-size);
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: #eef3f7;
  box-shadow: 0 2px 8px rgba(2, 5, 10, 0.35);
  color: #222b36;
  cursor: grab;
  transform: translate(var(--travel), -50%);
  transition: transform 180ms ease-out;
  touch-action: none;
}
.kn-fdi-thumb:focus-visible {
  outline: 2px solid #2563ae;
  outline-offset: -2px;
}
.kn-fdi-thumb:disabled {
  opacity: 0.6;
  cursor: wait;
}
.kn-fdi-thumb-arrow {
  width: 12px;
  height: 2px;
  background: currentColor;
  border-radius: 2px;
  position: relative;
  pointer-events: none;
}
.kn-fdi-thumb-arrow::after {
  content: '';
  position: absolute;
  right: 0;
  top: 50%;
  width: 6px;
  height: 6px;
  border-top: 2px solid;
  border-right: 2px solid;
  border-radius: 1px;
  transform: translateY(-50%) rotate(45deg);
}
.kn-fdi-rail.is-dragging .kn-fdi-thumb,
.kn-fdi-rail.is-dragging .kn-fdi-rail-rest {
  transition: none;
}
.kn-fdi-rail.is-dragging .kn-fdi-thumb {
  cursor: grabbing;
}
@media (prefers-reduced-motion: reduce) {
  .kn-fdi-thumb,
  .kn-fdi-rail-rest {
    transition: none;
  }
}
`;

function computeDecisionAreaRect(canvas: HTMLCanvasElement): {
  left: number;
  top: number;
  width: number;
  height: number;
  scale: number;
} | null {
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 200 || rect.height < 120) {
    return null;
  }
  const width = Math.max(240, Math.round(rect.width * 0.34));
  const height = Math.max(150, Math.round(rect.height * 0.32));
  const marginX = Math.round(rect.width * 0.02);
  const marginY = Math.round(rect.height * 0.02);
  const left = Math.round(rect.right - width - marginX);
  const top = Math.round(rect.bottom - height - marginY);
  const scale = Math.min(2.0, Math.max(1.0, (rect.width / 1200) * 1.4));
  return { left, top, width, height, scale };
}

function DismissSlider({ onDismiss }: { onDismiss: () => Promise<void> }) {
  const railRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    distance: number;
    scale: number;
  } | null>(null);
  const [pending, setPending] = useState(false);

  function resetSlider(rail: HTMLDivElement | null) {
    dragRef.current = null;
    rail?.classList.remove('is-dragging');
    rail?.style.setProperty('--travel', '0px');
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
    const rail = railRef.current;
    if (!rail || dragRef.current || pending || !event.isPrimary || event.button !== 0) {
      return;
    }
    const thumb = event.currentTarget;
    const distance = rail.clientWidth - thumb.offsetWidth - 2 * thumb.offsetLeft;
    if (distance <= 0) {
      return;
    }
    const scale = rail.clientWidth > 0 ? rail.getBoundingClientRect().width / rail.clientWidth : 1;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      distance,
      scale: scale > 0 ? scale : 1,
    };
    rail.classList.add('is-dragging');
    thumb.setPointerCapture(event.pointerId);
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    const active = dragRef.current;
    const rail = railRef.current;
    if (!active || active.pointerId !== event.pointerId || !rail) {
      return;
    }
    const deltaX = (event.clientX - active.startX) / active.scale;
    const travel = Math.max(0, Math.min(active.distance, deltaX));
    rail.style.setProperty('--travel', `${travel}px`);
  }

  function handleCancel(event: ReactPointerEvent<HTMLButtonElement>) {
    if (dragRef.current?.pointerId !== event.pointerId) {
      return;
    }
    resetSlider(railRef.current);
  }

  async function handlePointerUp(event: ReactPointerEvent<HTMLButtonElement>) {
    const active = dragRef.current;
    const rail = railRef.current;
    if (!active || active.pointerId !== event.pointerId || !rail) {
      return;
    }
    const rect = rail.getBoundingClientRect();
    const deltaX = (event.clientX - active.startX) / active.scale;
    const inVerticalRange = event.clientY >= rect.top - 12 && event.clientY <= rect.bottom + 12;

    if (deltaX < active.distance || !inVerticalRange) {
      resetSlider(rail);
      return;
    }

    rail.style.setProperty('--travel', `${active.distance}px`);
    dragRef.current = null;
    rail.classList.remove('is-dragging');
    setPending(true);
    try {
      await onDismiss();
    } catch {
      // 通信失敗時はオーバーレイを維持して再操作できるようにする
    } finally {
      rail.style.setProperty('--travel', '0px');
      setPending(false);
    }
  }

  return (
    <div ref={railRef} className="kn-fdi-rail">
      <div className="kn-fdi-rail-rest" aria-hidden="true" />
      <span id="kn-fdi-slide-label" className="kn-fdi-rail-label">
        スライドして解除
      </span>
      <button
        type="button"
        className="kn-fdi-thumb"
        aria-labelledby="kn-fdi-slide-label"
        disabled={pending}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => void handlePointerUp(e)}
        onPointerCancel={handleCancel}
        onLostPointerCapture={handleCancel}
      >
        <span className="kn-fdi-thumb-arrow" aria-hidden="true" />
      </button>
    </div>
  );
}

function FdiOverlayApp() {
  const [fdi, setFdi] = useState<FdiEvaluation | null>(null);
  const [area, setArea] = useState<ReturnType<typeof computeDecisionAreaRect>>(null);

  useEffect(() => {
    void chrome.runtime
      .sendMessage({ type: 'fdi-read' })
      .then((res: FdiReadResponse | undefined) => {
        if (res?.ok) setFdi(res.fdi);
      })
      .catch(() => {});

    const onMessage = (msg: { type?: string; fdi?: FdiEvaluation }) => {
      if (msg?.type === 'fdiSnapshot' && msg.fdi) {
        setFdi(msg.fdi);
      }
    };
    chrome.runtime.onMessage.addListener(onMessage);

    const updateRect = () => {
      const canvas = document.querySelector('canvas');
      setArea(canvas ? computeDecisionAreaRect(canvas) : null);
    };
    updateRect();
    window.addEventListener('resize', updateRect);
    const observer = new MutationObserver(updateRect);
    observer.observe(document.documentElement, { childList: true, subtree: true });

    return () => {
      chrome.runtime.onMessage.removeListener(onMessage);
      window.removeEventListener('resize', updateRect);
      observer.disconnect();
    };
  }, []);

  if (!fdi?.shouldBlock || !area) {
    return null;
  }

  const guardTitle = fdi.screen === 'expedition' ? '遠征ガード' : '出撃ガード';

  return (
    <div
      className="kn-fdi-backdrop"
      style={{
        left: `${area.left}px`,
        top: `${area.top}px`,
        width: `${area.width}px`,
        height: `${area.height}px`,
      }}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <section
        className="kn-fdi-card"
        role="dialog"
        aria-labelledby="kn-fdi-title"
        style={{ transform: `scale(${area.scale})` }}
      >
        <div id="kn-fdi-title" className="kn-fdi-title">
          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 2 3 6v5q0 7 9 11 9-4 9-11V6Z M12 8v4m0 3v.2" />
          </svg>
          {guardTitle}
        </div>
        <ul className="kn-fdi-list">
          {fdi.alerts.map((a) => (
            <li key={a.deckId}>
              <strong className="kn-fdi-deck">第{a.deckId}艦隊</strong>
              {a.reasons.includes(HEAVY_DAMAGE_REASON) && (
                <strong className="kn-fdi-danger">
                  <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M12 3 22 21H2Z M12 10v4m0 3v.3" />
                  </svg>
                  {HEAVY_DAMAGE_REASON}
                </strong>
              )}
              {a.reasons.map(reason => reason === HEAVY_DAMAGE_REASON ? null : (
                <span key={reason}>{reason}</span>
              ))}
            </li>
          ))}
        </ul>
        <DismissSlider
          key={fdi.screen}
          onDismiss={async () => {
            await chrome.runtime.sendMessage({ type: 'fdi-dismiss' });
          }}
        />
      </section>
    </div>
  );
}

export default defineContentScript({
  matches: [
    '*://*.dmm.com/*',
    '*://*.dmm.co.jp/*',
    '*://*.kancolle-server.com/*',
    '*://osapi.dmm.com/*',
  ],
  allFrames: true,
  runAt: 'document_start',
  main() {
    const mount = () => {
      if (document.getElementById('kn-fdi-host')) return;
      const host = document.createElement('div');
      host.id = 'kn-fdi-host';
      (document.body ?? document.documentElement).appendChild(host);
      const shadow = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = OVERLAY_CSS;
      const rootEl = document.createElement('div');
      shadow.appendChild(style);
      shadow.appendChild(rootEl);
      createRoot(rootEl).render(<FdiOverlayApp />);
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', mount, { once: true });
    } else {
      mount();
    }
  },
});
