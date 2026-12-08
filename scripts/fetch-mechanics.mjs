#!/usr/bin/env node
// Refresh only the mechanics for every game in public/data/games.edn.
//
// Usage:
//   node scripts/fetch-mechanics.mjs

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchThings, loadToken } from "./lib/bgg.mjs";
import { readGames, writeGames } from "./lib/data.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function main() {
  const token = await loadToken(root);
  const games = await readGames(root);
  console.log(`Fetching mechanics for ${games.length} games...`);

  const fetched = await fetchThings(
    games.map((game) => game.id),
    token
  );
  const mechanicsById = new Map(
    fetched.map((game) => [game.id, game.mechanics])
  );

  const missing = games.filter((game) => !mechanicsById.has(game.id));
  if (missing.length) {
    console.warn(
      `Warning: no mechanics returned for ${missing.length} game(s): ${missing
        .map((game) => game.id)
        .join(", ")}`
    );
  }

  const updated = games.map((game) => {
    const mechanics = mechanicsById.get(game.id);
    return mechanics ? { ...game, mechanics } : game;
  });

  const path = await writeGames(root, updated);
  console.log(`Wrote mechanics to ${path}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
