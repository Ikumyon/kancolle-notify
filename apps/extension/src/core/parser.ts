import type { ObservedApi } from './types.ts';

const FIXED_APIS = new Set([
  'api_start2',
  'api_start2/getData',
  'api_port/port',
  'api_get_member/deck',
  'api_get_member/ship2',
  'api_get_member/ndock',
  'api_get_member/kdock',
  'api_get_member/slot_item',
  'api_get_member/ship3',
  'api_get_member/ship_deck',
  'api_get_member/require_info',
  'api_get_member/mapinfo',
  'api_get_member/mission',
  'api_req_member/require_info',
  'api_req_member/itemuse_cond',
  'api_req_mission/start',
  'api_req_mission/result',
  'api_req_mission/return_instruction',
  'api_req_nyukyo/start',
  'api_req_nyukyo/speedchange',
  'api_req_kousyou/createship',
  'api_req_kousyou/createship_speedchange',
  'api_req_kousyou/getship',
  'api_req_kousyou/destroyship',
  'api_req_kousyou/createitem',
  'api_req_kousyou/destroyitem2',
  'api_req_kousyou/remodel_slot',
  'api_req_hensei/change',
  'api_req_hensei/combined',
  'api_req_hensei/preset_select',
  'api_req_hokyu/charge',
  'api_req_map/anchorage_repair',
]);

const WILDCARD_API_RE = /^api_req_(map|sortie|battle_midnight|practice|combined_battle|kaisou)\/[a-z_]+$/;

const ALLOWED_PARAM_KEYS = new Set([
  'api_id',
  'api_ship_idx',
  'api_deck_id',
  'api_ndock_id',
  'api_kdock_id',
  'api_ship_id',
  'api_highspeed',
  'api_mission_id',
  'api_slot_idx',
  'api_item_id',
  'api_slotitem_ids',
  'api_combined_type',
]);

export function extractApiName(url: string): string {
  try {
    const parsed = new URL(url);
    return /\/kcsapi\/(.+)$/.exec(parsed.pathname)?.[1] ?? '';
  } catch {
    return '';
  }
}

export function isSupportedApi(api: string): boolean {
  return FIXED_APIS.has(api) || WILDCARD_API_RE.test(api);
}

export function extractAllowedParams(raw: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (ALLOWED_PARAM_KEYS.has(k) && typeof v === 'string' && v.length <= 500) {
      out[k] = v;
    }
  }
  return out;
}

export function parseKancolleResponse(
  api: string,
  status: number,
  bodyText: string,
  params: Record<string, string>,
  observedAt: number,
  responseDate: number | null,
): ObservedApi | null {
  if (status !== 200 || !isSupportedApi(api)) {
    return null;
  }
  const stripped = bodyText.replace(/^\s*svdata=/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') {
    return null;
  }
  const root = parsed as Record<string, unknown>;
  if (root['api_result'] !== 1) {
    return null;
  }

  const rawData = root['api_data'];
  const arrays: Record<string, unknown[]> = {};
  let dataObj: Record<string, unknown> | null = null;

  if (Array.isArray(rawData)) {
    arrays['main'] = rawData;
  } else if (rawData && typeof rawData === 'object') {
    dataObj = rawData as Record<string, unknown>;
  }

  if (Array.isArray(root['api_data_deck'])) {
    arrays['api_data_deck'] = root['api_data_deck'];
  }

  return {
    api,
    observedAt,
    responseDate,
    params,
    data: dataObj,
    ...(Object.keys(arrays).length > 0 ? { arrays } : {}),
  };
}
