import { useEffect, useState } from 'react';
import type { ExtensionViews } from '../core/types.ts';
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

export function useExtensionView<K extends keyof ExtensionViews>(view: K) {
  const [snapshot, setSnapshot] = useState<ExtensionViews[K] | null>(null);
  useEffect(() => {
    let revision = 0;
    function refresh() {
      const requested = ++revision;
      void sendBgMessage<ViewReadResponse<K>>({ type: 'view-read', view }).then(res => {
        if (requested === revision && res?.ok) setSnapshot(res.snapshot);
      });
    }
    const onMessage = (msg: { type?: string; settings?: boolean }) => {
      if (msg.type === 'view-changed' && (view !== 'settings' || msg.settings)) refresh();
    };
    chrome.runtime.onMessage.addListener(onMessage);
    refresh();
    return () => {
      revision++;
      chrome.runtime.onMessage.removeListener(onMessage);
    };
  }, [view]);
  return { snapshot };
}
