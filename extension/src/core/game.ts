import type { CalculationSettings, Prediction, TimerKind } from '../contracts';

export interface Ship {
  api_id: number;
  api_ship_id: number;
  api_nowhp: number;
  api_maxhp: number;
  api_cond: number;
  api_ndock_time: number;
  api_slot?: number[];
  api_slot_ex?: number;
  api_fuel: number;
  api_bull: number;
  condAt: number | null;
}

export interface Fleet {
  api_id: number;
  api_name?: string;
  api_ship?: number[];
  api_mission?: number[];
}

export interface Dock {
  api_id: number;
  api_state: number;
  api_ship_id?: number;
  api_created_ship_id?: number;
  api_complete_time?: number;
}

export interface Gear {
  api_id: number;
  api_slotitem_id: number;
}

export interface ShipMaster {
  api_id: number;
  api_name: string;
  api_stype: number;
  api_ctype?: number;
  api_fuel_max?: number;
  api_bull_max?: number;
}

export interface MissionMaster {
  api_id: number;
  api_name: string;
}

export interface GearMaster {
  api_id: number;
  api_type?: number[];
}

export interface Game {
  ships: Record<number, Ship>;
  fleets: Record<number, Fleet>;
  repair: Record<number, Dock>;
  build: Record<number, Dock>;
  gears: Record<number, Gear>;
  shipMasters: Record<number, ShipMaster>;
  missionMasters: Record<number, MissionMaster>;
  gearMasters: Record<number, GearMaster>;
  portReady: boolean;
  away: Record<number, boolean>;
  anchorageStartedAt: number | null;
  anchoragePortKnown: boolean;
  sortieFleets: number[];
  combinedFleet: boolean;
  portSupplyAt: Record<number, number>;
}

export interface ApiData {
  api_combined_flag?: number;
  api_ship?: Ship[] | Ship;
  api_ship_data?: Ship[] | Ship | { api_set_ship?: Ship; api_unset_ship?: Ship };
  api_deck_port?: Fleet[];
  api_deck_data?: Fleet[];
  api_ndock?: Dock[];
  api_kdock?: Dock[];
  api_slot_item?: Gear[] | Gear;
  api_get_items?: Gear[];
  api_after_slot?: Gear;
  api_slotitem?: Gear[];
  api_complatetime?: number;
  api_mission?: number[];
  api_mst_ship?: ShipMaster[];
  api_mst_mission?: MissionMaster[];
  api_mst_slotitem?: GearMaster[];
}

export interface Observation {
  sourceId: string;
  api: string;
  observedAt: number;
  responseDate: number | null;
  request: Record<string, string>;
  response: {
    api_result: 1;
    api_data?: ApiData | Ship[] | Fleet[] | Dock[] | Gear[] | Fleet | Ship;
    api_data_deck?: Fleet[];
  };
}

export interface CalculatedTimer extends Prediction {
  id: string;
  kind: TimerKind;
  slot: number;
  name: string;
  subjectId: number | null;
  observedAt?: number;
  startAt?: number | null;
}

export interface Activity {
  activityId: string;
  closed: boolean;
  restart: boolean;
  identity?: string;
  endAt?: number | null;
  startAt?: number | null;
}

export interface CalculationState {
  game: Game;
  timers: Record<string, CalculatedTimer>;
  settings: CalculationSettings;
  registry: Record<string, Activity>;
  newActivities: Set<string>;
}
