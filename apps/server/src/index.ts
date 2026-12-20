import { PROTOCOL_VERSIONS } from '@kancolle-notify/contract';
import { CORS_HEADERS, OwnerDurableObject } from './do/owner-do.ts';
import { SERVER_HASH, SERVER_VERSION, type Env } from './env.ts';

export { OwnerDurableObject };

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/api/v1/health') {
      return Response.json(
        {
          serverVersion: SERVER_VERSION,
          serverHash: SERVER_HASH,
          protocols: {
            cloud_http: [PROTOCOL_VERSIONS.cloud_http],
            cloud_ws: [PROTOCOL_VERSIONS.cloud_ws],
          },
        },
        { headers: CORS_HEADERS },
      );
    }
    const stub = env.OWNER_DO.get(env.OWNER_DO.idFromName('owner'));
    return stub.fetch(request);
  },
} satisfies ExportedHandler<Env>;
