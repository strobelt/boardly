#!/usr/bin/env node
// Validate the generated EDN data before a build or deploy.
//
// Usage:
//   node scripts/validate-data.mjs

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { brtDate } from "./lib/daily.mjs";
import { readDaily, readGames } from "./lib/data.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REQUIRED = [
  "id",
  "name",
  "rank",
  "yearpublished",
  "minplayers",
  "maxplayers",
  "playingtime",
  "image",
  "thumbnail",
];

function fail(message) {
  throw new Error(message);
}

async function main() {
  const games = await readGames(root);
  const schedule = await readDaily(root);

  if (games.length < 100) {
    fail(`Expected at least 100 games, found ${games.length}`);
  }

  const active = games.filter((game) => !game.archived);
  if (active.length !== 100) {
    fail(`Expected 100 current games, found ${active.length}`);
  }

  const ids = new Set();
  for (const game of games) {
    for (const field of REQUIRED) {
      if (!game[field]) fail(`Game ${game.id ?? "?"} is missing ${field}`);
    }
    if (ids.has(game.id)) fail(`Duplicate game id ${game.id}`);
    ids.add(game.id);
    if (!Array.isArray(game.mechanics)) {
      fail(`Game ${game.id} has no mechanics array`);
    }
  }

  const ranks = active.map((game) => Number(game.rank)).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) {
    if (ranks[i] !== i + 1) {
      fail(`Expected ranks 1..100, found ${ranks[i]} at position ${i}`);
    }
  }

  const today = brtDate();
  if (!schedule[today]) {
    fail(`Daily schedule has no entry for today (${today})`);
  }

  const dates = Object.keys(schedule).sort();
  if (!dates.length) fail("Daily schedule is empty");

  for (const [date, id] of Object.entries(schedule)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      fail(`Invalid schedule date ${date}`);
    }
    if (!ids.has(id)) {
      fail(`Schedule for ${date} points to unknown game ${id}`);
    }
  }

  const archivedCount = games.length - active.length;
  console.log(
    `Validated ${active.length} current games` +
      (archivedCount ? ` (+${archivedCount} archived)` : "") +
      ` and ${dates.length} daily puzzles ` +
      `(${dates[0]} to ${dates[dates.length - 1]}).`
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
