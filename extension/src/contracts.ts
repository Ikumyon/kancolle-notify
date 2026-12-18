export const fleetSlots = [1, 2, 3, 4] as const;
export const timerKinds = ['expedition', 'repair', 'build', 'akashi', 'fatigue'] as const;
export type TimerKind = typeof timerKinds[number];
export type TimerState = 'active' | 'pending' | 'complete' | 'empty' | 'cancelled';
export type SendStatus = 'queued' | 'sending' | 'sent' | 'retry' | 'stopped';
export type UpdateReason = 'observation' | 'settings';

export interface CalculationSettings {
  fatigueTarget: number;
  fatiguePresets: number[];
  fatigueTargets: Record<number, number | null>;
}

export interface PortSupply {
  placed: boolean;
  supplied: boolean;
  undamaged: boolean;
  condOk: boolean;
  notAway: boolean;
  valid: boolean;
  boost: number;
  shipId: number | null;
  isKai: boolean;
  reason: string;
}

export interface RepairShip {
  id: number;
  name: string;
  hp: number;
  maxHp: number;
  repairMs: number;
  timeMod?: number;
}

export interface RepairProgress extends RepairShip {
  finishAt: number;
  healedAt20: number;
  hpNow: number;
  nextAt: number | null;
}

export interface TimerDetail {
  reason?: string;
  anchorageEligible?: boolean;
  startAt?: number;
  firstAt?: number;
  ships?: RepairProgress[];
  cycleMs?: number;
  timeMod?: number;
  target?: number | null;
  minCond?: number;
  portSupply?: PortSupply;
  stoppedAt49?: boolean;
  simMinutes?: number;
}

export interface Prediction {
  state: TimerState;
  endAt: number | null;
  detail: TimerDetail;
}

export interface TimerEvent {
  id: string;
  phase: string;
  endAt: number | null;
  text?: string;
}

export interface CentralTimer {
  id: string;
  kind: TimerKind;
  slot: number;
  name: string;
  state: TimerState;
  startAt: number | null;
  endAt: number | null;
  events: TimerEvent[];
}

export interface CentralUpdate {
  observedAt: number | null;
  reason: UpdateReason;
  timers: CentralTimer[];
}

export interface Receipt {
  status: SendStatus;
  observedAt: number | null;
  reason: UpdateReason;
  error?: string;
  receivedAt?: number;
}

export interface ObservationView {
  configured: boolean;
  collector: boolean;
  error: string;
  observedAt: number | null;
  hideBuildName: boolean;
  timers: Record<string, { data: CentralTimer; observationId: string }>;
  updates: Array<CentralUpdate & { observationId: string }>;
  receipts: Record<string, Receipt>;
}

export interface FleetView {
  slot: number;
  name: string;
  mission: number[] | null;
  missionName: string;
  minCond: number | null;
  target: number | null;
  fatigue: Prediction;
  portSupply: PortSupply;
  ships: Array<{ id: number; name: string; hp?: number; maxHp?: number; cond?: number }>;
}

export interface DockView {
  slot: number;
  name: string;
  state: number | null;
  endAt: number | null;
}

export interface DashboardView {
  configured: boolean;
  collector: boolean;
  observedAt: number | null;
  now: number;
  error: string;
  settings: CalculationSettings;
  fleets: FleetView[];
  repair: DockView[];
  build: DockView[];
  akashi: Array<Prediction & { slot: number }>;
  sending: number;
  latestReceipt?: Receipt;
  fdi?: {
    enabled: boolean;
    guardAnchorageRepair: boolean;
    guardFatigue: boolean;
    manualLockedFleets: number[];
    lockedSlots: number[];
  };
}

export interface Connection {
  url: string;
  token: string;
}

export const providers = ['discord', 'telegram'] as const;
export interface NotificationSettings {
  offsetSec: number;
  hideBuildName: boolean;
  providers: Record<typeof providers[number], boolean>;
  categories: Record<TimerKind, boolean>;
}

export type ManualCommand = { name: string; requestId: string } &
  ({ minutes: number } | { endAt: number });

export interface Reservation {
  id: string;
  name: string;
  endAt: number | null;
  state: TimerState;
}

export interface RuntimeCommands {
  view: { payload: {}; result: ObservationView };
  popup: { payload: {}; result: DashboardView };
  connection: { payload: {}; result: Connection };
  configure: { payload: Connection; result: { ok: true } };
  'calculation-settings': { payload: { patch?: Partial<CalculationSettings> }; result: CalculationSettings };
  settings: { payload: { patch?: NotificationSettings }; result: NotificationSettings };
  'manual-list': { payload: {}; result: { reservations: Reservation[] } };
  'manual-create': { payload: { command: ManualCommand }; result: unknown };
  'manual-cancel': { payload: { id: string }; result: unknown };
  retry: { payload: {}; result: { ok: true } };
}
