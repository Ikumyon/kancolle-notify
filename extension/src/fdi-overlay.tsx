import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { FdiEvaluation } from './core/fdi';

const OVERLAY_CSS = `
:host {
  all: initial;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Hiragino Sans", "Yu Gothic UI", sans-serif;
}
.kn-fdi-block {
  position: fixed;
  z-index: 2147483640;
  background: rgba(18, 22, 34, 0.88);
  border: 2px solid #f59e0b;
  border-radius: 10px;
  padding: 12px 14px;
  color: #f8fafc;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.55);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  box-sizing: border-box;
  pointer-events: auto;
}
.kn-fdi-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}
.kn-fdi-badge {
  font-size: 11px;
  font-weight: 700;
  color: #111827;
  background: #f59e0b;
  padding: 2px 7px;
  border-radius: 999px;
}
.kn-fdi-screen {
  font-size: 11px;
  color: #fde68a;
  font-weight: 600;
}
.kn-fdi-list {
  margin: 0 0 10px;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 110px;
  overflow-y: auto;
}
.kn-fdi-item {
  font-size: 11px;
  line-height: 1.35;
  color: #e2e8f0;
  background: rgba(255, 255, 255, 0.07);
  border-left: 3px solid #ef4444;
  border-radius: 4px;
  padding: 4px 6px;
}
.kn-fdi-fleet {
  font-weight: 700;
  color: #fca5a5;
}
.kn-fdi-btn-dismiss {
  width: 100%;
  background: #f59e0b;
  color: #111827;
  border: none;
  border-radius: 6px;
  padding: 7px 10px;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}
.kn-fdi-btn-dismiss:hover {
  background: #fbbf24;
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

  return {
    left: Math.round(rect.right - width - marginX),
    top: Math.round(rect.bottom - height - marginY),
    width,
    height,
  };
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
  const screenLabel = fdi.screen === 'expedition' ? '遠征決定ガード' : '出撃決定ガード';

  const handleDismiss = () => {
    void chrome.runtime.sendMessage({ type: 'fdi-dismiss' }).catch(() => {});
  };

  return (
    <div
      className="kn-fdi-block"
      role="dialog"
      style={{
        left: `${boxRect.left}px`,
        top: `${boxRect.top}px`,
        width: `${boxRect.width}px`,
        minHeight: `${boxRect.height}px`,
      }}
    >
      <div>
        <div className="kn-fdi-header">
          <span className="kn-fdi-badge">FDI 進発安全機構</span>
          <span className="kn-fdi-screen">{screenLabel}</span>
        </div>
        <ul className="kn-fdi-list">
          {fdi.alerts.map((alert) => (
            <li key={alert.deckId} className="kn-fdi-item">
              <span className="kn-fdi-fleet">第{alert.deckId}艦隊: </span>
              <span>{alert.reasons.join(' / ')}</span>
            </li>
          ))}
        </ul>
      </div>
      <button type="button" className="kn-fdi-btn-dismiss" onClick={handleDismiss}>
        確認して一時解除
      </button>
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
