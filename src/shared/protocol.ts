// Messages shared by the Worker and the browser.

/** Two-letter country code, or "XX" for unknown countries and Tor ("Somewhere suspicious"). */
export type Country = string;

export interface PressInfo {
  country: Country;
  /** How long the streak lasted before this press, in ms. */
  ruinedMs: number;
  /** Server time of the press, ms since epoch. */
  at: number;
}

export interface Record {
  ms: number;
  /** Who ended it, or null if midnight ended it. */
  country: Country | null;
  day: string;
}

export interface StateMessage {
  t: "state";
  serverNow: number;
  /** When the current streak began, ms since epoch. Browsers tick the timer from this. */
  streakStart: number;
  /** Current round, "YYYY-MM-DD" in UTC. */
  day: string;
  /** Longest finished streak of today's round, ms (0 if none). */
  todayBest: number;
  /** The country that ruined today's longest streak. */
  villain: PressInfo | null;
  allTime: Record | null;
  last: PressInfo | null;
  online: number;
  wallToday: [Country, number][];
  wallAllTime: [Country, number][];
  feed: PressInfo[];
  /** Presses since the previous broadcast, oldest first. Used for the "PRESSED IT" effect. */
  events: PressInfo[];
}

export interface OnlineMessage {
  t: "online";
  online: number;
}

export type ServerMessage = StateMessage | OnlineMessage;

export type FailReason =
  | "early"
  | "beaten"
  | "new_round"
  | "already_pressed"
  | "rate_limited"
  | "no_hold"
  /** Browser-only: the request failed (network or server error). */
  | "error";

export type HoldStartResult = { ok: true; holdId: string } | { ok: false; reason: FailReason };

export type HoldEndResult =
  | { ok: true; press: PressInfo }
  | { ok: false; reason: FailReason };

export interface ConfigResponse {
  /** UTC day this browser last pressed, or null. */
  pressedDay: string | null;
  devMode: boolean;
}

export const HOLD_MS = 3000;
export const DAY_MS = 86_400_000;

export const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
export const dayStartMs = (day: string): number => Date.parse(`${day}T00:00:00Z`);
