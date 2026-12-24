import type { ExtensionViewSnapshot } from './types.ts';

const labels = {
  expedition: '遠征', repair: '入渠', build: '建造', akashi: '泊地', fatigue: '疲労', manual: '手動',
};

export interface UpcomingNotification {
  id: string;
  title: string;
  description: string;
  notifyAt: number;
  endAt: number;
  link: string | null;
  estimated: boolean;
}

export function upcomingNotifications(view: ExtensionViewSnapshot, now: number) {
  const settings = view.cloudSettings;
  const remote = view.notificationTimers;
  const local = view.timers.concat(view.manualTimers);
  const changing = (id: string) => {
    const status = view.timerStatuses[id];
    return status && status !== 'confirmed' && status !== 'unconfirmed';
  };
  const timers = remote === null ? local : [
    ...remote.filter(t => !changing(t.id)),
    ...view.timers.filter(t => changing(t.id)),
  ];
  const result: UpcomingNotification[] = [];
  for (const timer of timers) {
    const { kind, slot, name, events } = timer;
    if (timer.state !== 'active' || (kind !== 'manual' && !settings.categories[kind])) continue;
    const dock = kind === 'repair' || kind === 'build';
    const target = slot === null ? '予約' : dock ? '#' + slot : '第' + slot + '艦隊';
    const link = slot === null ? null : (dock ? kind === 'repair' ? 'ndock:' : 'kdock:' : 'fleet:') + slot;
    const offset = kind === 'expedition' || kind === 'repair' ? settings.offsetSec * 1000 : 0;
    const confirmed = remote !== null && !changing(timer.id);
    if (confirmed && timer.notifyAt === null) continue;
    for (const event of events) {
      if (event.endAt === null) continue;
      // notifyAt already includes the offset. Anchorage has multiple independent events.
      const scheduled = confirmed && events.length === 1 ? timer.notifyAt : undefined;
      const notifyAt = scheduled ?? event.endAt + offset;
      if (notifyAt <= now || (confirmed && timer.notifyAt && notifyAt < timer.notifyAt)) continue;
      let description = name || labels[kind];
      if (kind === 'build' && settings.hideBuildName) description = '艦名非表示';
      if (kind === 'akashi') {
        const ships = event.text || view.akashiDetails[slot!]?.ships.map(s => s.name).join('・');
        description = [event.phase === 'start' ? '20分修理' : '全快', ships].filter(Boolean).join(' · ');
      }
      result.push({
        id: timer.id + ':' + event.id, title: labels[kind] + ' ' + target, description,
        notifyAt, endAt: event.endAt, link,
        estimated: !confirmed || timer.notifyAt === undefined || view.timerStatuses[timer.id] === 'unconfirmed',
      });
    }
  }
  return result.sort((a, b) => a.notifyAt - b.notifyAt);
}
