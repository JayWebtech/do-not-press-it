# Don't Press It

One button for the whole world, and a live timer showing how long humanity has resisted pressing it.
Anyone can press it (hold for 3 seconds). Pressing resets the timer for everyone and puts the presser's
country on the Wall of Shame. Each person gets one press per UTC day.

## How it works

- **Cloudflare Worker** (`src/worker/index.ts`) serves the static page from `public/` and the API.
- **One SQLite-backed Durable Object** (`src/worker/world.ts`) is the single source of truth: the streak,
  presses, records, and the live WebSocket connections (hibernating, so idle visitors cost nothing).
- The server sends the streak start time and its own clock once. Each browser ticks the timer itself.
  Broadcasts are batched to at most 2 per second, and online counts to one every 5 seconds.
- **Rounds:** every UTC day is a new round. At midnight UTC the running streak ends, counts for the old
  day, and a new streak starts at 00:00:00. The all-time record is the longest streak in any one round.
- **Fairness:** the country comes from Cloudflare (`request.cf.country`), never the browser. The server
  records when a hold starts and checks that 3 seconds passed on its own clock. If two people finish together,
  only the first counts. The second sees "Someone beat you to it" and keeps their press.
- **Abuse limits:** a signed cookie for the daily press, and per-IP limits (50 presses per day, 120 hold
  attempts per minute) that are generous enough for many people sharing one mobile network IP.
  There is no "are you a robot" check, so a script that clears its cookies can press up to 50 times a day
  from one IP.
- **Privacy:** raw IPs are never stored. The server keeps salted SHA-256 hashes, deletes them all at
  midnight UTC, and picks a new salt. Unknown countries and Tor appear as "Somewhere suspicious".

## Files

| Path | What it is |
| --- | --- |
| `src/worker/index.ts` | Worker: routing, API, cookies, Open Graph URL rewriting |
| `src/worker/world.ts` | Durable Object: game rules, storage, WebSockets, midnight alarm |
| `src/worker/util.ts` | Signed cookies, IP hashing, country normalisation |
| `src/shared/protocol.ts` | Message types shared by server and browser |
| `src/client/*.ts` | Browser code: timer and button (`main.ts`), wall, effects and sound, sharing |
| `public/` | `index.html`, `style.css`, `favicon.svg`, `og.png` (link preview). `app.js` is built. |
| `test/world.test.ts` | Tests for simultaneous presses, repeat presses, early release, midnight rollover |
| `scripts/og.html` | Source of `public/og.png` |
| `wrangler.jsonc` | Cloudflare config (production values) |
| `.dev.vars` | Local-only settings: test mode and a dev secret. Never uploaded. |

## Run it on your computer

You need [Node.js](https://nodejs.org) 20 or newer.

1. Open a terminal in this folder and install the tools:

   ```bash
   npm install
   ```

2. Start the local server:

   ```bash
   npm run dev
   ```

3. Open <http://localhost:8787> in two browser windows. Both show the same timer.

If port 8787 is busy, run `npx wrangler dev --port 8799` instead and open <http://localhost:8799>.

### Local test mode

Locally, a **Test mode** panel appears in the bottom-left corner. It can:

- **Simulate a press** from a random country,
- **Auto-simulate** presses every 4–20 seconds,
- **Give me my press back**, so you can press again today.

Test mode is impossible to turn on in production. It needs **both** `ENV=dev`, which only `.dev.vars` sets
(that file is never uploaded), **and** a `localhost` address. The production config sets `ENV=production`,
and a deployed Worker is never served from `localhost`. A test checks this.

### Run the tests

```bash
npm test
```

Type-check everything:

```bash
npm run check
```

## Put it on the internet (Cloudflare)

A free Cloudflare account is enough.

1. Log in to Cloudflare from the terminal. A browser window opens; approve it.

   ```bash
   npx wrangler login
   ```

2. Create the cookie-signing secret. When asked for a value, paste a long random string. You can make one
   with `openssl rand -base64 32`. If Wrangler asks to create the Worker, answer yes.

   ```bash
   npx wrangler secret put SECRET
   ```

3. Deploy:

   ```bash
   npm run deploy
   ```

   Wrangler prints your live address, like `https://dont-press-it.<your-subdomain>.workers.dev`.

4. Optional: use your own domain. In the dashboard, open **Workers & Pages → dont-press-it → Settings →
   Domains & Routes → Add → Custom domain**.

To deploy changes later, run `npm run deploy` again. Link previews (Open Graph and X cards) use whatever
address the page is served from, so they need no extra setup.

### Change the preview image

Edit `scripts/og.html`, then run `npm run og` (it uses Google Chrome on macOS) and deploy.

## Settings you might want to change

In `src/worker/world.ts`:

- `IP_DAILY_PRESS_CAP`: presses allowed per IP per day (default 50).
- `IP_HOLDS_PER_MINUTE`: hold attempts per IP per minute (default 120).

In `src/client/fx.ts`:

- `TEASES`: the 25 lines the button uses to tempt people.
