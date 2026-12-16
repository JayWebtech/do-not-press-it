// Temptation and drama: teasing lines, glow, sound, the "PRESSED IT" moment.
import type { PressInfo } from "../shared/protocol";
import { who } from "./format";

const $ = (id: string) => document.getElementById(id)!;
const root = document.documentElement;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

// Original lines. Teasing the reader, never any nationality.
export const TEASES = [
  "Nobody would know.",
  "Your country would know.",
  "It's probably not even connected.",
  "Just a little press. A tiny one.",
  "What's the worst that could happen?",
  "I'm extra shiny today, don't you think?",
  "Go on. Make history.",
  "Everyone else is being so well-behaved. Boring.",
  "It's not a trap. Probably.",
  "I won't tell if you won't.",
  "Three seconds. That's nothing.",
  "They'll forgive you. Eventually.",
  "Buttons are made to be pressed.",
  "Your thumb looks bored.",
  "The timer is getting smug.",
  "I promise I'm just a button.",
  "Somebody is going to do it. Why not you?",
  "Imagine the bragging rights.",
  "One press a day. Use it or lose it.",
  "You'd be famous. Sort of.",
  "The suspense is worse than the press.",
  "Even a cat would have pressed me by now.",
  "Is it warm in here, or is it me?",
  "Psst. Over here. Big red thing.",
  "Resisting is so last century.",
];

let teaseIndex = Math.floor(Math.random() * TEASES.length);
function nextTease(): void {
  const el = $("tease");
  el.classList.add("fade");
  setTimeout(() => {
    teaseIndex = (teaseIndex + 1 + Math.floor(Math.random() * 3)) % TEASES.length;
    el.textContent = TEASES[teaseIndex];
    el.classList.remove("fade");
  }, 400);
}

export function startTeasing(): void {
  $("tease").textContent = TEASES[teaseIndex];
  setInterval(nextTease, 6500);
}

/** 0 at a fresh streak, 1 after about an hour. Drives glow, pulse speed and shake. */
export function setHeat(streakMs: number): void {
  const heat = Math.min(1, Math.log10(1 + streakMs / 1000) / Math.log10(1 + 3600));
  root.style.setProperty("--heat", heat.toFixed(3));
  $("wrap").classList.toggle("wrap-shake", heat > 0.6 && !reducedMotion.matches);
}

// ---------- sound (off by default) ----------

let soundOn = localStorage.getItem("dp_sound") === "on";
let audio: AudioContext | null = null;

function ctx(): AudioContext | null {
  if (!soundOn) return null;
  audio ??= new AudioContext();
  if (audio.state === "suspended") void audio.resume();
  return audio;
}

function renderSoundButton(): void {
  const b = $("sound");
  b.setAttribute("aria-pressed", String(soundOn));
  $("soundIcon").textContent = soundOn ? "🔊" : "🔇";
  $("soundLabel").textContent = soundOn ? "Sound on" : "Sound off";
}

export function setupSound(): void {
  renderSoundButton();
  $("sound").addEventListener("click", () => {
    soundOn = !soundOn;
    localStorage.setItem("dp_sound", soundOn ? "on" : "off");
    renderSoundButton();
    ctx();
  });
}

let tension: { osc: OscillatorNode; lfo: OscillatorNode; gain: GainNode } | null = null;

/** A rising, wobbling hum while the button is held. */
export function startTension(holdMs: number): void {
  const a = ctx();
  if (!a || tension) return;
  const t = a.currentTime;
  const osc = a.createOscillator();
  const lfo = a.createOscillator();
  const lfoGain = a.createGain();
  const filter = a.createBiquadFilter();
  const gain = a.createGain();
  osc.type = "sawtooth";
  osc.frequency.setValueAtTime(70, t);
  osc.frequency.exponentialRampToValueAtTime(420, t + holdMs / 1000);
  lfo.frequency.setValueAtTime(4, t);
  lfo.frequency.linearRampToValueAtTime(14, t + holdMs / 1000);
  lfoGain.gain.value = 18;
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(400, t);
  filter.frequency.exponentialRampToValueAtTime(2400, t + holdMs / 1000);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.12, t + holdMs / 1000);
  lfo.connect(lfoGain).connect(osc.frequency);
  osc.connect(filter).connect(gain).connect(a.destination);
  osc.start();
  lfo.start();
  tension = { osc, lfo, gain };
}

export function stopTension(): void {
  if (!tension || !audio) return;
  const { osc, lfo, gain } = tension;
  const t = audio.currentTime;
  gain.gain.cancelScheduledValues(t);
  gain.gain.setValueAtTime(gain.gain.value, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
  osc.stop(t + 0.2);
  lfo.stop(t + 0.2);
  tension = null;
}

/** A two-tone alarm, about 1.6 s. */
function alarm(): void {
  const a = ctx();
  if (!a) return;
  const t = a.currentTime;
  const osc = a.createOscillator();
  const gain = a.createGain();
  osc.type = "square";
  for (let i = 0; i < 4; i++) osc.frequency.setValueAtTime(i % 2 ? 660 : 880, t + i * 0.4);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.08, t + 0.05);
  gain.gain.setValueAtTime(0.08, t + 1.45);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 1.6);
  osc.connect(gain).connect(a.destination);
  osc.start(t);
  osc.stop(t + 1.65);
}

// ---------- the moment someone presses it ----------

let bannerTimer: ReturnType<typeof setTimeout> | undefined;
let lastFlash = 0;
export function announcePress(press: PressInfo): void {
  const banner = $("banner");
  banner.textContent = `${who(press.country)} PRESSED IT`;
  banner.classList.add("on");
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => banner.classList.remove("on"), 3200);
  // A burst of presses must never turn into a strobe: flash and alarm at most once every 4 s.
  if (performance.now() - lastFlash < 4000) return;
  lastFlash = performance.now();
  alarm();
  // A single soft fade, never a strobe, and skipped entirely for reduced motion.
  if (!reducedMotion.matches) {
    const flash = $("flash");
    flash.classList.remove("on");
    void flash.offsetWidth; // restart the animation
    flash.classList.add("on");
  }
}
