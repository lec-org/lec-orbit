import { getOrbitEndpoints } from '@shared/env';
import { getOrbitClient } from './orbitClient';
import type { OrbitWsEvent } from './orbitServerApiTypes';

export function connectOrbitWebSocket(onEvent: (event: OrbitWsEvent) => void, onConnection?: (connected: boolean) => void): () => void {
  let disposed = false;
  let ws: WebSocket | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;

  const scheduleReconnect = () => {
    if (disposed) return;
    const delay = Math.min(30_000, 1500 * Math.pow(1.6, Math.min(attempt, 6)));
    attempt += 1;
    retryTimer = setTimeout(() => void open(), delay);
  };

  const open = async () => {
    if (disposed) return;
    try {
      const token = await getOrbitClient().auth.getApiToken('orbit');
      if (!token || disposed) {
        scheduleReconnect();
        return;
      }
      const wsUrl = `${getOrbitEndpoints().orbitWsUrl}?token=${encodeURIComponent(token)}`;
      const connection = new WebSocket(wsUrl);
      ws = connection;
      connection.onopen = () => {
        if (disposed || ws !== connection) return;
        attempt = 0;
        onConnection?.(true);
      };
      connection.onmessage = (ev) => {
        if (disposed || ws !== connection) return;
        try {
          const parsed = JSON.parse(String(ev.data)) as OrbitWsEvent;
          if (parsed?.type) onEvent(parsed);
        } catch {
          // 忽略非 JSON 心跳帧
        }
      };
      connection.onclose = () => {
        if (disposed || ws !== connection) return;
        onConnection?.(false);
        ws = null;
        scheduleReconnect();
      };
      connection.onerror = () => {
        connection.close();
      };
    } catch {
      scheduleReconnect();
    }
  };

  void open();

  return () => {
    disposed = true;
    onConnection?.(false);
    if (retryTimer) clearTimeout(retryTimer);
    ws?.close();
    ws = null;
  };
}
