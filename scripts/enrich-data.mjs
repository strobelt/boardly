#!/usr/bin/env node
// Refresh rich metadata (description, designers, categories, families,
// curated themes, thumbnail, mechanics, weight, rating) for the games already
// in public/data/games.edn.
//
// Usage:
//   node scripts/enrich-data.mjs

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchThings, loadToken } from "./lib/bgg.mjs";
import { mergeGameData, readGames, writeGames } from "./lib/data.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function main() {
  const token = await loadToken(root);
  const games = await readGames(root);
  console.log(`Fetching metadata for ${games.length} games...`);

  const fetched = await fetchThings(
    games.map((game) => game.id),
    token
  );
  const merged = mergeGameData(games, fetched);
  const path = await writeGames(root, merged);

  console.log(`Wrote ${merged.length} enriched games to ${path}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
