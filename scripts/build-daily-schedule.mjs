#!/usr/bin/env node
// Build/refresh public/data/daily.edn. Existing dates are preserved so a data
// refresh never changes a puzzle that has already been published.
//
// Usage:
//   node scripts/build-daily-schedule.mjs

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDailySchedule } from "./lib/daily.mjs";
import { readDaily, readGames, writeDaily } from "./lib/data.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function main() {
  const [games, existing] = await Promise.all([readGames(root), readDaily(root)]);
  const schedule = buildDailySchedule(games, existing);
  const path = await writeDaily(root, schedule);
  console.log(`Wrote ${Object.keys(schedule).length} daily puzzles to ${path}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
