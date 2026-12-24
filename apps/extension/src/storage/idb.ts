import { openDB, type DBSchema } from 'idb';
import { dequal } from 'dequal/lite';
import { createInitialGameState } from '../core/game.ts';
import type { CentralTimer } from '@kancolle-notify/contract';
import type { FdiScreen, GameState } from '../core/types.ts';
import type { Slot, Slots } from '../sync/slots.ts';

export interface Session {
  id: string;
  initialized: boolean;
  manualRevision?: number;
  settingsRevision?: number;
  error?: string;
  attempts?: number;
  retryAt?: number;
}
export interface Runtime {
  session: Session;
  screen: FdiScreen;
  dismissed: boolean;
  tabId: number | null;
  manual: CentralTimer[];
  game: GameState;
  slots: Slots;
}

interface StateDB extends DBSchema {
  runtime: { key: string; value: Omit<Runtime, 'game' | 'slots' | 'manual'> };
  game: { key: keyof GameState; value: GameState[keyof GameState] };
  slots: { key: string; value: Slot };
  manual: { key: string; value: CentralTimer[] };
}

// 起動時に一度だけ読み込む。マスターは可変状態と別のキーに保持する。
const database = openDB<StateDB>('kancolle-notify-session', 1, {
  upgrade(db) {
    db.createObjectStore('runtime');
    db.createObjectStore('game');
    db.createObjectStore('slots');
    db.createObjectStore('manual');
  },
});
let saved: Runtime | undefined;

export async function restore(): Promise<Runtime | undefined> {
  const db = await database;
  const tx = db.transaction(['runtime', 'game', 'slots', 'manual']);
  const [meta, gameKeys, values, ids, slots, manual] = await Promise.all([
    tx.objectStore('runtime').get('current'),
    tx.objectStore('game').getAllKeys(),
    tx.objectStore('game').getAll(),
    tx.objectStore('slots').getAllKeys(),
    tx.objectStore('slots').getAll(),
    tx.objectStore('manual').get('current'),
  ]);
  if (!meta) return undefined;
  const game = Object.assign(createInitialGameState(), Object.fromEntries(gameKeys.map((k, i) => [k, values[i]])));
  saved = { ...meta, game, slots: Object.fromEntries(ids.map((id, i) => [id, slots[i]!])), manual: manual ?? [] };
  return { ...saved, slots: { ...saved.slots } };
}

// 枠の控えと未確定変更を同じレコードで確定する。通信中は取引を保持しない。
let writes = Promise.resolve();
export function persist(runtime: Runtime): Promise<void> {
  const snapshot = { ...runtime, slots: { ...runtime.slots } };
  const task = writes.then(async () => {
    const { game, slots, manual, ...meta } = snapshot;
    const keys = (Object.keys(game) as (keyof GameState)[]).filter(k =>
      k !== 'lastObservedAt' && k !== 'lastApi' && !dequal(game[k], saved?.game[k]));
    const changed = [...new Set([...Object.keys(saved?.slots ?? {}), ...Object.keys(slots)])]
      .filter(id => !dequal(saved?.slots[id], slots[id]));
    const saveMeta = !saved || !dequal(saved.session, meta.session) ||
      saved.screen !== meta.screen || saved.dismissed !== meta.dismissed || saved.tabId !== meta.tabId;
    const saveManual = !dequal(saved?.manual, manual);
    if (!keys.length && !changed.length && !saveMeta && !saveManual) return;
    const db = await database;
    const tx = db.transaction(['runtime', 'game', 'slots', 'manual'], 'readwrite');
    if (saveMeta) void tx.objectStore('runtime').put(meta, 'current');
    if (saveManual) void tx.objectStore('manual').put(manual, 'current');
    for (const key of keys) void tx.objectStore('game').put(game[key], key);
    for (const id of changed) {
      const slot = slots[id];
      if (slot) void tx.objectStore('slots').put(slot, id);
      else void tx.objectStore('slots').delete(id);
    }
    await tx.done;
    saved = snapshot;
  });
  writes = task.catch(() => {});
  return task;
}
