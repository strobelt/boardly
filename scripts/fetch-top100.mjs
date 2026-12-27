#!/usr/bin/env node
// Fetch the latest BoardGameGeek Top 100 and regenerate public/data/games.edn.
//
// BGG's /browse/boardgame page is protected by Cloudflare, so this script reads
// the weekly public "BGG Top 100" Telegram feed (t.me/s/bggtop100), then
// resolves every game against the BGG XML API using an application token. All
// ranks, details, families, curated themes and mechanics written to disk come
// from BGG itself.
//
// The token is read from the BGG_TOKEN environment variable or the gitignored
// .env file:
//   BGG_TOKEN=your-token
//
// Usage:
//   node scripts/fetch-top100.mjs

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  fetchThings,
  latestTop100,
  loadToken,
  normalize,
  searchId,
  sleep,
} from "./lib/bgg.mjs";
import { buildDailySchedule, brtDate } from "./lib/daily.mjs";
import {
  readDaily,
  readGames,
  writeDaily,
  writeGames,
} from "./lib/data.mjs";
import { withCuratedThemes } from "./lib/themes.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TOP_N = 100;
const SEARCH_DELAY_MS = 900;

function mergeFetched(existing, fetched) {
  const byId = new Map(existing.map((game) => [game.id, game]));
  return fetched.map((game) => {
    const merged = { ...(byId.get(game.id) ?? {}), id: game.id };
    for (const [key, value] of Object.entries(game)) {
      if (Array.isArray(value)) {
        if (value.length) merged[key] = value;
      } else if (value !== "" && value !== null && value !== undefined) {
        merged[key] = value;
      }
    }
    delete merged.archived;
    return merged;
  });
}

async function existingGames() {
  try {
    return await readGames(root);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function main() {
  const token = await loadToken(root);

  console.log("Fetching latest BGG Top 100 feed...");
  const top = await latestTop100();
  console.log(`Found ${top.length} ranked games (latest weekly post).`);

  const known = await existingGames();
  const knownIds = new Map(known.map((game) => [normalize(game.name), game.id]));
  const ids = [];

  for (let i = 0; i < top.length; i++) {
    const entry = top[i];
    let id = knownIds.get(normalize(entry.name));

    if (!id) {
      process.stdout.write(
        `  resolving ${i + 1}/${top.length}: ${entry.name}\n`
      );
      id = await searchId(entry.name, entry.year, token);
      await sleep(SEARCH_DELAY_MS);
    }

    if (!id) {
      console.warn(`  ! no BGG match for "${entry.name}" (${entry.year})`);
      continue;
    }

    ids.push(id);
  }

  const uniqueIds = [...new Set(ids)];
  console.log(`Fetching details for ${uniqueIds.length} games...`);
  const fetched = (await fetchThings(uniqueIds, token))
    .filter((game) => game.rank)
    .sort((a, b) => Number(a.rank) - Number(b.rank))
    .slice(0, TOP_N);

  if (fetched.length < TOP_N) {
    console.warn(
      `Warning: only ${fetched.length} ranked games were resolved (expected ${TOP_N}).`
    );
  }

  const games = mergeFetched(known, fetched);
  const existingSchedule = await readDaily(root);

  // Keep games that are still referenced by today's or a future daily date.
  // Otherwise the stable schedule would point at a game that is no longer in
  // the current Top 100 and the puzzle would become unplayable. Past dates are
  // no longer shown, so they do not need archived games.
  const today = brtDate();
  const currentIds = new Set(games.map((game) => game.id));
  const scheduledIds = new Set(
    Object.entries(existingSchedule)
      .filter(([date]) => date >= today)
      .map(([, id]) => id)
  );
  const archived = known
    .filter((game) => scheduledIds.has(game.id) && !currentIds.has(game.id))
    .map((game) => ({ ...game, archived: true }));

  const allGames = withCuratedThemes([...games, ...archived]);
  const gamesFile = await writeGames(root, allGames);

  const schedule = buildDailySchedule(allGames, existingSchedule);
  const dailyFile = await writeDaily(root, schedule);

  console.log(`Wrote ${allGames.length} games to ${gamesFile}`);
  if (archived.length) {
    console.log(`Kept ${archived.length} archived game(s) for existing puzzles.`);
  }
  console.log(`Wrote ${Object.keys(schedule).length} daily puzzles to ${dailyFile}`);
  console.log(`Top 3: ${games.slice(0, 3).map((game) => game.name).join(", ")}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
