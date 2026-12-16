// Wall of Shame: country rankings, live feed, and the Biggest Villain.
import type { StateMessage } from "../shared/protocol";
import { ago, countryName, duration, flag } from "./format";

const $ = (id: string) => document.getElementById(id)!;
let tab: "today" | "all" = "today";
let last: StateMessage | null = null;
let offset = 0;

function li(...children: (string | HTMLElement)[]): HTMLLIElement {
  const el = document.createElement("li");
  el.append(...children);
  return el;
}

function span(cls: string, text: string): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = cls;
  el.textContent = text;
  return el;
}

function empty(text: string): HTMLLIElement {
  const el = li(text);
  el.className = "empty";
  return el;
}

export function renderWall(state: StateMessage | null = last, serverOffset = offset): void {
  if (!state) return;
  last = state;
  offset = serverOffset;
  const now = Date.now() + offset;

  const rows = tab === "today" ? state.wallToday : state.wallAllTime;
  $("ranking").replaceChildren(
    ...(rows.length
      ? rows.map(([code, n], i) =>
          li(span("pos", `${i + 1}.`), span("name", `${flag(code)} ${countryName(code)}`), span("n", n.toLocaleString())),
        )
      : [empty(tab === "today" ? "Nobody has pressed it today. Yet." : "Humanity is spotless. For now.")]),
  );

  $("feed").replaceChildren(
    ...(state.feed.length
      ? state.feed.map((p) => {
          const meta = document.createElement("span");
          meta.className = "meta";
          const b = document.createElement("b");
          b.textContent = duration(p.ruinedMs);
          meta.append("ruined ", b, document.createElement("br"), ago(now - p.at));
          return li(span("flag", flag(p.country)), span("name", countryName(p.country)), meta);
        })
      : [empty("No presses yet.")]),
  );

  const v = $("villain");
  v.hidden = !state.villain;
  if (state.villain) {
    v.replaceChildren(
      span("flag", flag(state.villain.country)),
      span("", "Biggest Villain today: "),
      Object.assign(document.createElement("strong"), { textContent: countryName(state.villain.country) }),
      span("", ` ruined the day's longest streak (${duration(state.villain.ruinedMs)}).`),
    );
  }
}

function select(next: "today" | "all"): void {
  tab = next;
  $("tabToday").setAttribute("aria-selected", String(next === "today"));
  $("tabAll").setAttribute("aria-selected", String(next === "all"));
  renderWall();
}

$("tabToday").addEventListener("click", () => select("today"));
$("tabAll").addEventListener("click", () => select("all"));
// Arrow keys move between tabs, as screen-reader users expect.
$("tabToday").parentElement!.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  const next = tab === "today" ? "all" : "today";
  select(next);
  $(next === "today" ? "tabToday" : "tabAll").focus();
});
