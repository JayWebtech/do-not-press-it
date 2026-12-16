// Browser entry: live timer, the button, and the hold-to-press flow.
import {
  HOLD_MS,
  dayOf,
  dayStartMs,
  type ConfigResponse,
  type FailReason,
  type HoldEndResult,
  type HoldStartResult,
  type PressInfo,
  type StateMessage,
} from "../shared/protocol";
import { clock, duration, who } from "./format";
import { announcePress, setHeat, setupSound, startTeasing, startTension, stopTension } from "./fx";
import { connect, post } from "./net";
import { setupShare, sharePressed, startBragTimer } from "./share";
import { renderWall } from "./wall";

const $ = (id: string) => document.getElementById(id)!;
const root = document.documentElement;
const big = $("big") as HTMLButtonElement;

let offset = 0; // server clock minus browser clock
let state: StateMessage | null = null;
let config: ConfigResponse = { pressedDay: null, devMode: false };

const serverNow = () => Date.now() + offset;

/** Length of the current streak. It never runs past midnight UTC, even before the server's broadcast arrives. */
function streakMs(): number {
  if (!state) return 0;
  const now = serverNow();
  return Math.max(0, now - Math.max(state.streakStart, dayStartMs(dayOf(now))));
}

const isCracked = () => config.pressedDay === dayOf(serverNow());

// ---------- messages ----------

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(text: string, ms = 2600): void {
  const el = $("toast");
  el.textContent = text;
  el.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("on"), ms);
}

const FAIL_TEXT: Record<FailReason, string> = {
  early: "Humanity thanks you.",
  beaten: "Someone beat you to it. Your press wasn't used.",
  new_round: "Midnight beat you to it. A new round just started.",
  already_pressed: "You already pressed it today. Come back after midnight UTC.",
  rate_limited: "Too many hands on this button from your network. Try again in a minute.",
  no_hold: "That press timed out. Try again (or better, don't).",
  error: "Something broke on our side. Your press wasn't counted.",
};

function fail(reason: FailReason): void {
  if (reason === "already_pressed") config.pressedDay = dayOf(serverNow());
  toast(FAIL_TEXT[reason]);
  renderButton();
}

// ---------- live state ----------

function setOnline(n: number): void {
  $("online").textContent = `${n.toLocaleString()} ${n === 1 ? "person is" : "people are"} resisting right now`;
}

function onMessage(msg: StateMessage | { t: "online"; online: number }): void {
  if (msg.t === "online") return setOnline(msg.online);
  offset = msg.serverNow - Date.now();
  state = msg;
  setOnline(msg.online);
  renderSlow();
  renderWall(msg, offset);
  const latest = msg.events.at(-1);
  if (latest) announcePress(latest);
}

/** Things that change at most once a second. */
function renderSlow(): void {
  if (!state) return;
  const live = streakMs();
  $("todayRec").textContent = duration(Math.max(state.todayBest, live));
  $("allRec").textContent = duration(Math.max(state.allTime?.ms ?? 0, live));
  const last = state.last;
  $("culprit").textContent = last
    ? `Last culprit: ${who(last.country)} ruined it after ${duration(last.ruinedMs)}`
    : "Nobody has pressed it yet.";
  renderButton();
}

function renderButton(): void {
  const cracked = isCracked();
  big.classList.toggle("cracked", cracked);
  big.setAttribute("aria-disabled", String(cracked));
  $("hint").textContent = cracked
    ? "You pressed it. Your button is broken until midnight UTC."
    : "Hold for 3 seconds to press. Please don't.";
}

let lastSecond = -1;
function tick(): void {
  const ms = streakMs();
  const second = Math.floor(ms / 1000);
  if (state && second !== lastSecond) {
    lastSecond = second;
    $("timer").textContent = clock(ms);
    renderSlow();
    setHeat(ms);
    if (second % 10 === 0) renderWall(); // keeps "time ago" fresh
  }
  requestAnimationFrame(tick);
}

// ---------- holding the button ----------

interface Hold {
  t0: number;
  start: Promise<HoldStartResult>;
  finished: boolean;
}
let hold: Hold | null = null;

function endHoldVisual(): void {
  hold = null;
  stopTension();
  root.style.setProperty("--hold", "0");
  document.body.classList.remove("holding");
}

function beginHold(): void {
  if (hold || !state) return;
  if (isCracked()) return toast(FAIL_TEXT.already_pressed);
  const h: Hold = {
    t0: performance.now(),
    start: post<HoldStartResult>("/api/hold/start").catch(() => ({ ok: false, reason: "error" }) as const),
    finished: false,
  };
  hold = h;
  document.body.classList.add("holding");
  startTension(HOLD_MS);
  h.start.then((r) => {
    if (!r.ok && hold === h && !h.finished) {
      endHoldVisual();
      fail(r.reason);
    }
  });
  const step = () => {
    if (hold !== h) return;
    const p = Math.min(1, (performance.now() - h.t0) / HOLD_MS);
    root.style.setProperty("--hold", p.toFixed(3));
    if (p >= 1) void finishHold(h);
    else requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

async function finishHold(h: Hold): Promise<void> {
  h.finished = true;
  const s = await h.start;
  if (!s.ok) {
    if (hold === h) endHoldVisual();
    return fail(s.reason);
  }
  let r: HoldEndResult;
  try {
    r = await post<HoldEndResult>("/api/hold/end", { holdId: s.holdId });
  } catch {
    r = { ok: false, reason: "error" };
  }
  endHoldVisual();
  if (!r.ok) return fail(r.reason);
  config.pressedDay = dayOf(serverNow());
  renderButton();
  onPressed(r.press);
}

function releaseHold(): void {
  if (!hold || hold.finished) return;
  const h = hold;
  endHoldVisual();
  toast(FAIL_TEXT.early);
  h.start.then((r) => r.ok && post("/api/hold/cancel", { holdId: r.holdId }).catch(() => {}));
}

function onPressed(press: PressInfo): void {
  // Wait for the everyone-sees-it moment to play before asking them to confess.
  setTimeout(() => sharePressed(press.country, press.ruinedMs), 1800);
}

big.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  big.setPointerCapture(e.pointerId);
  beginHold();
});
big.addEventListener("pointerup", releaseHold);
big.addEventListener("pointercancel", releaseHold);
big.addEventListener("lostpointercapture", releaseHold);
big.addEventListener("contextmenu", (e) => e.preventDefault());
big.addEventListener("keydown", (e) => {
  if ((e.key === " " || e.key === "Enter") && !e.repeat) {
    e.preventDefault();
    beginHold();
  }
});
big.addEventListener("keyup", (e) => {
  if (e.key === " " || e.key === "Enter") releaseHold();
});
big.addEventListener("blur", releaseHold);

// ---------- local test mode (the server refuses these calls in production) ----------

function setupDevPanel(): void {
  if (!config.devMode) return;
  const box = $("dev");
  box.hidden = false;
  const panel = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = "Test mode";
  panel.append(summary);
  box.append(panel);
  let auto: ReturnType<typeof setTimeout> | undefined;
  const add = (label: string, fn: (b: HTMLButtonElement) => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.onclick = () => fn(b);
    panel.append(b);
  };
  add("Simulate a press", () => void post("/api/dev/simulate"));
  add("Auto-simulate: off", (b) => {
    if (auto) {
      clearTimeout(auto);
      auto = undefined;
      b.textContent = "Auto-simulate: off";
      return;
    }
    b.textContent = "Auto-simulate: on";
    const loop = () => {
      void post("/api/dev/simulate");
      auto = setTimeout(loop, 4000 + Math.random() * 12000);
    };
    loop();
  });
  add("Give me my press back", async () => {
    await post("/api/dev/reset-me");
    config.pressedDay = null;
    renderButton();
  });
}

// ---------- start ----------

async function start(): Promise<void> {
  try {
    config = (await (await fetch("/api/config", { credentials: "same-origin" })).json()) as ConfigResponse;
  } catch {
    // keep defaults; the server enforces the rules anyway
  }
  setupDevPanel();
  setupSound();
  setupShare();
  startTeasing();
  startBragTimer(isCracked);
  connect(onMessage, (up) => {
    if (!up) $("online").textContent = "Reconnecting…";
  });
  requestAnimationFrame(tick);
}
void start();
