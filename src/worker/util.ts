// Server helpers: country normalisation, signed cookies, IP hashing.

export function normalizeCountry(code: unknown): string {
  // Cloudflare uses "T1" for Tor and "XX" for unknown. Both become "Somewhere suspicious".
  if (typeof code !== "string" || !/^[A-Z]{2}$/.test(code) || code === "T1" || code === "XX") return "XX";
  return code;
}

const enc = new TextEncoder();

async function hmacKey(secret: string): Promise<CryptoKey> {
  if (!secret) throw new Error("SECRET is not set. Run: npx wrangler secret put SECRET");
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

const b64url = (buf: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function fromB64url(s: string): Uint8Array | null {
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** Returns "value.signature". `purpose` stops one cookie being replayed as another. */
export async function sign(secret: string, purpose: string, value: string): Promise<string> {
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(`${purpose}:${value}`));
  return `${value}.${b64url(sig)}`;
}

/** Returns the signed value, or null if the token is missing or tampered with. */
export async function verify(secret: string, purpose: string, token: string | null): Promise<string | null> {
  if (!token) return null;
  const dot = token.lastIndexOf(".");
  if (dot < 1) return null;
  const value = token.slice(0, dot);
  const sig = fromB64url(token.slice(dot + 1));
  if (!sig) return null;
  // crypto.subtle.verify compares in constant time.
  const ok = await crypto.subtle.verify("HMAC", await hmacKey(secret), sig, enc.encode(`${purpose}:${value}`));
  return ok ? value : null;
}

export function getCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const PRESS_COOKIE = "dp_pressed";
