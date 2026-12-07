#!/usr/bin/env node
// Compare how different pieces of feedback improve the Boardly guess
// distribution.
//
// The model is the same as `analyze-guess-distribution.mjs`: the player picks
// the first game uniformly at random, then picks uniformly at random among the
// unguessed games that are still consistent with every piece of feedback they
// can see.
//
// For each information set we report:
//   * the distribution over 1..5 guesses and failure
//   * the first guess at which cumulative success reaches 20%
//   * the chance that the fifth guess is correct given the game is still open
//
// The rank-only comparison is also calculated optimally (binary search), since
// that is how a rank-aware player would actually use rank feedback.
//
// Usage:
//   node scripts/analyze-info-sets.mjs

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bgsPath = resolve(root, "src/boardly/bgs.cljs");
const mechanicsPath = resolve(root, "src/boardly/mechanics.cljs");
const outDir = resolve(root, "analysis");
const outJson = resolve(outDir, "info-sets.json");
const outMarkdown = resolve(outDir, "info-sets.md");

const MAX_GUESSES = 5;
const TRIALS = 500_000;
const SEED = 0x1f0f1e5;

function unescapeString(value) {
  return value.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
}

function field(block, name) {
  const match = block.match(
    new RegExp(`:${name} "((?:[^"\\\\]|\\\\.)*)"`)
  );
  return match ? unescapeString(match[1]) : null;
}

async function loadGames() {
  const [bgsSource, mechanicsSource] = await Promise.all([
    readFile(bgsPath, "utf8"),
    readFile(mechanicsPath, "utf8"),
  ]);

  const games = [];
  for (const match of bgsSource.matchAll(/\{:maxplayers[\s\S]*?\}/g)) {
    const block = match[0];
    games.push({
      id: field(block, "id"),
      name: field(block, "name"),
      rank: Number(field(block, "rank")),
      minplayers: Number(field(block, "minplayers")),
      maxplayers: Number(field(block, "maxplayers")),
      playingtime: Number(field(block, "playingtime")),
      year: Number(field(block, "yearpublished")),
    });
  }

  const mechanics = new Map();
  for (const match of mechanicsSource.matchAll(/ "(\d+)" \[([^\]]*)\]/g)) {
    const names = [...match[2].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(
      (entry) => unescapeString(entry[1])
    );
    mechanics.set(match[1], names);
  }

  if (games.length !== 100) {
    throw new Error(`Expected 100 games in ${bgsPath}, found ${games.length}`);
  }
  if (mechanics.size !== 100) {
    throw new Error(
      `Expected mechanics for 100 games, found ${mechanics.size}`
    );
  }

  games.sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < games.length; i++) {
    if (games[i].rank !== i + 1) {
      throw new Error(
        `Expected ranks 1..100, found rank ${games[i].rank} at position ${i}`
      );
    }
  }

  const mechanicNames = new Set();
  for (const names of mechanics.values()) {
    for (const name of names) mechanicNames.add(name);
  }
  const mechanicIndex = new Map(
    [...mechanicNames].sort().map((name, index) => [name, index])
  );

  for (const game of games) {
    let mask = 0n;
    for (const name of mechanics.get(game.id) ?? []) {
      mask |= 1n << BigInt(mechanicIndex.get(name));
    }
    game.mechanicMask = mask;
  }

  return games;
}

function mulberry32(seed) {
  return function random() {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function relation(attr, guess, target) {
  if (attr === "rank") {
    // The app shows the rank arrow inverted relative to the other attributes.
    return Math.sign(guess.rank - target.rank);
  }
  return Math.sign(target[attr] - guess[attr]);
}

function buildSignatureIds(games, attrs, includeMechanics) {
  const count = games.length;
  const signatures = Array.from({ length: count }, () =>
    new Int32Array(count)
  );

  for (let guessIndex = 0; guessIndex < count; guessIndex++) {
    const guess = games[guessIndex];
    const keyToId = new Map();
    let nextId = 0;

    for (let targetIndex = 0; targetIndex < count; targetIndex++) {
      const target = games[targetIndex];
      let key = "";
      for (const attr of attrs) {
        key += `${relation(attr, guess, target)},`;
      }
      if (includeMechanics) {
        key += (guess.mechanicMask & target.mechanicMask).toString(16);
      }

      let id = keyToId.get(key);
      if (id === undefined) {
        id = nextId++;
        keyToId.set(key, id);
      }
      signatures[guessIndex][targetIndex] = id;
    }
  }

  return signatures;
}

function simulate(games, signatures, trials, seed) {
  const random = mulberry32(seed);
  const all = games.map((_, index) => index);
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, fail: 0 };

  for (let trial = 0; trial < trials; trial++) {
    const target = Math.floor(random() * games.length);
    let candidates = all;
    let solved = false;

    for (let guessNumber = 1; guessNumber <= MAX_GUESSES; guessNumber++) {
      const guess =
        candidates[Math.floor(random() * candidates.length)];

      if (guess === target) {
        counts[guessNumber]++;
        solved = true;
        break;
      }

      const observed = signatures[guess][target];
      const next = [];
      for (const candidate of candidates) {
        if (
          candidate !== guess &&
          signatures[guess][candidate] === observed
        ) {
          next.push(candidate);
        }
      }
      candidates = next;

      if (candidates.length === 0) break;
    }

    if (!solved) counts.fail++;
  }

  return counts;
}

function rankBinarySearchCounts(games) {
  const ranks = games.map((game) => game.rank).sort((a, b) => a - b);
  const lowest = ranks[0];
  const highest = ranks[ranks.length - 1];
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, fail: 0 };

  for (const targetRank of ranks) {
    let low = lowest;
    let high = highest;
    let solved = false;

    for (let guessNumber = 1; guessNumber <= MAX_GUESSES; guessNumber++) {
      const middle = Math.floor((low + high) / 2);

      if (middle === targetRank) {
        counts[guessNumber]++;
        solved = true;
        break;
      }

      if (targetRank < middle) {
        high = middle - 1;
      } else {
        low = middle + 1;
      }

      if (low > high) break;
    }

    if (!solved) counts.fail++;
  }

  return counts;
}

function summarize(counts, total) {
  const cumulative = {};
  let running = 0;
  for (const key of [1, 2, 3, 4, 5]) {
    running += counts[key];
    cumulative[key] = Number(((running / total) * 100).toFixed(2));
  }

  const percentages = {};
  for (const key of [1, 2, 3, 4, 5, "fail"]) {
    percentages[key] = Number(((counts[key] / total) * 100).toFixed(2));
  }

  const conditional = {};
  let remaining = total;
  for (const key of [1, 2, 3, 4, 5]) {
    conditional[key] = Number(((counts[key] / remaining) * 100).toFixed(2));
    remaining -= counts[key];
  }

  let reachesTwentyAt = null;
  for (const key of [1, 2, 3, 4, 5]) {
    if (cumulative[key] >= 20) {
      reachesTwentyAt = key;
      break;
    }
  }

  const maxConditional = Math.max(...Object.values(conditional));

  return {
    counts,
    percentages,
    cumulative,
    conditional,
    reachesTwentyAt,
    fifthGuessChance: conditional[5],
    maxConditional,
    successRate: cumulative[5],
    failureRate: percentages.fail,
  };
}

const INFO_SETS = [
  { key: "year", label: "Year only (current game)", attrs: ["year"] },
  { key: "rank", label: "Rank only", attrs: ["rank"] },
  {
    key: "players",
    label: "Players only",
    attrs: ["minplayers", "maxplayers"],
  },
  { key: "playtime", label: "Play time only", attrs: ["playingtime"] },
  { key: "mechanics", label: "Mechanics only", attrs: [], mechanics: true },
  {
    key: "year+rank",
    label: "Year + rank",
    attrs: ["year", "rank"],
  },
  {
    key: "year+players",
    label: "Year + players",
    attrs: ["year", "minplayers", "maxplayers"],
  },
  {
    key: "year+playtime",
    label: "Year + play time",
    attrs: ["year", "playingtime"],
  },
  {
    key: "year+mechanics",
    label: "Year + mechanics",
    attrs: ["year"],
    mechanics: true,
  },
  {
    key: "year+rank+players",
    label: "Year + rank + players",
    attrs: ["year", "rank", "minplayers", "maxplayers"],
  },
  {
    key: "year+rank+playtime",
    label: "Year + rank + play time",
    attrs: ["year", "rank", "playingtime"],
  },
  {
    key: "year+rank+mechanics",
    label: "Year + rank + mechanics",
    attrs: ["year", "rank"],
    mechanics: true,
  },
  {
    key: "year+players+playtime",
    label: "Year + players + play time",
    attrs: ["year", "minplayers", "maxplayers", "playingtime"],
  },
  {
    key: "year+players+mechanics",
    label: "Year + players + mechanics",
    attrs: ["year", "minplayers", "maxplayers"],
    mechanics: true,
  },
  {
    key: "year+playtime+mechanics",
    label: "Year + play time + mechanics",
    attrs: ["year", "playingtime"],
    mechanics: true,
  },
  {
    key: "all-numeric",
    label: "All numeric (year + rank + players + play time)",
    attrs: ["year", "rank", "minplayers", "maxplayers", "playingtime"],
  },
  {
    key: "all",
    label: "All feedback (numeric + mechanics)",
    attrs: ["year", "rank", "minplayers", "maxplayers", "playingtime"],
    mechanics: true,
  },
];

function renderMarkdown(report) {
  const lines = [];
  lines.push("# What feedback would improve Boardly?");
  lines.push("");
  lines.push(
    `Generated ${report.generatedAt} from ${report.gameCount} games. Each information set is simulated with ${report.trials.toLocaleString("en-US")} random games (seed ${report.seed}).`
  );
  lines.push("");
  lines.push(
    "The player makes a uniformly random first guess, then guesses uniformly at random among unguessed games that are still consistent with all feedback in that information set. This is the same model as the main distribution analysis."
  );
  lines.push("");
  lines.push("## Cumulative success");
  lines.push("");
  lines.push(
    "| Information available | After 1 | After 2 | After 3 | After 4 | After 5 | Not solved | Reaches 20% at |"
  );
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const row of report.rows) {
    const summary = row.summary;
    lines.push(
      `| ${row.label} | ${summary.cumulative[1]}% | ${summary.cumulative[2]}% | ${summary.cumulative[3]}% | ${summary.cumulative[4]}% | ${summary.cumulative[5]}% | ${summary.failureRate}% | ${
        summary.reachesTwentyAt ?? "never"
      } |`
    );
  }
  lines.push("");
  lines.push("## Chance the fifth guess is correct");
  lines.push("");
  lines.push(
    "This is conditional on the game still being unsolved after four guesses."
  );
  lines.push("");
  lines.push(
    "| Information available | 1st guess | 2nd guess | 3rd guess | 4th guess | 5th guess | Best within 5 |"
  );
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const row of report.rows) {
    const summary = row.summary;
    lines.push(
      `| ${row.label} | ${summary.conditional[1]}% | ${summary.conditional[2]}% | ${summary.conditional[3]}% | ${summary.conditional[4]}% | ${summary.conditional[5]}% | ${summary.maxConditional}% |`
    );
  }
  lines.push("");
  lines.push("## Notes");
  lines.push("");
  lines.push(
    "- **Year only** is the current game: the dropdown shows only name and year, so the year comparison is the only feedback that can filter the options."
  );
  lines.push(
    "- **Rank only** uses random guessing among rank-consistent games, so it is a lower bound. A rank-aware player can binary-search and cover 31 of the 100 ranks in five guesses (see `guess-distribution.md`)."
  );
  lines.push(
    "- **Mechanics** feedback is the intersection of the guessed game's mechanics with the hidden game's mechanics. The player can filter to games that share exactly the matched subset of the guessed game's mechanics."
  );
  lines.push(
    "- Adding information helps because it shrinks the candidate set, not because it changes the first guess: the first guess is always random."
  );
  lines.push(
    "- The year-only row uses 500,000 trials; the main distribution analysis uses 5,000,000, so the two differ slightly."
  );
  lines.push("");
  lines.push("## Files");
  lines.push("");
  lines.push(
    "Machine-readable results are in `analysis/info-sets.json`."
  );
  lines.push("");
  return lines.join("\n");
}

async function main() {
  console.log("Loading games...");
  const games = await loadGames();
  console.log(`Loaded ${games.length} games.`);

  const rows = [];

  for (const infoSet of INFO_SETS) {
    console.log(`Simulating ${infoSet.label}...`);
    const signatures = buildSignatureIds(
      games,
      infoSet.attrs,
      Boolean(infoSet.mechanics)
    );
    const counts = simulate(games, signatures, TRIALS, SEED);
    rows.push({
      key: infoSet.key,
      label: infoSet.label,
      attrs: infoSet.attrs,
      mechanics: Boolean(infoSet.mechanics),
      summary: summarize(counts, TRIALS),
    });
  }

  console.log("Calculating rank binary search...");
  const rankCounts = rankBinarySearchCounts(games);
  rows.push({
    key: "rank-binary-search",
    label: "Rank binary search (rank visible)",
    attrs: ["rank"],
    mechanics: false,
    summary: summarize(rankCounts, games.length),
  });

  rows.push({
    key: "pure-random",
    label: "Pure random (no feedback)",
    attrs: [],
    mechanics: false,
    summary: summarize(
      { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, fail: 95 },
      games.length
    ),
  });

  const report = {
    generatedAt: new Date().toISOString(),
    gameCount: games.length,
    maxGuesses: MAX_GUESSES,
    trials: TRIALS,
    seed: SEED,
    model:
      "Uniform random first guess, then uniform random guesses among unguessed games consistent with the selected feedback.",
    rows,
  };

  await mkdir(outDir, { recursive: true });
  await writeFile(outJson, `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(outMarkdown, `${renderMarkdown(report)}\n`);

  console.log("");
  console.log(`Wrote ${outJson}`);
  console.log(`Wrote ${outMarkdown}`);
  console.log("");
  console.log("Summary:");
  for (const row of rows) {
    const s = row.summary;
    console.log(
      `  ${row.label}: 5-guess success=${s.successRate}% reaches20=${s.reachesTwentyAt ?? "never"} fifthChance=${s.fifthGuessChance}%`
    );
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
