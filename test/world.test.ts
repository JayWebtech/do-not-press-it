import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { dayStartMs } from "../src/shared/protocol";
import { devModeAllowed } from "../src/worker/index";
import type { Env } from "../src/worker/env";
import { IP_DAILY_PRESS_CAP, World } from "../src/worker/world";

const DAY = "2026-12-16";
const NOON = dayStartMs(DAY) + 12 * 3600_000;

/** Runs `fn` inside a fresh World whose clock we control. */
async function withWorld(fn: (world: World, clock: { t: number }) => Promise<void>): Promise<void> {
  const stub = env.WORLD.get(env.WORLD.newUniqueId());
  await runInDurableObject(stub, async (world: World) => {
    const clock = { t: NOON };
    world.now = () => clock.t;
    await fn(world, clock);
  });
}

/** The Worker's own fetch handler. */
const worker = (exports as unknown as { default: Fetcher }).default;

const visitor = (ip: string, country = "BR", pressCookie: string | null = null) => ({ ip, country, pressCookie });

async function startOk(world: World, ip: string, country = "BR", cookie: string | null = null): Promise<string> {
  const r = await world.holdStart(visitor(ip, country, cookie));
  if (!r.ok) throw new Error(`hold start failed: ${r.reason}`);
  return r.holdId;
}

describe("simultaneous presses", () => {
  it("counts only the first finisher and does not use up the second person's press", async () => {
    await withWorld(async (world, clock) => {
      await world.state(); // the streak starts now
      clock.t += 60_000; // let it run a minute
      const a = await startOk(world, "1.1.1.1", "BR");
      clock.t += 200;
      const b = await startOk(world, "2.2.2.2", "NG");

      clock.t += 3_000;
      const first = await world.holdEnd({ holdId: a, pressCookie: null });
      const second = await world.holdEnd({ holdId: b, pressCookie: null });

      expect(first.ok).toBe(true);
      expect(first.ok && first.press.country).toBe("BR");
      expect(first.ok && first.press.ruinedMs).toBe(63_200);
      expect(second).toEqual({ ok: false, reason: "beaten" });
      expect((await world.state()).feed).toHaveLength(1);

      // The second person still has today's press: a fresh hold works.
      clock.t += 10_000;
      const again = await startOk(world, "2.2.2.2", "NG");
      clock.t += 3_000;
      const retry = await world.holdEnd({ holdId: again, pressCookie: null });
      expect(retry.ok && retry.press).toMatchObject({ country: "NG", ruinedMs: 13_000 });
    });
  });

  it("is atomic when both requests arrive together", async () => {
    await withWorld(async (world, clock) => {
      const ids = await Promise.all(["a", "b", "c", "d"].map((ip) => startOk(world, ip)));
      clock.t += 3_500;
      const results = await Promise.all(ids.map((holdId) => world.holdEnd({ holdId, pressCookie: null })));
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok && r.reason === "beaten")).toHaveLength(3);
    });
  });
});

describe("repeat presses", () => {
  it("allows one press per signed cookie per UTC day", async () => {
    await withWorld(async (world, clock) => {
      const id = await startOk(world, "1.1.1.1");
      clock.t += 3_000;
      const r = await world.holdEnd({ holdId: id, pressCookie: null });
      expect(r.ok).toBe(true);
      const cookie = r.cookie!;
      expect(cookie.startsWith(`${DAY}.`)).toBe(true);

      clock.t += 5_000;
      expect(await world.holdStart(visitor("1.1.1.1", "BR", cookie))).toEqual({ ok: false, reason: "already_pressed" });
      // Even if a hold was started before the cookie arrived, ending it with the cookie is refused.
      const sneaky = await startOk(world, "1.1.1.1");
      clock.t += 3_000;
      expect(await world.holdEnd({ holdId: sneaky, pressCookie: cookie })).toEqual({
        ok: false,
        reason: "already_pressed",
      });

      // Tampered cookies don't count as pressed, but can't fake a different day either.
      expect((await world.holdStart(visitor("9.9.9.9", "BR", cookie.replace(DAY, "2026-12-17")))).ok).toBe(true);

      // Next UTC day the same cookie no longer blocks.
      clock.t = dayStartMs("2026-12-17") + 1_000;
      expect((await world.holdStart(visitor("1.1.1.1", "BR", cookie))).ok).toBe(true);
    });
  });

  it("caps presses per IP per day (generous for shared mobile IPs)", async () => {
    await withWorld(async (world, clock) => {
      for (let i = 0; i < IP_DAILY_PRESS_CAP; i++) {
        const id = await startOk(world, "100.64.0.1");
        clock.t += 3_000;
        expect((await world.holdEnd({ holdId: id, pressCookie: null })).ok).toBe(true);
      }
      expect(await world.holdStart(visitor("100.64.0.1"))).toEqual({ ok: false, reason: "rate_limited" });
      expect((await world.holdStart(visitor("100.64.0.2"))).ok).toBe(true);
    });
  });
});

describe("missing SECRET", () => {
  it("refuses the press without recording it, so nobody gets a free uncounted press", async () => {
    await withWorld(async (world, clock) => {
      const id = await startOk(world, "1.1.1.1");
      (world as unknown as { env: Env }).env = { ...env, SECRET: "" };
      clock.t += 3_000;
      await expect(world.holdEnd({ holdId: id, pressCookie: null })).rejects.toThrow("SECRET is not set");
      expect((await world.state()).feed).toHaveLength(0);
    });
  });
});

describe("early release", () => {
  it("rejects a hold shorter than 3 seconds on the server clock and leaves the streak alone", async () => {
    await withWorld(async (world, clock) => {
      const before = (await world.state()).streakStart;
      const id = await startOk(world, "1.1.1.1");
      clock.t += 1_500;
      expect(await world.holdEnd({ holdId: id, pressCookie: null })).toEqual({ ok: false, reason: "early" });
      expect((await world.state()).streakStart).toBe(before);
      // The hold is gone: it can't be finished later.
      clock.t += 5_000;
      expect(await world.holdEnd({ holdId: id, pressCookie: null })).toEqual({ ok: false, reason: "no_hold" });
      // A cancelled hold can't be finished either.
      const id2 = await startOk(world, "1.1.1.1");
      await world.holdCancel(id2);
      clock.t += 3_000;
      expect(await world.holdEnd({ holdId: id2, pressCookie: null })).toEqual({ ok: false, reason: "no_hold" });
    });
  });

  it("waits out a hold that ends a few ms early instead of rejecting it", async () => {
    await withWorld(async (world, clock) => {
      const id = await startOk(world, "1.1.1.1");
      clock.t += 2_900;
      const pending = world.holdEnd({ holdId: id, pressCookie: null });
      // The server's own clock reaches 3 s while it waits out the last 100 ms.
      await new Promise((r) => setTimeout(r, 30));
      clock.t += 100;
      expect((await pending).ok).toBe(true);
    });
  });
});

describe("midnight rollover", () => {
  it("ends a running streak at midnight, credits it to the old day, and starts a new round", async () => {
    await withWorld(async (world, clock) => {
      clock.t = dayStartMs(DAY) + 23 * 3600_000; // 23:00 UTC
      const id = await startOk(world, "1.1.1.1", "JP");
      clock.t += 3_000;
      expect((await world.holdEnd({ holdId: id, pressCookie: null })).ok).toBe(true);
      const pressAt = clock.t;

      clock.t = dayStartMs("2026-12-17") + 10 * 60_000; // 00:10 next day
      const s = await world.state();
      expect(s.day).toBe("2026-12-17");
      expect(s.streakStart).toBe(dayStartMs("2026-12-17"));
      expect(s.todayBest).toBe(0);
      expect(s.wallToday).toEqual([]);
      expect(s.allTime).toEqual({ ms: dayStartMs("2026-12-17") - pressAt, country: null, day: DAY });
    });
  });

  it("refuses a hold that straddles midnight without using the press", async () => {
    await withWorld(async (world, clock) => {
      clock.t = dayStartMs("2026-12-17") - 1_000;
      const id = await startOk(world, "1.1.1.1");
      clock.t += 3_000;
      expect(await world.holdEnd({ holdId: id, pressCookie: null })).toEqual({ ok: false, reason: "new_round" });
      expect((await world.holdStart(visitor("1.1.1.1"))).ok).toBe(true);
    });
  });

  it("fills in days when nobody visited", async () => {
    await withWorld(async (world, clock) => {
      await world.state(); // round starts at noon on DAY
      clock.t = dayStartMs("2026-12-19") + 5_000;
      const s = await world.state();
      expect(s.day).toBe("2026-12-19");
      expect(s.allTime?.ms).toBe(24 * 3600_000); // 17th and 18th were full, untouched days
    });
  });

  it("picks the Biggest Villain from today's longest ruined streak", async () => {
    await withWorld(async (world, clock) => {
      const press = async (country: string, wait: number) => {
        clock.t += wait;
        const id = await startOk(world, country, country);
        clock.t += 3_000;
        await world.holdEnd({ holdId: id, pressCookie: null });
      };
      await press("BR", 10_000);
      await press("NG", 120_000);
      await press("FR", 5_000);
      const s = await world.state();
      expect(s.villain?.country).toBe("NG");
      expect(s.todayBest).toBe(123_000);
      expect(s.wallToday.map(([c]) => c).sort()).toEqual(["BR", "FR", "NG"]);
      expect(s.feed[0].country).toBe("FR");
    });
  });
});

describe("test mode", () => {
  it("can only be enabled with ENV=dev on localhost", () => {
    expect(devModeAllowed({ ENV: "dev" }, new URL("http://localhost:8787/"))).toBe(true);
    expect(devModeAllowed({ ENV: "dev" }, new URL("https://dontpressit.example/"))).toBe(false);
    expect(devModeAllowed({ ENV: "production" }, new URL("http://localhost:8787/"))).toBe(false);
    expect(devModeAllowed({ ENV: "" }, new URL("http://127.0.0.1/"))).toBe(false);
  });

  it("hides the dev API on a real hostname", async () => {
    const res = await worker.fetch("https://dontpressit.example/api/dev/simulate", {
      method: "POST",
      headers: { Origin: "https://dontpressit.example" },
    });
    expect(res.status).toBe(404);
  });
});

describe("fairness", () => {
  it("rejects API posts from other sites", async () => {
    const res = await worker.fetch("https://dontpressit.example/api/hold/start", {
      method: "POST",
      headers: { Origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
  });

});
