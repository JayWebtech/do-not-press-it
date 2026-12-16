// The single source of truth: one SQLite-backed Durable Object for the whole world.
import { DurableObject } from "cloudflare:workers";
import {
  DAY_MS,
  HOLD_MS,
  dayOf,
  dayStartMs,
  type FailReason,
  type HoldEndResult,
  type HoldStartResult,
  type PressInfo,
  type StateMessage,
} from "../shared/protocol";
import { PRESS_COOKIE, sha256Hex, sign, verify } from "./util";
import type { Env } from "./env";

/** If a hold ends this close to 3 s (network jitter), the server waits out the rest instead of rejecting. */
const GRACE_MS = 400;
/** Unfinished holds older than this are thrown away. */
const HOLD_TTL_MS = 60_000;
/** Presses allowed per IP per day. High because a whole mobile network can share one IP. */
export const IP_DAILY_PRESS_CAP = 50;
/** Hold attempts allowed per IP per minute. */
export const IP_HOLDS_PER_MINUTE = 120;
const STATE_BROADCAST_GAP_MS = 500; // at most 2 broadcasts per second
const ONLINE_BROADCAST_GAP_MS = 5_000;
const FEED_SIZE = 20;
/** Browsers ping every 30 s. A socket silent for longer than this is a dead connection. */
const STALE_SOCKET_MS = 95_000;

interface HoldRow {
  id: string;
  start: number;
  seq: number;
  day: string;
  ip_hash: string;
  country: string;
  [key: string]: SqlStorageValue;
}

export class World extends DurableObject<Env> {
  /** Clock. Tests replace this to simulate time passing. */
  now: () => number = () => Date.now();

  private sql: SqlStorage;
  private ready = false;
  private events: PressInfo[] = [];
  private stateTimer: ReturnType<typeof setTimeout> | null = null;
  private lastStateBroadcast = 0;
  private onlineTimer: ReturnType<typeof setTimeout> | null = null;
  private lastOnlineBroadcast = 0;
  private holdAttempts = new Map<string, { minute: number; n: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS presses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL, day TEXT NOT NULL, country TEXT NOT NULL, ruined_ms INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS presses_day ON presses(day);
      CREATE TABLE IF NOT EXISTS rounds (
        day TEXT PRIMARY KEY, best_ms INTEGER NOT NULL DEFAULT 0,
        villain TEXT, villain_ms INTEGER NOT NULL DEFAULT 0, villain_at INTEGER);
      CREATE TABLE IF NOT EXISTS country_totals (country TEXT PRIMARY KEY, presses INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS ip_daily (ip_hash TEXT PRIMARY KEY, presses INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS holds (
        id TEXT PRIMARY KEY, start INTEGER NOT NULL, seq INTEGER NOT NULL, day TEXT NOT NULL,
        ip_hash TEXT NOT NULL, country TEXT NOT NULL);
    `);
    // Keep the browser's keep-alive pings from waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  // ---------- storage helpers ----------

  private meta(key: string): string | null {
    const row = this.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key).toArray()[0];
    return row ? row.value : null;
  }

  private setMeta(key: string, value: string | number): void {
    this.sql.exec(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      String(value),
    );
  }

  private num(key: string): number {
    return Number(this.meta(key) ?? 0);
  }

  /** First run, then roll the day over if midnight has passed. Call at the start of every entry point. */
  private async prepare(): Promise<void> {
    if (!this.ready) {
      if (this.meta("day") === null) {
        const now = this.now();
        this.setMeta("day", dayOf(now));
        this.setMeta("streak_start", now);
        this.setMeta("seq", 0);
        this.setMeta("salt", crypto.randomUUID());
      }
      this.ready = true;
      const alarm = await this.ctx.storage.getAlarm();
      if (alarm === null) await this.ctx.storage.setAlarm(dayStartMs(dayOf(this.now())) + DAY_MS);
    }
    if (this.rollover()) this.queueBroadcast();
  }

  /**
   * Ends the round at midnight UTC. A streak running at midnight ends there and counts for the old day.
   * Returns true if the day changed.
   */
  private rollover(): boolean {
    const today = dayOf(this.now());
    let day = this.meta("day")!;
    if (day >= today) return false;
    let start = this.num("streak_start");
    // Loop in case nobody visited for several days: each empty day was a full 24 h streak.
    while (day < today) {
      const end = dayStartMs(day) + DAY_MS;
      this.finishStreak(day, end - start, null, end);
      start = end;
      day = dayOf(end);
    }
    this.setMeta("day", today);
    this.setMeta("streak_start", start);
    this.setMeta("seq", this.num("seq") + 1);
    // Privacy: IP hashes live for one day only. A new salt makes yesterday's hashes unlinkable.
    this.sql.exec("DELETE FROM ip_daily");
    // Holds from before midnight stay briefly so their owners hear "new round"; they expire within a minute.
    this.sql.exec("DELETE FROM holds WHERE start < ?", this.now() - HOLD_TTL_MS);
    this.setMeta("salt", crypto.randomUUID());
    this.holdAttempts.clear();
    return true;
  }

  /** Records a finished streak for its round and for the all-time record. */
  private finishStreak(day: string, ms: number, country: string | null, at: number): void {
    this.sql.exec(
      `INSERT INTO rounds (day, best_ms) VALUES (?, ?)
       ON CONFLICT(day) DO UPDATE SET best_ms = MAX(best_ms, excluded.best_ms)`,
      day,
      ms,
    );
    if (country !== null) {
      this.sql.exec(
        `UPDATE rounds SET villain = ?, villain_ms = ?, villain_at = ? WHERE day = ? AND villain_ms < ?`,
        country,
        ms,
        at,
        day,
        ms,
      );
    }
    if (ms > this.num("alltime_ms")) {
      this.setMeta("alltime_ms", ms);
      this.setMeta("alltime_day", day);
      this.setMeta("alltime_country", country ?? "");
    }
  }

  private async ipHash(ip: string): Promise<string> {
    return sha256Hex(`${this.meta("salt")}|${ip}`);
  }

  private async pressedToday(cookie: string | null): Promise<boolean> {
    return (await verify(this.env.SECRET, PRESS_COOKIE, cookie)) === dayOf(this.now());
  }

  // ---------- pressing ----------

  /** Starts a hold. The server records the start time; the browser's clock is never trusted. */
  async holdStart(input: { ip: string; country: string; pressCookie: string | null }): Promise<HoldStartResult> {
    await this.prepare();
    if (await this.pressedToday(input.pressCookie)) return { ok: false, reason: "already_pressed" };
    const ipHash = await this.ipHash(input.ip);
    const now = this.now();

    const minute = Math.floor(now / 60_000);
    const attempts = this.holdAttempts.get(ipHash);
    if (attempts && attempts.minute === minute) {
      if (++attempts.n > IP_HOLDS_PER_MINUTE) return { ok: false, reason: "rate_limited" };
    } else {
      this.holdAttempts.set(ipHash, { minute, n: 1 });
    }
    if (this.ipPresses(ipHash) >= IP_DAILY_PRESS_CAP) return { ok: false, reason: "rate_limited" };

    this.sql.exec("DELETE FROM holds WHERE start < ?", now - HOLD_TTL_MS);
    const id = crypto.randomUUID();
    this.sql.exec(
      "INSERT INTO holds (id, start, seq, day, ip_hash, country) VALUES (?, ?, ?, ?, ?, ?)",
      id,
      now,
      this.num("seq"),
      this.meta("day")!,
      ipHash,
      input.country,
    );
    return { ok: true, holdId: id };
  }

  /** Ends a hold. Counts as a press only if 3 s passed on the server and nobody pressed in between. */
  async holdEnd(input: {
    holdId: string;
    pressCookie: string | null;
  }): Promise<HoldEndResult & { cookie?: string }> {
    await this.prepare();
    const first = this.getHold(input.holdId);
    if (!first) return { ok: false, reason: "no_hold" };
    const short = HOLD_MS - (this.now() - first.start);
    if (short > GRACE_MS) {
      this.deleteHold(input.holdId);
      return { ok: false, reason: "early" };
    }
    if (short > 0) await new Promise((r) => setTimeout(r, short));
    const alreadyPressed = await this.pressedToday(input.pressCookie);
    // Sign before changing anything, so a missing SECRET can never record a press without its cookie.
    const cookie = await sign(this.env.SECRET, PRESS_COOKIE, dayOf(this.now()));

    // From here on there is no `await`, so no other request can run in between: the first finisher wins.
    if (this.rollover()) this.queueBroadcast();
    const hold = this.getHold(input.holdId);
    if (!hold) return { ok: false, reason: "no_hold" };
    this.deleteHold(hold.id);
    if (this.now() - hold.start < HOLD_MS) return { ok: false, reason: "early" };
    if (alreadyPressed) return { ok: false, reason: "already_pressed" };
    if (hold.seq !== this.num("seq")) {
      const reason: FailReason = hold.day !== this.meta("day") ? "new_round" : "beaten";
      return { ok: false, reason };
    }
    if (this.ipPresses(hold.ip_hash) >= IP_DAILY_PRESS_CAP) return { ok: false, reason: "rate_limited" };

    const press = this.recordPress(hold.country); // same day as the cookie: a rollover changed seq above
    this.sql.exec(
      `INSERT INTO ip_daily (ip_hash, presses) VALUES (?, 1)
       ON CONFLICT(ip_hash) DO UPDATE SET presses = presses + 1`,
      hold.ip_hash,
    );
    return { ok: true, press: press.info, cookie };
  }

  /** Releasing early just forgets the hold. The daily press is not used. */
  async holdCancel(holdId: string): Promise<void> {
    this.deleteHold(holdId);
  }

  /** Test mode only (the Worker refuses to call this in production): a press from a random country. */
  async simulatePress(): Promise<PressInfo> {
    await this.prepare();
    const pool = ["BR", "NG", "US", "IN", "JP", "DE", "FR", "MX", "ID", "PH", "GB", "KE", "AR", "CA", "KR", "EG", "XX"];
    return this.recordPress(pool[Math.floor(Math.random() * pool.length)]).info;
  }

  private getHold(id: string): HoldRow | undefined {
    return this.sql.exec<HoldRow>("SELECT * FROM holds WHERE id = ?", id).toArray()[0];
  }

  private deleteHold(id: string): void {
    this.sql.exec("DELETE FROM holds WHERE id = ?", id);
  }

  private ipPresses(ipHash: string): number {
    const row = this.sql.exec<{ presses: number }>("SELECT presses FROM ip_daily WHERE ip_hash = ?", ipHash).toArray()[0];
    return row ? row.presses : 0;
  }

  private recordPress(country: string): { info: PressInfo; day: string } {
    const at = this.now();
    const day = this.meta("day")!;
    const ruinedMs = at - this.num("streak_start");
    this.sql.exec("INSERT INTO presses (at, day, country, ruined_ms) VALUES (?, ?, ?, ?)", at, day, country, ruinedMs);
    this.sql.exec(
      `INSERT INTO country_totals (country, presses) VALUES (?, 1)
       ON CONFLICT(country) DO UPDATE SET presses = presses + 1`,
      country,
    );
    this.finishStreak(day, ruinedMs, country, at);
    this.setMeta("streak_start", at);
    this.setMeta("seq", this.num("seq") + 1);
    const info = { country, ruinedMs, at };
    this.events.push(info);
    this.queueBroadcast();
    return { info, day };
  }

  // ---------- reading ----------

  /** The full public state. Exposed for tests. */
  async state(): Promise<StateMessage> {
    await this.prepare();
    return this.snapshot([]);
  }

  private snapshot(events: PressInfo[]): StateMessage {
    const day = this.meta("day")!;
    const round = this.sql
      .exec<{ best_ms: number; villain: string | null; villain_ms: number; villain_at: number | null }>(
        "SELECT best_ms, villain, villain_ms, villain_at FROM rounds WHERE day = ?",
        day,
      )
      .toArray()[0];
    const feed = this.sql
      .exec<{ country: string; ruined_ms: number; at: number }>(
        "SELECT country, ruined_ms, at FROM presses ORDER BY id DESC LIMIT ?",
        FEED_SIZE,
      )
      .toArray()
      .map((r) => ({ country: r.country, ruinedMs: r.ruined_ms, at: r.at }));
    const wallToday = this.sql
      .exec<{ country: string; n: number }>(
        "SELECT country, COUNT(*) AS n FROM presses WHERE day = ? GROUP BY country ORDER BY n DESC, country LIMIT 50",
        day,
      )
      .toArray()
      .map((r): [string, number] => [r.country, r.n]);
    const wallAllTime = this.sql
      .exec<{ country: string; presses: number }>(
        "SELECT country, presses FROM country_totals ORDER BY presses DESC, country LIMIT 50",
      )
      .toArray()
      .map((r): [string, number] => [r.country, r.presses]);
    const allTimeMs = this.num("alltime_ms");
    return {
      t: "state",
      serverNow: this.now(),
      streakStart: this.num("streak_start"),
      day,
      todayBest: round?.best_ms ?? 0,
      villain:
        round?.villain != null ? { country: round.villain, ruinedMs: round.villain_ms, at: round.villain_at ?? 0 } : null,
      allTime: allTimeMs
        ? { ms: allTimeMs, country: this.meta("alltime_country") || null, day: this.meta("alltime_day") ?? day }
        : null,
      last: feed[0] ?? null,
      online: this.onlineCount(),
      wallToday,
      wallAllTime,
      feed,
      events,
    };
  }

  // ---------- live connections ----------

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });
    await this.prepare();
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ since: Date.now() });
    pair[1].send(JSON.stringify(this.snapshot([])));
    this.queueOnline();
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(): Promise<void> {
    // Browsers only send "ping", which the auto-response answers. Anything else is ignored.
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 ? 1000 : code, "bye");
    } catch {
      // already closed
    }
    this.queueOnline();
  }

  async webSocketError(): Promise<void> {
    this.queueOnline();
  }

  /** Midnight UTC: close the round and tell everyone. */
  async alarm(): Promise<void> {
    await this.prepare();
    await this.ctx.storage.setAlarm(dayStartMs(dayOf(this.now())) + DAY_MS);
  }

  /** Counts open sockets that pinged recently, and closes ones that went silent (e.g. a phone lost signal). */
  private onlineCount(): number {
    const cutoff = Date.now() - STALE_SOCKET_MS;
    let n = 0;
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      const lastPing = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime();
      const since = (ws.deserializeAttachment() as { since?: number } | null)?.since ?? 0;
      if (Math.max(lastPing ?? 0, since) < cutoff) {
        try {
          ws.close(1001, "stale");
        } catch {
          // already closing
        }
        continue;
      }
      n++;
    }
    return n;
  }

  private sendAll(text: string): void {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(text);
      } catch {
        // socket is closing; its close handler will update the count
      }
    }
  }

  /** Batches state changes into at most one broadcast every 500 ms. */
  private queueBroadcast(): void {
    if (this.stateTimer) return;
    const wait = Math.max(0, this.lastStateBroadcast + STATE_BROADCAST_GAP_MS - Date.now());
    this.stateTimer = setTimeout(() => {
      this.stateTimer = null;
      this.lastStateBroadcast = Date.now();
      const events = this.events;
      this.events = [];
      this.lastOnlineBroadcast = Date.now(); // state includes the online count
      this.sendAll(JSON.stringify(this.snapshot(events)));
    }, wait);
  }

  /** Sends the online count at most once every 5 s, and only when something changed. */
  private queueOnline(): void {
    if (this.onlineTimer) return;
    const wait = Math.max(0, this.lastOnlineBroadcast + ONLINE_BROADCAST_GAP_MS - Date.now());
    this.onlineTimer = setTimeout(() => {
      this.onlineTimer = null;
      this.lastOnlineBroadcast = Date.now();
      this.sendAll(JSON.stringify({ t: "online", online: this.onlineCount() }));
    }, wait);
  }
}
