export interface RelayEnv {
  LIFTLOG_HUB: DurableObjectNamespace;
  RELAY_BOOTSTRAP_SECRET?: string;
  ALLOWED_ORIGINS?: string;
  HUB_ID?: string;
}

export interface WebSocketUpgradeResult {
  server: WebSocket;
  response: Response;
}

export interface HubRuntimeOptions {
  now?: () => number;
  createWebSocketUpgrade?: () => WebSocketUpgradeResult;
}

export function resolveHubId(env: Pick<RelayEnv, 'HUB_ID'>): string {
  const trimmed = env.HUB_ID?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : 'primary';
}
