// Share cards: a 1200x675 image drawn in the browser, plus download and "Post on X".
import { countryName, duration, flag } from "./format";

const $ = (id: string) => document.getElementById(id)!;
const W = 1200;
const H = 675;

function wrap(c: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const test = line ? `${line} ${word}` : word;
    if (c.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else line = test;
  }
  if (line) lines.push(line);
  return lines;
}

export function drawCard(canvas: HTMLCanvasElement, headline: string, sub: string): void {
  const c = canvas.getContext("2d")!;
  const bg = c.createRadialGradient(W * 0.72, H * 0.5, 40, W * 0.6, H * 0.5, W * 0.8);
  bg.addColorStop(0, "#2a1220");
  bg.addColorStop(1, "#0c0a10");
  c.fillStyle = bg;
  c.fillRect(0, 0, W, H);

  // The button.
  const bx = 930;
  const by = 350;
  const r = 165;
  c.fillStyle = "#1a1418";
  c.beginPath();
  c.ellipse(bx, by + 40, r + 30, r * 0.55 + 20, 0, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = "#4a030c";
  c.beginPath();
  c.ellipse(bx, by + 22, r, r * 0.9, 0, 0, Math.PI * 2);
  c.fill();
  const dome = c.createRadialGradient(bx - 40, by - 50, 10, bx, by, r);
  dome.addColorStop(0, "#ff6170");
  dome.addColorStop(0.55, "#e0122b");
  dome.addColorStop(1, "#7a0614");
  c.fillStyle = dome;
  c.shadowColor = "#ff2a40";
  c.shadowBlur = 60;
  c.beginPath();
  c.arc(bx, by, r, 0, Math.PI * 2);
  c.fill();
  c.shadowBlur = 0;
  c.fillStyle = "rgba(255,255,255,0.55)";
  c.beginPath();
  c.ellipse(bx - 55, by - 70, 60, 34, -0.5, 0, Math.PI * 2);
  c.fill();

  // Text.
  c.textBaseline = "top";
  c.fillStyle = "#ff4a5c";
  c.font = "800 34px system-ui, -apple-system, Segoe UI, sans-serif";
  c.fillText("DON'T PRESS IT", 70, 70);
  c.fillStyle = "#f4eee8";
  c.font = "800 64px system-ui, -apple-system, Segoe UI, sans-serif";
  let y = 150;
  for (const line of wrap(c, headline, 640).slice(0, 5)) {
    c.fillText(line, 70, y);
    y += 76;
  }
  c.fillStyle = "#a69cad";
  c.font = "500 40px system-ui, -apple-system, Segoe UI, sans-serif";
  for (const line of wrap(c, sub, 640).slice(0, 2)) {
    c.fillText(line, 70, y + 20);
    y += 44;
  }
  c.font = "600 28px system-ui, -apple-system, Segoe UI, sans-serif";
  c.fillText(location.host, 70, H - 80);
}

export function openShare(headline: string, sub: string, text: string): void {
  drawCard($("card") as HTMLCanvasElement, headline, sub);
  $("shareText").textContent = text;
  ($("postX") as HTMLAnchorElement).href =
    `https://x.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(location.origin)}`;
  const dialog = $("share") as HTMLDialogElement;
  if (!dialog.open) dialog.showModal();
}

export function sharePressed(country: string, ruinedMs: number): void {
  const from = country === "XX" ? "somewhere suspicious" : countryName(country);
  const text = `I ruined humanity's ${duration(ruinedMs)} streak. Sorry from ${from} ${flag(country)}`;
  openShare(`I ruined humanity's ${duration(ruinedMs)} streak.`, `Sorry from ${from} ${flag(country)}`, text);
}

export function shareResisted(ms: number): void {
  const text = `I resisted the button for ${duration(ms)}. Can you?`;
  openShare(`I resisted the button for ${duration(ms)}.`, "Can you?", text);
}

export function setupShare(): void {
  $("closeShare").addEventListener("click", () => ($("share") as HTMLDialogElement).close());
  $("download").addEventListener("click", () => {
    ($("card") as HTMLCanvasElement).toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "dont-press-it.png";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }, "image/png");
  });
}

/** After a minute of not pressing, offer bragging rights. Counts only time this page is open. */
export function startBragTimer(hasPressed: () => boolean): void {
  const brag = $("brag") as HTMLButtonElement;
  const t0 = performance.now();
  const update = () => {
    const ms = performance.now() - t0;
    brag.hidden = ms < 60_000 || hasPressed();
    brag.textContent = `🏅 You've resisted ${duration(Math.floor(ms / 60_000) * 60_000)}. Share it`;
  };
  brag.addEventListener("click", () => shareResisted(Math.floor((performance.now() - t0) / 60_000) * 60_000));
  setInterval(update, 5_000);
}
