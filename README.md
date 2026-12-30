# Boardle

Board game Wordle using the Top 100 from BoardGameGeek.

Play it [here](https://boardle.app/).

## Features

- **Daily puzzle** — the same game for everyone, chosen from a published
  schedule and resetting at midnight in Brasília time (BRT).
- **Free play** — a random game; play as many as you like.
- **Five guesses** with feedback on rank, year, player count, play time,
  weight, and shared themes (BGG categories plus curated BGG families).
- **Finer rank feedback** — the answer is described as slightly, clearly, or
  much better/worse, not just higher/lower.
- **Hints** — after three guesses you can reveal one hint.
- **Give up** — reveal the answer when you are stuck.
- **Rich reveal** — cover image, description, designer, themes, weight,
  rating, and games with similar themes.
- **Shareable results** — spoiler-free emoji grid, a generated result image with
  a play link, and challenge links.
- **Past puzzle archive** — replay any earlier daily from the Archive; archive
  games do not affect stats.
- **Stats** — games played, win rate, streaks, and guess distribution, stored
  locally and synced across browsers when you log in to an account.
- **Accounts** — optional email/password accounts with email verification,
  password reset, and cross-browser daily progress, stats, theme, and mode sync.
- **Anonymous analytics** — first-party round-level telemetry stored in
  Cloudflare D1 (separate from account data; no IP logging, typed search
  queries, or third-party trackers).
- **Custom challenges** — a shareable `?c=<token>` link opens a specific game
  without exposing its BGG id, `?seed=<anything>` opens a repeatable random
  game, and `?d=YYYY-MM-DD` opens a past daily from the archive.
- **Onboarding** — a “How to play” modal for first-time players, also available
  from the header.
- **Theme** — light/dark toggle that follows the system preference by default.
- **Installable PWA** — add Boardle to the Home Screen on iOS or install it on
  Android/desktop; the app shell and puzzle data are cached for offline play.
- **Accessibility and mobile polish** — keyboard support, ARIA labels, focus
  styles, reduced-motion support, and responsive layouts.
- **Social preview** — Open Graph and Twitter card metadata with a generated
  preview image.

## Game data

The game catalogue lives in `public/data/games.edn` and is generated from the
BoardGameGeek XML API. It contains the 100 current games with BGG ranks, basic
details, mechanics, descriptions, designers, categories, families, curated
themes, weight, rating, and image URLs. If a game leaves the Top 100 while still
scheduled for today or an upcoming daily puzzle, it is kept in the file with
`:archived true` so that puzzle stays playable; archived games are labelled in
the search box. Images are loaded directly from BoardGameGeek; no BGG artwork is
copied into this repository.

`public/data/daily.edn` maps BRT dates (`YYYY-MM-DD`) to BGG game ids. The
schedule is generated roughly two years ahead and existing dates are preserved
when the data is refreshed, so a published puzzle never changes because the Top
100 changed.

### How the daily game is chosen

For dates that are not in `daily.edn` the app falls back to the original
deterministic rule:

1. Format the current BRT date as `YYYY-MM-DD` (for example `2026-12-07`).
2. Hash the string `boardle:YYYY-MM-DD` with the 32-bit FNV-1a hash.
3. Take that hash modulo the number of games and use the result as the index
   into the game list.

The logic lives in `src/boardle/logic.cljs` and is covered by tests.

## Development

```
npm install
npm run dev
```

This serves the app at <http://localhost:3000> and reloads it when the
ClojureScript changes.

Start a ClojureScript REPL with:

```
npx shadow-cljs browser-repl
```

## Tests

Pure game logic lives in `src/boardle/logic.cljs` and is tested with
`cljs.test` on Node:

```
npm test
```

The test build is `:test` in `shadow-cljs.edn` and runs automatically after
compiling.

## Building for production

```
npm run build
```

The production bundle is written to `public/js`.

## Refreshing the game data

Create a BoardGameGeek application token, add it to the gitignored `.env` file
as `BGG_TOKEN=...`, then run:

```
npm run refresh-data
```

This reads the weekly public BGG Top 100 feed (BGG's ranking page is protected
by Cloudflare), resolves each game against the BGG XML API, rewrites
`public/data/games.edn`, and extends `public/data/daily.edn` without changing
existing dates.

Other data commands:

```
npm run refresh-metadata   # description, designers, categories, families, themes, thumbnail, weight, rating
npm run refresh-mechanics  # mechanics only
npm run refresh-families   # BGG families and curated themes only
npm run build-schedule     # extend the daily schedule
npm run validate-data      # sanity-check games.edn and daily.edn
```

Curated themes start with the game's BGG categories and add overlapping BGG
families from the `Theme`, `History`, `Country`, `Space`, `Occupation`,
`Animals`, and `Creatures` prefixes. A family must appear on at least two games
in the catalog to be included, so one-off labels do not clutter feedback and
added families can actually be shared. Games with only one BGG category also
keep their remaining curated family facets, giving sparse games like Obsession a
fuller theme set. Production, digital, player-count, series, and mechanic
families are ignored. The rule lives in `scripts/lib/themes.mjs` and is checked
by `validate-data`.

Never commit the token.

The weekly GitHub Actions workflow
(`.github/workflows/refresh-data.yml`) runs the same refresh and opens a pull
request when the data changes. Add the token as the `BGG_TOKEN` repository
secret. If the secret is missing the workflow skips itself instead of failing.

## Guess distribution analysis

`scripts/analyze-guess-distribution.mjs` models the information the app actually
shows and writes:

- `analysis/guess-distribution.json` — machine-readable results
- `analysis/guess-distribution.md` — human-readable comparison
- `analysis/guess-distribution.csv` — spreadsheet-friendly summary

```
npm run analyze:distribution
```

It compares three strategies:

- **Current game** — the dropdown shows only name and year. The first guess is
  random, then each guess is random among unguessed games whose year is still
  possible after the exact / later / earlier feedback.
- **BGG rank order (rank visible)** — a hypothetical where the player can see
  every rank and binary-searches the hidden game's rank.
- **Pure random** — five random guesses with no feedback.

## Feedback analysis

`scripts/analyze-info-sets.mjs` compares how different feedback attributes
change the distribution. It simulates the same random-consistent player with
year, rank, player count, play time, and mechanics available in different
combinations and writes:

- `analysis/info-sets.json` — machine-readable results
- `analysis/info-sets.md` — cumulative and per-guess comparisons

```
npm run analyze:info-sets
```

The key result is that mechanics feedback is by far the strongest signal,
followed by player count, play time, and rank. Year alone reaches 20% cumulative
success only on the fifth guess; year plus mechanics reaches it on the second.

## Top 500 difficulty analysis

`scripts/analyze-top500.mjs` compares the shipped Top 100 with a 2026-12-15 BGG
Top 500 snapshot and models what an auto-filtered guess list would do. It uses
the app's exact feedback semantics (rank buckets, numeric comparisons, and the
shared-mechanics intersection) and writes:

- `analysis/top500-difficulty.json` — machine-readable results
- `analysis/top500-difficulty.md` — full report
- `analysis/top500-difficulty.csv` — spreadsheet-friendly summary

```
npm run analyze:top500
```

The 500-game input is cached in `analysis/top500-games.json`; the 100-game
baseline is read from `public/data/games.edn`. The headline: year-only filtering
drops from 31.5% to 7.5% success within five guesses, while filtering by all
feedback raises both pools to 100% and makes the Top 500 average 2.5 guesses.

To compare other pool sizes, run `npm run analyze:pool-sizes` (100, 200, 300,
400, 500) or pass a custom list:

```
node scripts/analyze-top500.mjs --sizes 100,200,500
```

That writes `analysis/pool-size-sweep.json`, `.md`, and `.csv`. The pools are
nested prefixes of the same snapshot, so the rows are directly comparable.

## Accounts and cross-browser sync

Boardle accounts are optional. Local storage remains the offline source of
truth; when signed in, changes sync in the background and failures never block
gameplay.

- Register with **email, username, and password**; log in with **email and
  password only**.
- Emails and usernames are unique case-insensitively. Usernames are 3–20
  characters using letters, numbers, and underscores. Passwords are at least 8
  characters.
- Registrations must verify their email before logging in. Password reset links
  are also supported.
- Daily results are stored per BRT puzzle date and merged deterministically:
  completed beats in-progress, a win beats a loss, fewer guesses wins, and a
  date is never double-counted. Stats are derived from canonical per-date rows.
- Theme and mode preferences sync with last-write-wins timestamps.
- **No baseline import:** login replaces the local anonymous snapshot with the
  account state. Existing aggregate local stats are not uploaded, and there is
  no first-login sync prompt. New activity syncs normally afterward.

### Auth and sync API

All `/api/auth/*` and `/api/progress` routes are implemented in
`worker/auth.mjs`, `worker/progress.mjs`, and `worker/app.mjs`; analytics stays
in `worker/events.mjs`.

- `POST /api/auth/register`, `POST /api/auth/verify`,
  `POST /api/auth/resend-verification`
- `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- `POST /api/auth/forgot-password`, `POST /api/auth/reset-password`
- `GET/PUT /api/progress` (daily progress, derived stats, preferences)
- `GET /api/config` (public Turnstile site key)

Passwords use PBKDF2-SHA256 with per-user salts. On HTTPS, sessions use a
`__Host-boardle_session` cookie (`HttpOnly`, `Secure`, `Path=/`, `SameSite=Lax`,
no `Domain`); local HTTP development falls back to `boardle_session`. Only
SHA-256 token hashes are stored in D1. Verification and reset tokens are
consumed with an atomic conditional update, and password resets revoke all
sessions in a single D1 batch. Session `last_seen_at` is refreshed at most once
per hour to avoid D1 write amplification from polling. The schema lives in
`migrations-auth/` in the separate `boardle-auth` D1 database, bound as
`AUTH_DB`. Anonymous analytics events live in `boardle-analytics`, bound as
`ANALYTICS_DB`.

### Email provider and abuse protection

Production email is sent through **Resend Free** (3,000 emails/month, 100/day).
Cloudflare's free Email Sending only delivers to verified destination addresses
in your own account; arbitrary signup recipients require Workers Paid.

Verify `boardle.app` in Resend, create an API key, and set Worker secrets:

```bash
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put RESEND_FROM        # optional, defaults to Boardle <no-reply@boardle.app>
npx wrangler secret put TURNSTILE_SECRET_KEY
npx wrangler secret put TURNSTILE_SITE_KEY # public site key served by /api/config
```

In local development without `RESEND_API_KEY` or Turnstile secrets, verification
and reset links are logged to the Worker console and Turnstile checks are
skipped. In production, email-sending forms require Cloudflare Turnstile, and
Turnstile is verified **before** any D1-backed throttle write so invalid bot
requests cannot consume D1 writes. D1-backed throttles limit per-IP, per-email,
and global sends. The global daily email budget defaults to 80 (below Resend's
100/day hard cap) and is reserved with a single atomic conditional UPSERT so
concurrent requests cannot overshoot it; it can be overridden with the
`EMAIL_DAILY_BUDGET` var for testing. Login requires Turnstile on every
attempt, and login failures are throttled both per IP/email and per email
across all IPs. If Resend is unavailable, the API returns a retry-later error.

Worker-level rate limiting bindings in `wrangler.jsonc` reject request floods
before handlers run: `AUTH_RATE_LIMITER` allows 30 requests/minute per IP per
auth route and `EVENTS_RATE_LIMITER` allows 120 analytics requests/minute per
IP. They are approximate per Cloudflare location, so D1 throttles remain for
sustained abuse. For stronger pre-Worker protection, add Cloudflare WAF
rate-limiting rules for `POST /api/events` and `/api/auth/*` (and optionally a
managed challenge for suspicious traffic) in the Cloudflare dashboard.

Email addresses and message bodies pass through Resend, which retains logs for
30 days on the free plan. Account data is kept separate from anonymous
analytics.

## Analytics

Boardle records a small, anonymous, first-party event stream so you can answer
questions like: how many guesses and wins per player, daily vs. free play, and
when people play.

### What is collected

A random `player_id` and a `session_id` (rotated after 30 minutes of
inactivity) live in `localStorage`. Events carry UTC timestamps, a timezone
name and UTC offset, and—for daily/archive rounds—the BRT puzzle date. No
search text, IP addresses, user agents, or third-party trackers are stored.

| Event | When | Extra fields |
| --- | --- | --- |
| `session_start` | A new browser session begins | `entry_source`, `mode` |
| `round_start` | A puzzle attempt starts or resumes | `mode`, `puzzle_date`, `resumed` |
| `guess_submitted` | A non-duplicate guess is accepted | `guess_number`, `guess_game_id`, `is_correct`, `elapsed_ms` |
| `round_end` | Win, loss, or give up | `outcome`, `guesses`, `hints`, `duration_ms`, `answer_game_id` |
| `share_action` | Share/copy/image/challenge action | `action_type`, `success` |

`mode` is `daily`, `free`, `archive`, or `challenge`. A round is one puzzle
attempt; `round_id` links all events for that attempt. The client batches up to
50 events and flushes on `round_end`, on a 15-second timer, and via
`navigator.sendBeacon` when the page is hidden or unloaded. All analytics calls
are fail-open: storage, network, or D1 errors never affect gameplay.

The ingestion endpoint is `POST /api/events` in `worker/events.mjs`. It checks
same-origin requests, applies the `EVENTS_RATE_LIMITER` per-IP flood guard,
caps body size and batch size, validates every field, and writes valid rows to
D1 with `env.ANALYTICS_DB`. Invalid events are dropped; rate-limited requests
are silently dropped with `204`, and D1 errors are logged and still return
`204` so clients do not retry.

### Schema and setup

The D1 database `boardle-analytics` is bound as `ANALYTICS_DB` in
`wrangler.jsonc`. The table and its two indexes live in
`migrations/0001_create_events.sql`. Accounts and sync use the separate
`boardle-auth` D1 database, bound as `AUTH_DB`, with migrations in
`migrations-auth/`.

```bash
npm run db:migrate:local             # create both local D1 schemas for preview
npm run db:migrate                   # apply both sets of remote migrations
npm run db:migrate:local:auth        # local auth schema only
npm run db:migrate:local:analytics   # local analytics schema only
npm run db:migrate:auth              # remote auth schema only
npm run db:migrate:analytics         # remote analytics schema only
```

Deploying the Worker requires the remote migration to have been applied first.
The Workers Builds pipeline only builds and deploys assets + worker code; run
`npm run db:migrate` once before deploying (and after adding future migrations).

### Viewing the data

`scripts/analytics-queries.sql` contains ready-made SQL for per-player
summaries, per-player daily/free splits, win rates and guess distributions,
local-time activity, per-puzzle difficulty, abandonment, hint impact, share
actions, and DAU by BRT puzzle day. Print all of them as readable tables:

```bash
npm run analytics:report
npm run analytics:report -- --local   # local D1
npm run analytics:report -- --json    # machine-readable output
```

Wrangler's remote `--file` mode imports the SQL and only prints a summary such
as “Total queries executed”, so use the report script above instead.

For a one-off query:

```bash
npx wrangler d1 execute boardle-analytics --remote \
  --command "SELECT mode, outcome, COUNT(*) FROM events WHERE event_type = 'round_end' GROUP BY mode, outcome"
```

At current traffic (under 10 DAU) the event-per-row schema uses well under 1%
of D1 Free's daily write limit and 500 MB database cap. If traffic grows toward
1,000 DAU, move to round-level rollups or Workers Paid ($5/month) before the
raw event stream approaches the free-tier write limit.

## PWA and offline play

Boardle ships a web app manifest (`public/site.webmanifest`), iOS Home Screen
metadata in `public/index.html`, and a root-scoped service worker
(`public/sw.js`). The service worker precaches the app shell, fonts, icons, and
the current `games.edn` / `daily.edn` files, then uses a network-first strategy
for same-origin requests so online players always get the latest build and
schedule while offline players fall back to the cached copy. Analytics requests
(`/api/*`) and cross-origin BGG images are never intercepted.

- **iOS:** open Boardle in Safari, tap Share, then **Add to Home Screen**. The
  app opens in standalone mode without Safari chrome. iOS does not fire
  `beforeinstallprompt`, so Boardle shows a small dismissible install hint
  instead.
- **Android:** Chrome and other Chromium browsers fire
  `beforeinstallprompt`; Boardle captures it and shows an Install button in the
  same banner. Desktop Chromium can still install from the address bar.
- **Updates:** bump `CACHE_NAME` in `public/sw.js` whenever the precache list
  changes. Old `boardle-*` caches are deleted on activation.
- **iOS caveat:** Safari and an installed Home Screen app have separate
  `localStorage`. Log in on the installed app to pull the account's synced
  stats, preferences, and daily progress across browsers and devices.

## Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request:

- compiles the production ClojureScript build
- runs the `cljs.test` suite
- validates the EDN data files

## Deployment

The app is deployed on Cloudflare Workers with static assets served from
`public/`, the API in `worker/index.mjs`, and two D1 databases configured in
`wrangler.jsonc`: `boardle-analytics` (`ANALYTICS_DB`) for anonymous events and
`boardle-auth` (`AUTH_DB`) for accounts, sessions, throttles, and sync.

- **Git deploys:** connect the repository in Workers Builds and set the build
  command to `npm run build:ci`. Cloudflare's build image has no JDK, so that
  script installs a portable Temurin JRE before running the Shadow CLJS
  release build.
- **Manual deploys:** `npm run deploy` builds locally and runs
  `wrangler deploy`.
- **Database migrations:** run `npm run db:migrate` before the first deploy and
  whenever a new migration is added to `migrations/` or `migrations-auth/`.
- **Secrets:** configure `RESEND_API_KEY`, `TURNSTILE_SECRET_KEY`, and
  `TURNSTILE_SITE_KEY` for production accounts and email delivery.
- **Security headers:** `public/_headers` adds strict CSP and browser hardening
  headers to static assets, while API responses add `no-store` and security
  headers in `worker/http.mjs`. Inline scripts are kept out of `index.html` so
  the CSP does not need `'unsafe-inline'` for scripts.
- **Rate limits:** `AUTH_RATE_LIMITER` and `EVENTS_RATE_LIMITER` in
  `wrangler.jsonc` are Workers Rate Limiting bindings (included on the Free
  plan). They run per Cloudflare location before D1 access.
