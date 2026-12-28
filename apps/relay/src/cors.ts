const STATIC_ALLOWED_ORIGINS = new Set<string>([
  'https://localhost',
  'capacitor://localhost',
  'https://gihwan-dev.github.io',
]);

const CORS_ALLOW_METHODS = 'GET, POST, OPTIONS';
const CORS_ALLOW_HEADERS = 'Authorization, Content-Type, X-Bootstrap-Secret';
const CORS_MAX_AGE = '86400';

function parseConfiguredOrigins(allowedOriginsEnv?: string): Set<string> {
  const set = new Set<string>();
  if (!allowedOriginsEnv) return set;

  for (const raw of allowedOriginsEnv.split(',')) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.origin === trimmed) {
        set.add(trimmed);
      }
    } catch {
      // Ignore malformed entries in ALLOWED_ORIGINS
    }
  }

  return set;
}

export function isOriginAllowed(
  origin: string | null,
  allowedOriginsEnv?: string,
): origin is string {
  if (!origin) return false;

  if (STATIC_ALLOWED_ORIGINS.has(origin)) {
    return true;
  }

  const configured = parseConfiguredOrigins(allowedOriginsEnv);
  if (configured.has(origin)) {
    return true;
  }

  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  if (parsed.origin !== origin) {
    return false;
  }

  if (
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
  ) {
    return true;
  }

  return false;
}

export function handleCorsPreflight(
  request: Request,
  allowedOriginsEnv?: string,
): Response {
  const origin = request.headers.get('Origin');

  if (!origin) {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Methods': CORS_ALLOW_METHODS,
        'Access-Control-Allow-Headers': CORS_ALLOW_HEADERS,
        'Access-Control-Max-Age': CORS_MAX_AGE,
      },
    });
  }

  if (!isOriginAllowed(origin, allowedOriginsEnv)) {
    return new Response(
      JSON.stringify({
        error: 'Origin not allowed',
        code: 'cors_origin_denied',
      }),
      {
        status: 403,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          Vary: 'Origin',
        },
      },
    );
  }

  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': CORS_ALLOW_METHODS,
      'Access-Control-Allow-Headers': CORS_ALLOW_HEADERS,
      'Access-Control-Max-Age': CORS_MAX_AGE,
      Vary: 'Origin',
    },
  });
}

export function withCorsHeaders(
  request: Request,
  response: Response,
  allowedOriginsEnv?: string,
): Response {
  // Never wrap a 101 WebSocket upgrade response; browsers ignore CORS headers on
  // WebSocket handshakes and Workers 101 responses carry a special webSocket handle.
  if (response.status === 101) {
    return response;
  }

  const origin = request.headers.get('Origin');
  if (!origin) {
    return response;
  }

  const headers = new Headers(response.headers);
  const existingVary = headers.get('Vary');
  if (!existingVary) {
    headers.set('Vary', 'Origin');
  } else if (
    !existingVary
      .split(',')
      .map((part) => part.trim().toLowerCase())
      .includes('origin')
  ) {
    headers.set('Vary', `${existingVary}, Origin`);
  }

  if (isOriginAllowed(origin, allowedOriginsEnv)) {
    headers.set('Access-Control-Allow-Origin', origin);
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
