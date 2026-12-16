// Formatting helpers for times and countries.

export const SUSPICIOUS = "XX";

export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/** "4m 12s", "1h 3m", "12s". */
export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h) return `${h}h ${m}m`;
  if (m) return sec ? `${m}m ${sec}s` : `${m}m`;
  return `${sec}s`;
}

export function ago(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 10) return "just now";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function flag(code: string): string {
  if (code === SUSPICIOUS) return "🕵️";
  return String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

const names = new Intl.DisplayNames(["en"], { type: "region" });

export function countryName(code: string): string {
  if (code === SUSPICIOUS) return "Somewhere suspicious";
  try {
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

/** "🇧🇷 Brazil" */
export const who = (code: string): string => `${flag(code)} ${countryName(code)}`;
