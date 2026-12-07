#!/usr/bin/env node
// Analyze Boardly guess distributions under the information the app actually
// exposes.
//
// Current game (name/year only):
//   - The dropdown shows only each game's name and year.
//   - The first guess is uniformly random.
//   - After a guess the player learns whether the target's year is exact,
//     later, or earlier. They then guess uniformly at random among unguessed
//     games whose year is still possible.
//   - Other feedback (rank, players, playtime, mechanics) is ignored because
//     the player cannot see those attributes for unguessed games.
//
// BGG rank-order comparison (rank visible):
//   - The player can see every game's BGG rank and binary-searches the target
//     rank with at most five guesses.
//
// A pure random baseline is also reported for context.
//
// Usage:
//   node scripts/analyze-guess-distribution.mjs

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bgsPath = resolve(root, "src/boardly/bgs.cljs");
const outDir = resolve(root, "analysis");
const outJson = resolve(outDir, "guess-distribution.json");
const outMarkdown = resolve(outDir, "guess-distribution.md");
const outCsv = resolve(outDir, "guess-distribution.csv");

const MAX_GUESSES = 5;
const TRIALS = 5_000_000;
const SEED = 0x5eed1234;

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
  const source = await readFile(bgsPath, "utf8");
  const games = [];

  for (const match of source.matchAll(/\{:maxplayers[\s\S]*?\}/g)) {
    const block = match[0];
    games.push({
      id: field(block, "id"),
      name: field(block, "name"),
      rank: Number(field(block, "rank")),
      year: Number(field(block, "yearpublished")),
    });
  }

  if (games.length !== 100) {
    throw new Error(`Expected 100 games in ${bgsPath}, found ${games.length}`);
  }

  games.sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < games.length; i++) {
    if (games[i].rank !== i + 1) {
      throw new Error(
        `Expected ranks 1..100, found rank ${games[i].rank} at position ${i}`
      );
    }
  }

  return games;
}

// Small deterministic PRNG so the simulation is reproducible.
function mulberry32(seed) {
  return function random() {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function buildYearIndex(games) {
  const years = [...new Set(games.map((game) => game.year))].sort(
    (a, b) => a - b
  );
  const yearIndex = new Map(years.map((year, index) => [year, index]));
  const byYear = years.map(() => []);

  games.forEach((game, index) => {
    byYear[yearIndex.get(game.year)].push(index);
  });

  return { years, yearIndex, byYear };
}

function simulateYearFiltered(games, trials) {
  const { years, yearIndex, byYear } = buildYearIndex(games);
  const allMask = (1n << BigInt(games.length)) - 1n;
  const initialYearCounts = byYear.map((indices) => indices.length);
  const random = mulberry32(SEED);
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, fail: 0 };

  for (let trial = 0; trial < trials; trial++) {
    const target = Math.floor(random() * games.length);
    const targetYear = games[target].year;

    let unguessed = allMask;
    const unguessedCounts = initialYearCounts.slice();
    let lowYear = -Infinity;
    let highYear = Infinity;
    let solved = false;

    for (let guessNumber = 1; guessNumber <= MAX_GUESSES; guessNumber++) {
      let guess;

      if (guessNumber === 1) {
        // The first guess is uniformly random over all games.
        guess = Math.floor(random() * games.length);
      } else {
        // Pick uniformly at random among unguessed games whose year is still
        // consistent with the feedback.
        let total = 0;
        for (let yearPosition = 0; yearPosition < years.length; yearPosition++) {
          const year = years[yearPosition];
          if (year >= lowYear && year <= highYear) {
            total += unguessedCounts[yearPosition];
          }
        }
        if (total <= 0) break;

        let draw = Math.floor(random() * total);
        let chosenYearPosition = -1;
        for (
          let yearPosition = 0;
          yearPosition < years.length;
          yearPosition++
        ) {
          const year = years[yearPosition];
          if (year < lowYear || year > highYear) continue;
          if (draw < unguessedCounts[yearPosition]) {
            chosenYearPosition = yearPosition;
            break;
          }
          draw -= unguessedCounts[yearPosition];
        }
        if (chosenYearPosition < 0) break;

        const candidates = byYear[chosenYearPosition].filter(
          (index) => unguessed & (1n << BigInt(index))
        );
        guess = candidates[Math.floor(random() * candidates.length)];
      }

      if (guess === target) {
        counts[guessNumber]++;
        solved = true;
        break;
      }

      unguessed &= ~(1n << BigInt(guess));
      const guessedYear = games[guess].year;
      unguessedCounts[yearIndex.get(guessedYear)]--;

      if (guessedYear === targetYear) {
        // Exact year match: the player now knows the target's year.
        lowYear = targetYear;
        highYear = targetYear;
      } else if (guessedYear < targetYear) {
        // Feedback says the target's year is later.
        lowYear = Math.max(lowYear, guessedYear + 1);
      } else {
        // Feedback says the target's year is earlier.
        highYear = Math.min(highYear, guessedYear - 1);
      }
    }

    if (!solved) counts.fail++;
  }

  return counts;
}

function rankBinarySearchResults(games) {
  const ranks = games.map((game) => game.rank).sort((a, b) => a - b);
  const lowestRank = ranks[0];
  const highestRank = ranks[ranks.length - 1];

  return ranks.map((targetRank) => {
    let low = lowestRank;
    let high = highestRank;
    let guesses = 0;

    while (guesses < MAX_GUESSES) {
      const middle = Math.floor((low + high) / 2);
      guesses++;

      if (middle === targetRank) {
        return { targetRank, guesses, solved: true };
      }

      if (targetRank < middle) {
        high = middle - 1;
      } else {
        low = middle + 1;
      }

      if (low > high) break;
    }

    return { targetRank, guesses: Infinity, solved: false };
  });
}

function summarizeCounts(counts, total) {
  const percentages = {};
  for (const key of [1, 2, 3, 4, 5, "fail"]) {
    percentages[key] = Number(((counts[key] / total) * 100).toFixed(2));
  }

  const solved = counts[1] + counts[2] + counts[3] + counts[4] + counts[5];
  const totalGuesses =
    counts[1] * 1 +
    counts[2] * 2 +
    counts[3] * 3 +
    counts[4] * 4 +
    counts[5] * 5;

  return {
    counts,
    percentages,
    successRate: Number(((solved / total) * 100).toFixed(2)),
    failureRate: percentages.fail,
    expectedGuessesWhenSolved:
      solved === 0 ? null : Number((totalGuesses / solved).toFixed(3)),
  };
}

function summarizeRankBinarySearch(results) {
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, fail: 0 };
  for (const result of results) {
    if (result.solved && result.guesses <= MAX_GUESSES) {
      counts[result.guesses]++;
    } else {
      counts.fail++;
    }
  }
  return summarizeCounts(counts, results.length);
}

function renderMarkdown(report) {
  const lines = [];
  lines.push("# Boardly guess distribution");
  lines.push("");
  lines.push(
    `Generated ${report.generatedAt} from ${report.gameCount} games.`
  );
  lines.push("");
  lines.push(
    "The current game only exposes each game's **name and year** in the dropdown. The first guess is random, and later guesses are random among unguessed games whose year is still consistent with the feedback (exact / later / earlier)."
  );
  lines.push("");
  lines.push(
    `The current-game percentages come from ${report.trials.toLocaleString("en-US")} simulated games. The BGG rank comparison is calculated exactly: the player can see ranks and binary-searches the target rank with at most five guesses.`
  );
  lines.push("");
  lines.push("## Distribution");
  lines.push("");
  lines.push(
    "| Strategy | 1 guess | 2 guesses | 3 guesses | 4 guesses | 5 guesses | Not solved |"
  );
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const key of ["yearFilteredRandom", "rankBinarySearch", "randomBaseline"]) {
    const summary = report.strategies[key];
    lines.push(
      `| ${report.strategyLabels[key]} | ${summary.percentages[1]}% | ${summary.percentages[2]}% | ${summary.percentages[3]}% | ${summary.percentages[4]}% | ${summary.percentages[5]}% | ${summary.percentages.fail}% |`
    );
  }
  lines.push("");
  lines.push("Percentages are rounded and may not sum to exactly 100%.");
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  for (const key of ["yearFilteredRandom", "rankBinarySearch", "randomBaseline"]) {
    const summary = report.strategies[key];
    lines.push(
      `- **${report.strategyLabels[key]}**: ${summary.successRate}% solved within 5 guesses; average ${summary.expectedGuessesWhenSolved ?? "n/a"} guesses when solved.`
    );
  }
  lines.push("");
  lines.push("## What this means");
  lines.push("");
  lines.push(
    "- **Current game:** the dropdown only shows name and year, so the year comparison is the only feedback that can narrow the options. With random guessing inside the discovered year range, the player solves the game about one third of the time."
  );
  lines.push(
    "- **BGG rank order:** this hypothetical assumes the player knows every BGG rank (ranks are not in the dropdown) and uses rank feedback to binary-search. It covers at most 31 of the 100 ranks within five guesses."
  );
  lines.push(
    "- **Pure random:** without year filtering or rank access, five guesses only cover 5% of the games."
  );
  lines.push("");
  lines.push("## Notes");
  lines.push("");
  lines.push(
    "- A game is counted as *not solved* when it is still not identified after five guesses."
  );
  lines.push(
    "- The current-game simulation never guesses the same game twice and uses exact year matches to lock onto the target's year."
  );
  lines.push(
    "- The rank comparison uses rank feedback only; it does not use year, players, playtime, or mechanics."
  );
  lines.push("");
  lines.push("## Files");
  lines.push("");
  lines.push(
    "Machine-readable results are in `analysis/guess-distribution.json` and `analysis/guess-distribution.csv`."
  );
  lines.push("");
  return lines.join("\n");
}

function renderCsv(report) {
  const lines = ["strategy,1_guess,2_guesses,3_guesses,4_guesses,5_guesses,not_solved"];
  for (const key of ["yearFilteredRandom", "rankBinarySearch", "randomBaseline"]) {
    const summary = report.strategies[key];
    lines.push(
      [
        `"${report.strategyLabels[key]}"`,
        summary.percentages[1],
        summary.percentages[2],
        summary.percentages[3],
        summary.percentages[4],
        summary.percentages[5],
        summary.percentages.fail,
      ].join(",")
    );
  }
  return lines.join("\n");
}

async function main() {
  console.log("Loading games...");
  const games = await loadGames();
  console.log(`Loaded ${games.length} games.`);

  console.log(
    `Simulating current game (${TRIALS.toLocaleString("en-US")} trials, seed ${SEED})...`
  );
  const yearFilteredCounts = simulateYearFiltered(games, TRIALS);
  const yearFilteredRandom = summarizeCounts(yearFilteredCounts, TRIALS);

  console.log("Calculating BGG rank binary search...");
  const rankBinarySearch = summarizeRankBinarySearch(
    rankBinarySearchResults(games)
  );

  // Pure random guessing without replacement: each of the five guess slots is
  // equally likely to contain the target.
  const randomBaseline = summarizeCounts(
    { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, fail: 95 },
    100
  );

  const report = {
    generatedAt: new Date().toISOString(),
    gameCount: games.length,
    maxGuesses: MAX_GUESSES,
    trials: TRIALS,
    seed: SEED,
    models: {
      yearFilteredRandom:
        "Random first guess; subsequent guesses are uniform over unguessed games whose year is still possible after exact/later/earlier feedback.",
      rankBinarySearch:
        "Player sees all BGG ranks and binary-searches the target rank; rank feedback only.",
      randomBaseline:
        "Uniform random guesses without replacement, ignoring all feedback.",
    },
    strategyLabels: {
      yearFilteredRandom: "Current game (name/year only)",
      rankBinarySearch: "BGG rank order (rank visible)",
      randomBaseline: "Pure random (no feedback)",
    },
    strategies: {
      yearFilteredRandom,
      rankBinarySearch,
      randomBaseline,
    },
  };

  await mkdir(outDir, { recursive: true });
  await writeFile(outJson, `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(outMarkdown, `${renderMarkdown(report)}\n`);
  await writeFile(outCsv, `${renderCsv(report)}\n`);

  console.log("");
  console.log(`Wrote ${outJson}`);
  console.log(`Wrote ${outMarkdown}`);
  console.log(`Wrote ${outCsv}`);
  console.log("");
  console.log("Guess distribution:");
  for (const key of ["yearFilteredRandom", "rankBinarySearch", "randomBaseline"]) {
    const summary = report.strategies[key];
    console.log(
      `  ${report.strategyLabels[key]}: 1=${summary.percentages[1]}% 2=${summary.percentages[2]}% 3=${summary.percentages[3]}% 4=${summary.percentages[4]}% 5=${summary.percentages[5]}% fail=${summary.percentages.fail}%`
    );
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
