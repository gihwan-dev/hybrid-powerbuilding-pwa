import { handleCorsPreflight, withCorsHeaders } from './cors';
import { resolveHubId, type RelayEnv } from './env';
import { LiftlogHubDO } from './hub-do';

export { LiftlogHubDO };
export type { RelayEnv };

const SERVICE_NAME = 'liftlog-sync-relay';
const SERVICE_VERSION = '0.1.0';

export const relayWorker: ExportedHandler<RelayEnv> = {
  async fetch(request: Request, env: RelayEnv): Promise<Response> {
    if (request.method.toUpperCase() === 'OPTIONS') {
      return handleCorsPreflight(request, env.ALLOWED_ORIGINS);
    }

    const url = new URL(request.url);
    if (url.pathname === '/health') {
      if (request.method.toUpperCase() !== 'GET') {
        return withCorsHeaders(
          request,
          new Response(
            JSON.stringify({
              error: 'Method not allowed',
              code: 'method_not_allowed',
            }),
            {
              status: 405,
              headers: {
                'Content-Type': 'application/json; charset=utf-8',
                Allow: 'GET',
              },
            },
          ),
          env.ALLOWED_ORIGINS,
        );
      }

      return withCorsHeaders(
        request,
        new Response(
          JSON.stringify({
            ok: true,
            service: SERVICE_NAME,
            version: SERVICE_VERSION,
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'no-store',
            },
          },
        ),
        env.ALLOWED_ORIGINS,
      );
    }

    const hubId = resolveHubId(env);
    const id = env.LIFTLOG_HUB.idFromName(hubId);
    const stub = env.LIFTLOG_HUB.get(id);
    const response = await stub.fetch(request);

    return withCorsHeaders(request, response, env.ALLOWED_ORIGINS);
  },
};

export default relayWorker;
