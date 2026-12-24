import type { CentralTimer, Settings } from '@kancolle-notify/contract';

export interface ShipState {
  id: number;
  shipId: number;
  nowHp: number;
  maxHp: number;
  cond: number;
  condAt: number | null;
  ndockTime: number;
  slots: number[];
  slotEx: number;
  fuel: number;
  bull: number;
}

export interface FleetState {
  id: number;
  name: string;
  ships: number[];
  mission: [number, number, number];
}

export interface DockState {
  id: number;
  state: number;
  shipId: number;
  createdShipId: number;
  completeTime: number;
}

export interface GearState {
  id: number;
  slotitemId: number;
}

export interface MasterShip {
  id: number;
  name: string;
  stype: number;
  ctype: number;
  fuelMax: number;
  bullMax: number;
}

export interface MasterMission {
  id: number;
  name: string;
}

export interface MasterGear {
  id: number;
  type2: number;
}

export interface GameState {
  ships: Record<number, ShipState>;
  fleets: Record<number, FleetState>;
  ndocks: Record<number, DockState>;
  kdocks: Record<number, DockState>;
  gears: Record<number, GearState>;
  masterShips: Record<number, MasterShip>;
  masterMissions: Record<number, MasterMission>;
  masterGears: Record<number, MasterGear>;
  awayFleets: Record<number, boolean>;
  sortieFleets: number[];
  combinedFleet: number;
  portReady: boolean;
  anchoragePortKnown: boolean;
  anchorageStartedAt: number | null;
  portSupplyAt: Record<number, number>;
  supplyEstimated: Record<number, boolean>;
  nosakiTargets: Record<number, number>;
  lastObservedAt: number | null;
  lastApi: string | null;
}

export interface ObservedApi {
  api: string;
  observedAt: number;
  responseDate: number | null;
  params: Record<string, string>;
  data: Record<string, unknown> | null;
  arrays?: Record<string, unknown[]>;
}

export interface FdiSettings {
  enabled: boolean;
  guardAnchorageRepair: boolean;
  guardFatigue: boolean;
  manualLockedFleets: number[];
}

export type FdiScreen = 'unknown' | 'port' | 'sortie' | 'expedition' | 'other';

export interface FdiAlert {
  deckId: number;
  deckName: string;
  reasons: string[];
}

export interface FdiEvaluation {
  screen: FdiScreen;
  dismissed: boolean;
  lockedSlots: number[];
  alerts: FdiAlert[];
  shouldBlock: boolean;
}

export type ReservationSyncStatus =
  | 'confirmed'
  | 'queued'
  | 'sending'
  | 'retrying'
  | 'failed'
  | 'unconfirmed';

export interface SupplyDiagnosis {
  valid: boolean;
  shipName: string | null;
  boost: number;
  checks: {
    placed: boolean;
    undamaged: boolean;
    supplied: boolean;
    condOk: boolean;
    notAway: boolean;
  };
}

export interface AkashiDetail {
  anchorageEligible: boolean;
  reason: string | null;
  firstRecoveryAt: number | null;
  ships: Array<{
    shipId: number;
    name: string;
    hp: number;
    hpNow: number;
    maxHp: number;
    healedAt20: number;
    finishAt: number;
    nextAt: number | null;
  }>;
}

export interface FatigueDetail {
  nextSupplyAt?: number | null;
  supplyEstimated?: boolean;
  minCond: number | null;
  target: number | null;
  stoppedAt49: boolean;
  supply: SupplyDiagnosis | null;
}

export interface ComputedTimersBundle {
  timers: CentralTimer[];
  akashiDetails: Record<number, AkashiDetail>;
  fatigueDetails: Record<number, FatigueDetail>;
}

export interface ExtensionViewSnapshot {
  connected: boolean;
  serverUrl: string;
  collectorActive: boolean;
  collectorError: string | null;
  lastObservedAt: number | null;
  syncError: string | null;
  initialized: boolean;
  syncStatus: ReservationSyncStatus;
  pendingCount: number;
  timers: CentralTimer[];
  notificationTimers: CentralTimer[] | null;
  akashiDetails: Record<number, AkashiDetail>;
  fatigueDetails: Record<number, FatigueDetail>;
  gameState: GameState;
  fdiSettings: FdiSettings;
  fdiEvaluation: FdiEvaluation;
  cloudSettings: Settings;
  timeMode: 'remain' | 'end';
  manualTimers: CentralTimer[];
  timerStatuses: Record<string, ReservationSyncStatus>;
}

export type ExtensionViews = {
  popup: ExtensionViewSnapshot;
  panel: Pick<ExtensionViewSnapshot, 'connected' | 'collectorActive' | 'collectorError' |
    'lastObservedAt' | 'syncStatus' | 'syncError' | 'pendingCount' | 'timers' | 'timerStatuses'> &
    { hideBuildName: boolean };
  settings: Pick<ExtensionViewSnapshot, 'connected' | 'initialized' | 'serverUrl' | 'cloudSettings' |
    'fdiSettings' | 'manualTimers' | 'syncError'>;
};
