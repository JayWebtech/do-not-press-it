// Network: the live WebSocket (with automatic reconnects) and small JSON POST helper.
import type { ServerMessage } from "../shared/protocol";

export async function post<T>(path: string, body: unknown = {}): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "same-origin",
  });
  if (!res.ok && res.status !== 403) throw new Error(`${path} failed: ${res.status}`);
  return (await res.json()) as T;
}

/**
 * Keeps one WebSocket open. After a drop it waits longer each time (0.5 s, 1 s, 2 s … up to 30 s),
 * with random jitter so a million browsers don't all reconnect in the same instant.
 */
export function connect(onMessage: (msg: ServerMessage) => void, onStatus: (up: boolean) => void): void {
  let attempt = 0;
  let ping: ReturnType<typeof setInterval> | undefined;

  const open = () => {
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
    ws.onopen = () => {
      attempt = 0;
      onStatus(true);
      // Keep-alive so dead connections get noticed. The server answers without waking up.
      ping = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send("ping"), 30_000);
    };
    ws.onmessage = (e) => {
      if (e.data === "pong") return;
      try {
        onMessage(JSON.parse(e.data as string) as ServerMessage);
      } catch {
        // ignore malformed messages
      }
    };
    ws.onclose = () => {
      clearInterval(ping);
      onStatus(false);
      const base = Math.min(30_000, 500 * 2 ** attempt++);
      setTimeout(open, base * (0.5 + Math.random()));
    };
    ws.onerror = () => ws.close();
  };
  open();
}
