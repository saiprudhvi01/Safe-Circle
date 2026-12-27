import { getAccessToken, getCustomServerUrl } from './api';

export type WsMessageHandler = (msg: { type: string; payload: unknown; timestamp?: string }) => void;

export function connectRealtimeSocket(
  onMessage: WsMessageHandler,
  options: { shareToken?: string; onStatusChange?: (connected: boolean) => void } = {}
): () => void {
  let ws: WebSocket | null = null;
  let closedByCaller = false;
  let retryTimer: number | null = null;

  const custom = getCustomServerUrl();
  const envWs = import.meta.env.VITE_WS_URL as string | undefined;
  const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
  const defaultWs = `${protocol}://${window.location.host}/ws`;
  const customWs = custom ? `${custom.replace(/^http/i, 'ws')}/ws` : '';
  const baseUrl = customWs || envWs || defaultWs;

  const connect = () => {
    if (closedByCaller) return;
    const params = new URLSearchParams();
    const token = getAccessToken();
    if (token) params.set('token', token);
    if (options.shareToken) params.set('shareToken', options.shareToken);

    try {
      ws = new WebSocket(`${baseUrl}?${params.toString()}`);
    } catch {
      options.onStatusChange?.(false);
      retryTimer = window.setTimeout(connect, 4000);
      return;
    }

    ws.onopen = () => {
      options.onStatusChange?.(true);
    };

    ws.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data);
        onMessage(parsed);
      } catch {
        // ignore invalid json
      }
    };

    ws.onclose = () => {
      options.onStatusChange?.(false);
      if (!closedByCaller) {
        retryTimer = window.setTimeout(connect, 3500);
      }
    };

    ws.onerror = () => {
      ws?.close();
    };
  };

  connect();

  return () => {
    closedByCaller = true;
    if (retryTimer) window.clearTimeout(retryTimer);
    ws?.close();
  };
}
