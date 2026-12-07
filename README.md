# Boardly

Boardgame wordle using the Top 100 from BGG

Play it [here](https://public-cool-wind-6543.fly.dev/)

### Game modes

- **Daily** (default) — the same game for everyone, chosen deterministically
  from the current date in Brasília time (BRT). Progress is saved locally and a
  new puzzle appears at midnight BRT.
- **Free play** — a random game; use “New game” to start another.

### How the daily game is chosen

The daily puzzle is deterministic and needs no server: it is derived from the
current date in Brasília time (BRT), so every player sees the same game.

1. Format the current BRT date as `YYYY-MM-DD` (for example `2026-12-07`).
2. Hash the string `boardly:YYYY-MM-DD` with the 32-bit FNV-1a hash.
3. Take that hash modulo the number of games in `bgs.cljs` and use the result as
   the index into the game list.

The core of it is:

```clojure
(defn daily-game-for [date]
  (nth bgs (mod (date-hash (str "boardly:" date)) (count bgs))))
```

`date-hash` is FNV-1a, and `brt-date` formats today's date in the
`America/Sao_Paulo` time zone. The date is checked once a minute and whenever the
tab regains focus, so the next puzzle appears at midnight BRT. Daily progress is
saved in `localStorage` under `boardly-daily` and keyed by date.

Because the index depends on the current contents and order of `bgs.cljs`,
regenerating the game data can change which game a given date selects.

### Development mode
```
npm install
npx shadow-cljs watch app
```
start a ClojureScript REPL
```
npx shadow-cljs browser-repl
```
### Building for production

```
npx shadow-cljs release app
```

### Refreshing the game data

`src/boardly/bgs.cljs` and `src/boardly/mechanics.cljs` are generated from the
BoardGameGeek XML API. Create a BGG application token, add it to the gitignored
`.env` file as `BGG_TOKEN=...`, then run:

```
node scripts/fetch-top100.mjs
```

This reads the weekly public BGG Top 100 feed (BGG's ranking page is protected
by Cloudflare), resolves each game against the BGG XML API, and rewrites both
data files with BGG's current ranks, details, and mechanics. To refresh
mechanics only (for the current games):

```
node scripts/fetch-mechanics.mjs
```

Never commit the token.

### Guess distribution analysis

`scripts/analyze-guess-distribution.mjs` models the information the app actually
shows and writes:

- `analysis/guess-distribution.json` — machine-readable results
- `analysis/guess-distribution.md` — human-readable comparison
- `analysis/guess-distribution.csv` — spreadsheet-friendly summary

```
node scripts/analyze-guess-distribution.mjs
```

It compares three strategies:

- **Current game** — the dropdown shows only name and year. The first guess is
  random, then each guess is random among unguessed games whose year is still
  possible after the exact / later / earlier feedback.
- **BGG rank order (rank visible)** — a hypothetical where the player can see
  every rank and binary-searches the hidden game's rank.
- **Pure random** — five random guesses with no feedback.

### Feedback analysis

`scripts/analyze-info-sets.mjs` compares how different feedback attributes
change the distribution. It simulates the same random-consistent player with
year, rank, player count, play time, and mechanics available in different
combinations and writes:

- `analysis/info-sets.json` — machine-readable results
- `analysis/info-sets.md` — cumulative and per-guess comparisons

```
node scripts/analyze-info-sets.mjs
```

The key result is that mechanics feedback is by far the strongest signal,
followed by player count, play time, and rank. Year alone reaches 20% cumulative
success only on the fifth guess; year plus mechanics reaches it on the second.
