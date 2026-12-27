#!/usr/bin/env node
// Refresh BGG families and curated themes for every game in
// public/data/games.edn.
//
// Usage:
//   node scripts/fetch-families.mjs

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchThings, loadToken } from "./lib/bgg.mjs";
import { readGames, writeGames } from "./lib/data.mjs";
import { withCuratedThemes } from "./lib/themes.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function main() {
  const token = await loadToken(root);
  const games = await readGames(root);
  console.log(`Fetching families for ${games.length} games...`);

  const fetched = await fetchThings(
    games.map((game) => game.id),
    token
  );
  const familiesById = new Map(
    fetched.map((game) => [game.id, game.families])
  );

  const missing = games.filter((game) => !familiesById.has(game.id));
  if (missing.length) {
    console.warn(
      `Warning: no families returned for ${missing.length} game(s): ${missing
        .map((game) => game.id)
        .join(", ")}`
    );
  }

  const updated = withCuratedThemes(
    games.map((game) => {
      const families = familiesById.get(game.id);
      return families ? { ...game, families } : game;
    })
  );

  const path = await writeGames(root, updated);
  console.log(`Wrote families and curated themes to ${path}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
