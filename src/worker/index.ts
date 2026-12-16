// The Worker: routes requests to static files, the API, and the World Durable Object.
import { dayOf, type ConfigResponse } from "../shared/protocol";
import type { Env } from "./env";
import { PRESS_COOKIE, getCookie, normalizeCountry, verify } from "./util";

export { World } from "./world";

/**
 * Test mode needs BOTH ENV=dev (only set by .dev.vars, which is never deployed)
 * AND a localhost URL (a deployed Worker is never served from localhost).
 */
export function devModeAllowed(env: Pick<Env, "ENV">, url: URL): boolean {
  return env.ENV === "dev" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

const json = (data: unknown, init: ResponseInit = {}): Response =>
  new Response(JSON.stringify(data), {
    ...init,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...init.headers },
  });

function cookieHeader(url: URL, name: string, value: string, maxAgeSec: number): string {
  const secure = url.protocol === "https:" ? "; Secure" : "";
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${secure}`;
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function api(request: Request, env: Env, url: URL): Promise<Response> {
  const world = env.WORLD.get(env.WORLD.idFromName("world"));
  const cookies = request.headers.get("Cookie");
  const ip = request.headers.get("CF-Connecting-IP");

  if (request.method === "GET" && url.pathname === "/api/config") {
    const pressedDay = await verify(env.SECRET, PRESS_COOKIE, getCookie(cookies, PRESS_COOKIE));
    const body: ConfigResponse = {
      pressedDay,
      devMode: devModeAllowed(env, url),
    };
    return json(body);
  }

  if (request.method !== "POST") return json({ error: "not found" }, { status: 404 });
  // Only our own page may call the API (blocks cross-site form posts).
  if (request.headers.get("Origin") !== url.origin) return json({ error: "bad origin" }, { status: 403 });
  const body = await readBody(request);

  switch (url.pathname) {
    case "/api/hold/start": {
      const result = await world.holdStart({
        ip: ip ?? "local",
        country: normalizeCountry((request.cf as { country?: string } | undefined)?.country),
        pressCookie: getCookie(cookies, PRESS_COOKIE),
      });
      return json(result);
    }
    case "/api/hold/end": {
      if (typeof body.holdId !== "string") return json({ ok: false, reason: "no_hold" });
      const { cookie, ...result } = await world.holdEnd({
        holdId: body.holdId,
        pressCookie: getCookie(cookies, PRESS_COOKIE),
      });
      const headers: HeadersInit = cookie ? { "Set-Cookie": cookieHeader(url, PRESS_COOKIE, cookie, 2 * 86_400) } : {};
      return json(result, { headers });
    }
    case "/api/hold/cancel": {
      if (typeof body.holdId === "string") await world.holdCancel(body.holdId);
      return json({ ok: true });
    }
  }

  if (url.pathname.startsWith("/api/dev/")) {
    if (!devModeAllowed(env, url)) return json({ error: "not found" }, { status: 404 });
    if (url.pathname === "/api/dev/simulate") return json(await world.simulatePress());
    if (url.pathname === "/api/dev/reset-me")
      return json(
        { ok: true, day: dayOf(Date.now()) },
        { headers: { "Set-Cookie": cookieHeader(url, PRESS_COOKIE, "", 0) } },
      );
  }
  return json({ error: "not found" }, { status: 404 });
}

/** Open Graph and X need absolute URLs. Rewrite relative ones to this site's origin. */
class AbsoluteUrl implements HTMLRewriterElementContentHandlers {
  constructor(private origin: string) {}
  element(el: Element): void {
    const value = el.getAttribute("content");
    if (value?.startsWith("/")) el.setAttribute("content", this.origin + value);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });
      return env.WORLD.get(env.WORLD.idFromName("world")).fetch(request);
    }
    if (url.pathname.startsWith("/api/")) {
      try {
        return await api(request, env, url);
      } catch (err) {
        console.error(err);
        return json({ error: "server error" }, { status: 500 });
      }
    }
    const asset = await env.ASSETS.fetch(request);
    if (url.pathname === "/" || url.pathname === "/index.html") {
      return new HTMLRewriter().on("meta[data-absolute]", new AbsoluteUrl(url.origin)).transform(asset);
    }
    return asset;
  },
} satisfies ExportedHandler<Env>;
