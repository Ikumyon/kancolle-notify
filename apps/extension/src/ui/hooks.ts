import { useCallback, useEffect, useState } from 'react';
import type { ExtensionViewSnapshot } from '../core/types.ts';
import type { ExtensionMessage, ViewReadResponse } from '../messaging/protocol.ts';

export function useClock(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

export async function sendBgMessage<T = { ok: boolean; error?: string; data?: unknown }>(
  msg: ExtensionMessage,
): Promise<T> {
  return chrome.runtime.sendMessage(msg) as Promise<T>;
}

export function useExtensionView(): {
  snapshot: ExtensionViewSnapshot | null;
  refresh: () => void;
} {
  const [snapshot, setSnapshot] = useState<ExtensionViewSnapshot | null>(null);

  const refresh = useCallback(() => {
    void sendBgMessage<ViewReadResponse>({ type: 'view-read' }).then((res) => {
      if (res?.ok) {
        setSnapshot(res.snapshot);
      }
    });
  }, []);

  useEffect(() => {
    refresh();
    const onMessage = (msg: { type?: string }) => {
      if (msg?.type === 'view-changed') {
        refresh();
      }
    };
    chrome.runtime.onMessage.addListener(onMessage);

    const port = chrome.runtime.connect({ name: 'keep-alive' });
    const pingId = setInterval(() => {
      try {
        port.postMessage('ping');
      } catch {
        // ignore
      }
    }, 20_000);

    return () => {
      chrome.runtime.onMessage.removeListener(onMessage);
      clearInterval(pingId);
      try {
        port.disconnect();
      } catch {
        // ignore
      }
    };
  }, [refresh]);

  return { snapshot, refresh };
}
