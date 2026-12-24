import * as v from 'valibot';

export const PROTOCOL_VERSIONS = {
  cloud_http: 2,
  cloud_ws: 2,
  local_api: 1,
} as const;

export const PROTOCOL_HEADER = 'X-Kancolle-Protocol';

export const COMPONENT_IDS = ['extension', 'server', 'desktop', 'setup'] as const;

export const ProtocolNameSchema = v.picklist(['cloud_http', 'cloud_ws', 'local_api']);
export type ProtocolName = v.InferOutput<typeof ProtocolNameSchema>;

export const ComponentIdSchema = v.picklist(COMPONENT_IDS);
export type ComponentId = v.InferOutput<typeof ComponentIdSchema>;

const MAX_PROTOCOL_VERSION = 0xffff_ffff;
export const ProtocolVersionListSchema = v.array(
  v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_PROTOCOL_VERSION)),
);

export const HealthResponseSchema = v.object({
  serverVersion: v.pipe(v.string(), v.minLength(1)),
  serverHash: v.pipe(v.string(), v.minLength(1)),
  protocols: v.object({
    cloud_http: ProtocolVersionListSchema,
    cloud_ws: ProtocolVersionListSchema,
  }),
});
export type HealthResponse = v.InferOutput<typeof HealthResponseSchema>;

/** 双方の対応プロトコルバージョンのうち、共通する最大の整数バージョンを返す。 */
export function negotiateProtocolVersion(
  supportedA: readonly number[],
  supportedB: readonly number[],
): number | null {
  let maxMatch: number | null = null;
  for (const ver of supportedA) {
    if (Number.isInteger(ver) && ver >= 1 && ver <= MAX_PROTOCOL_VERSION && supportedB.includes(ver)) {
      if (maxMatch === null || ver > maxMatch) {
        maxMatch = ver;
      }
    }
  }
  return maxMatch;
}
