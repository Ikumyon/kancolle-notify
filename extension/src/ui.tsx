import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { RuntimeCommands, TimerKind } from './contracts';

export const timerLabels: Record<TimerKind, string> = {
  expedition: '遠征', repair: '入渠', build: '建造', akashi: '泊地修理', fatigue: '疲労回復',
};

export function mount(component: ReactNode) {
  createRoot(document.getElementById('app')!).render(component);
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export async function call<K extends keyof RuntimeCommands>(
  type: K, payload: RuntimeCommands[K]['payload'],
): Promise<RuntimeCommands[K]['result']> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      chrome.runtime.sendMessage({ type, ...payload }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('応答タイムアウト。拡張機能を再読み込みしてください。')), 20000);
      }),
    ]);
    if (response?.error) throw new Error(response.error);
    if (!response || !Object.hasOwn(response, 'value')) throw new Error('拡張機能から応答がありません。');
    return response.value;
  } finally {
    clearTimeout(timer);
  }
}

export function useLiveView<K extends 'popup' | 'view'>(type: K) {
  const [snapshot, setSnapshot] = useState<{ data: RuntimeCommands[K]['result']; receivedAt: number }>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    let busy = false;
    let pending = false;
    async function refresh() {
      if (busy) {
        pending = true;
        return;
      }
      busy = true;
      try {
        const data = await call(type, {});
        if (active) {
          setSnapshot({ data, receivedAt: performance.now() });
          setError('');
        }
      } catch (error) {
        if (active) setError(errorText(error));
      } finally {
        busy = false;
        if (pending && active) {
          pending = false;
          void refresh();
        }
      }
    }
    const onMessage = (message: { type?: string }) => {
      if (message?.type === 'view-changed') void refresh();
    };
    chrome.runtime.onMessage.addListener(onMessage);
    let port: chrome.runtime.Port | undefined;
    function connect() {
      const connected = chrome.runtime.connect({ name: 'keep-alive' });
      port = connected;
      connected.onDisconnect.addListener(() => {
        if (port === connected) port = undefined;
      });
    }
    connect();
    const keepAlive = setInterval(() => {
      if (port) port.postMessage('ping');
      else {
        connect();
        void refresh();
      }
    }, 20000);
    void refresh();
    return () => {
      active = false;
      chrome.runtime.onMessage.removeListener(onMessage);
      clearInterval(keepAlive);
      port?.disconnect();
    };
  }, [type]);
  return { snapshot, error };
}

export function useClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
