// ゲーム固有の状態復元・完了時刻計算は拡張だけで行う。
import { emptyGame, applyGameObservation, targetFor, fatigueFor, akashiFor, anchorageCompletionGroups } from './recovery';
import { defaultCalculationSettings } from './calculation-settings';
import type { CentralTimer, RepairProgress, TimerKind, TimerState, UpdateReason } from '../contracts';
import type { Activity, ApiData, CalculatedTimer, CalculationState, Observation } from './game';

export const calculationState = (settings = defaultCalculationSettings(), registry: Record<string, Activity> = {}): CalculationState => ({ game: emptyGame(), timers: {}, settings, registry, newActivities: new Set<string>() });
function updateTimer(s: CalculationState, timer: CalculatedTimer, newActivity = false) {
  s.timers[timer.id] = timer;
  if (newActivity) s.newActivities.add(timer.id);
}
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const num = (o: Observation, key: string) => Number(o.request[key]);
export function calculate(s: CalculationState, o: Observation, now = o.responseDate || o.observedAt) {
  s.newActivities = new Set();
  const wasReady = s.game.portReady;
  const g = s.game, rows = applyGameObservation(g, o, now), at = o.responseDate;
  const shipName = (id?: number | null) => g.shipMasters[g.ships[id ?? 0]?.api_ship_id]?.api_name || (id ? `艦ID ${id}` : '');
  const missionName = (id?: number) => g.missionMasters[id ?? 0]?.api_name || (id ? `遠征ID ${id}` : '');
  const set = (kind: TimerKind, slot: number, state: TimerState, endAt: number | null, subjectId: number | null = null, name = '', newActivity = false) => updateTimer(s, {
    id: `${kind}:${slot}`, kind, slot, state, endAt, subjectId, name, detail: {}, observedAt: o.observedAt }, newActivity);
  if (Array.isArray(rows.fleets)) for (const f of rows.fleets) if (f.api_id >= 2 && f.api_id <= 4 && Array.isArray(f.api_mission)) {
    const m = f.api_mission;
    set('expedition', f.api_id, m[0] === 0 ? 'empty' : positive(m[2]) ? 'active' : 'pending', m[0] > 0 && positive(m[2]) ? m[2] : null, m[1] || null, missionName(m[1]));
  }
  for (const kind of ['repair', 'build'] as const) if (Array.isArray(rows[kind])) for (const d of rows[kind]) if (d.api_id >= 1 && d.api_id <= 4) {
    const active = d.api_state > 0, complete = kind === 'build' && d.api_state === 3;
    const subject = kind === 'repair' ? d.api_ship_id : d.api_created_ship_id;
    set(kind, d.api_id, !active ? 'empty' : complete ? 'complete' : positive(d.api_complete_time) ? 'active' : 'pending',
      active && !complete && positive(d.api_complete_time) ? d.api_complete_time : null, subject || null,
      kind === 'repair' ? shipName(subject) : g.shipMasters[subject ?? 0]?.api_name || '');
  }
  const api = o.api, d = o.response.api_data as ApiData | undefined;
  if (api === 'api_req_mission/start') {
    const id = num(o, 'api_deck_id'), mission = num(o, 'api_mission_id');
    if (id >= 2 && id <= 4) { g.away[id] = true; set('expedition', id, positive(d?.api_complatetime) ? 'active' : 'pending',
      positive(d?.api_complatetime) ? d.api_complatetime : null, mission, missionName(mission), true); }
  }
  if (api === 'api_req_mission/return_instruction') {
    const id = num(o, 'api_deck_id'), m = d?.api_mission;
    if (id >= 2 && id <= 4) set('expedition', id, positive(m?.[2]) ? 'active' : 'pending', positive(m?.[2]) ? m[2] : null, m?.[1] || null, missionName(m?.[1]));
  }
  if (api === 'api_req_mission/result') {
    const id = num(o, 'api_deck_id');
    if (id >= 2 && id <= 4) { g.away[id] = false; set('expedition', id, 'complete', null); }
  }
  for (const [kind, prefix, field] of [['repair', 'api_req_nyukyo/', 'api_ndock_id'], ['build', 'api_req_kousyou/', 'api_kdock_id']] as const) {
    const start = kind === 'repair' ? 'start' : 'createship', speed = kind === 'repair' ? 'speedchange' : 'createship_speedchange';
    const id = num(o, field);
    if (id < 1 || id > 4 || !Number.isInteger(id)) continue;
    if (api === prefix + start || api === prefix + speed) {
      const dock = g[kind][id];
      const complete = dock?.api_state === (kind === 'repair' ? 0 : 3);
      const subject = kind === 'repair' ? dock?.api_ship_id || null : null;
      const endAt = !complete && positive(dock?.api_complete_time) ? dock.api_complete_time : null;
      set(kind, id, complete ? 'complete' : endAt ? 'active' : 'pending', endAt, subject, kind === 'repair' ? shipName(subject) : '', api === prefix + start);
    }
    if (kind === 'build' && api === prefix + 'getship' && !Array.isArray(rows.build)) set(kind, id, 'empty', null);
  }
  if (wasReady && !g.portReady) for (const [key, value] of Object.entries(s.registry)) {
    if (key.startsWith('fatigue:')) value.restart = true;
  }
  recompute(s, now);

}
export function recompute(s: CalculationState, now: number, settingsOnly = false) {
  for (let slot = 1; slot <= 4; slot++) {
    if (!s.game.fleets[slot] && !settingsOnly) continue;
    const f = fatigueFor(s.game, s.game.fleets[slot], targetFor(s.settings, slot));
    updateTimer(s, { id: `fatigue:${slot}`, kind: 'fatigue', slot, name: '疲労回復', subjectId: targetFor(s.settings, slot),
      startAt: f.detail?.startAt ?? null, ...f });
  }
  if (!settingsOnly) recomputeAnchorage(s, now);
}

export function recomputeAnchorage(s: CalculationState, now: number) {
  for (let slot = 1; slot <= 4; slot++) {
    const prediction = akashiFor(s.game, s.game.fleets[slot], now);
    updateTimer(s, { id: `akashi:${slot}`, kind: 'akashi', slot, name: '泊地修理', subjectId: null,
      startAt: prediction.detail.startAt ?? null, ...prediction });
  }
}

async function fingerprint(value: unknown) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

function anchorageEventText(ships: RepairProgress[], firstRecovery: boolean) {
  const lines = ships.map(ship => {
    const afterHp = firstRecovery ? ship.hp + ship.healedAt20 : ship.maxHp;
    return { name: ship.name, hp: `: HP ${ship.hp}→${afterHp} (+${afterHp - ship.hp})` };
  });
  const available = 200 - (lines.length - 1) - lines.reduce((total, line) => total + line.hp.length, 0);
  if (lines.reduce((total, line) => total + line.name.length, 0) <= available) {
    return lines.map(line => line.name + line.hp).join('\n');
  }
  const limit = Math.max(1, Math.floor(available / lines.length));
  return lines.map(({ name, hp }) => (name.length > limit ? `${name.slice(0, limit - 1)}…` : name) + hp).join('\n');
}
export async function timerUpdates(s: CalculationState, reason: UpdateReason = 'observation', onlyFatigue = false): Promise<CentralTimer[]> {
  const updates: CentralTimer[] = [];
  for (const t of Object.values(s.timers)) {
    if (onlyFatigue && t.kind !== 'fatigue') continue;
    const previous = s.registry[t.id];
    const active = t.state === 'active';
    const identity = await fingerprint([t.kind, t.slot, ['fatigue', 'akashi'].includes(t.kind) ? null : t.subjectId]);
    const startAt = (active && Number.isSafeInteger(t.startAt ?? t.detail?.startAt)) ? (t.startAt ?? t.detail?.startAt ?? null) : null;
    const rawEvents: Array<{ phase: string; endAt?: number | null; text?: string }> = [];
    if (t.kind === 'akashi' && active && t.detail?.ships?.length) {
      const firstAt = t.detail?.firstAt ?? 0;
      const ships = t.detail.ships;
      rawEvents.push({ phase: 'start', endAt: firstAt, text: anchorageEventText(ships, true) });

      for (const [finishTime, groupShips] of anchorageCompletionGroups(ships, firstAt)) {
        const groupId = await fingerprint(groupShips.map(ship => ship.id).sort((a, b) => a - b));
        rawEvents.push({ phase: `repair_${groupId.slice(0, 16)}`, endAt: finishTime, text: anchorageEventText(groupShips, false) });
      }
    } else {
      rawEvents.push({ phase: 'complete', endAt: active ? t.endAt : null });
    }

    const changedEnd = active && previous?.endAt != null && previous.endAt !== t.endAt;
    const changedStart = active && ['akashi', 'fatigue'].includes(t.kind) && previous?.startAt != null && previous.startAt !== startAt;
    const changedSubject = previous?.identity && previous.identity !== identity && t.subjectId != null && !['fatigue', 'akashi'].includes(t.kind);
    const fresh = !previous || reason === 'observation' && (s.newActivities.has(t.id) || active && (previous.closed || previous.restart || changedSubject || changedEnd || changedStart));
    const activityAt = t.kind === 'akashi' ? startAt : t.endAt;
    const stableId = active && activityAt !== null ? `${t.kind}-${t.slot}-${activityAt}` : crypto.randomUUID();
    const entry = fresh ? { activityId: stableId, closed: false, restart: false } : previous;
    if (active) {
      if (activityAt !== null) entry.activityId = stableId;
      entry.identity = identity; entry.closed = false; entry.restart = false; entry.endAt = t.endAt; entry.startAt = startAt;
    }
    if (reason === 'observation' && ['complete', 'empty', 'cancelled'].includes(t.state)) { entry.closed = true; entry.endAt = null; }
    s.registry[t.id] = entry;
    updates.push({ id: t.id, kind: t.kind, slot: t.slot, name: t.name || '', state: t.state,
      startAt,
      endAt: active ? t.endAt : null,
      events: rawEvents.map(e => ({
        id: entry.activityId + '-' + e.phase,
        phase: e.phase,
        endAt: active && Number.isSafeInteger(e.endAt) ? e.endAt ?? null : null,
        ...(e.text ? { text: e.text } : {})
      })) });
  }
  s.newActivities.clear();
  return updates;
}
