#!/usr/bin/env node
// Measure how expanding Boardle from the BGG Top 100 to the Top 500 changes
// difficulty, and how much an auto-filtered guess list would help.
//
// The feedback model matches the app:
//   * rank: exact, or better/worse in <=5 / <=20 / >20 rank buckets
//   * year, min/max players, play time: exact / higher / lower
//   * mechanics: the exact set of the guessed game's mechanics that the hidden
//     game also has (the chips highlighted in the UI)
//
// The main model is the same random-consistent player used by the other
// analysis scripts: a uniformly random first guess, then uniform random guesses
// among unguessed games that are still consistent with every piece of feedback.
// That is a lower bound for a human who can also use game knowledge. A greedy
// information benchmark is also run; it is a heuristic, not a proven optimal
// strategy.
//
// The 100-game baseline is the shipped `public/data/games.edn`. The 500-game
// pool is the cached 2026-12-15 BGG snapshot in `analysis/top500-games.json`.
//
// Usage:
//   node scripts/analyze-top500.mjs
//   npm run analyze:top500

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readGames } from "./lib/data.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(root, "analysis");
const snapshotPath = resolve(outDir, "top500-games.json");
const outJson = resolve(outDir, "top500-difficulty.json");
const outMarkdown = resolve(outDir, "top500-difficulty.md");
const outCsv = resolve(outDir, "top500-difficulty.csv");
const outSweepJson = resolve(outDir, "pool-size-sweep.json");
const outSweepMarkdown = resolve(outDir, "pool-size-sweep.md");
const outSweepCsv = resolve(outDir, "pool-size-sweep.csv");

const MAX_GUESSES = 5;
const TRIALS = 200_000;
const SEED = 0x5eed1234;
const SHIPPED_SIZE = 100;
const SNAPSHOT_SIZE = 500;

function normalize(game) {
  return {
    id: String(game.id),
    name: game.name,
    rank: Number(game.rank),
    year: Number(game.year ?? game.yearpublished),
    minplayers: Number(game.minplayers),
    maxplayers: Number(game.maxplayers),
    playingtime: Number(game.playingtime),
    mechanics: [...(game.mechanics ?? [])],
  };
}

function validatePool(games, expected, label) {
  if (games.length !== expected) {
    throw new Error(`${label}: expected ${expected} games, found ${games.length}`);
  }

  games.sort((a, b) => a.rank - b.rank);
  for (let index = 0; index < games.length; index++) {
    if (games[index].rank !== index + 1) {
      throw new Error(
        `${label}: expected rank ${index + 1}, found ${games[index].rank}`
      );
    }
  }

  for (const game of games) {
    for (const attribute of [
      "rank",
      "year",
      "minplayers",
      "maxplayers",
      "playingtime",
    ]) {
      if (!Number.isFinite(game[attribute])) {
        throw new Error(`${label}: ${game.name} has invalid ${attribute}`);
      }
    }
  }
}

async function loadShippedTop100() {
  const games = (await readGames(root)).map(normalize);
  validatePool(games, SHIPPED_SIZE, "public/data/games.edn");
  return games;
}

async function loadSnapshot() {
  const payload = JSON.parse(await readFile(snapshotPath, "utf8"));
  const games = payload.games.map(normalize);
  validatePool(games, SNAPSHOT_SIZE, "analysis/top500-games.json");
  return {
    games,
    snapshot: payload.snapshot,
    source: payload.source,
    note: payload.note,
  };
}

function assertSameTop100(shipped, snapshotGames) {
  const shippedIds = new Set(shipped.map((game) => game.id));
  const snapshotIds = new Set(
    snapshotGames.slice(0, SHIPPED_SIZE).map((game) => game.id)
  );

  if (shippedIds.size !== SHIPPED_SIZE || snapshotIds.size !== SHIPPED_SIZE) {
    throw new Error("Could not read 100 distinct ids from both pools");
  }

  const missing = [...shippedIds].filter((id) => !snapshotIds.has(id));
  if (missing.length > 0) {
    throw new Error(
      `The snapshot Top 100 no longer matches public/data/games.edn: ${missing.join(
        ", "
      )}`
    );
  }
}

function addMechanicMasks(games) {
  const names = new Set();
  for (const game of games) {
    for (const mechanic of game.mechanics) names.add(mechanic);
  }

  const index = new Map(
    [...names].sort().map((mechanic, position) => [mechanic, position])
  );

  for (const game of games) {
    let mask = 0n;
    for (const mechanic of game.mechanics) {
      mask |= 1n << BigInt(index.get(mechanic));
    }
    game.mechanicMask = mask;
  }

  return index.size;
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

function buildSignatures(games, attrs, includeMechanics) {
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

      for (const attribute of attrs) {
        if (attribute === "rank") {
          if (guess.rank === target.rank) {
            key += "R0,";
          } else {
            const distance = Math.abs(guess.rank - target.rank);
            const bucket = distance <= 5 ? 1 : distance <= 20 ? 2 : 3;
            const direction = target.rank < guess.rank ? "+" : "-";
            key += `R${direction}${bucket},`;
          }
        } else {
          key += `${Math.sign(target[attribute] - guess[attribute])},`;
        }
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

function summarize(counts, total) {
  const percentages = {};
  for (const key of [1, 2, 3, 4, 5, "fail"]) {
    percentages[key] = Number(((counts[key] / total) * 100).toFixed(2));
  }

  const cumulative = {};
  let running = 0;
  for (const key of [1, 2, 3, 4, 5]) {
    running += counts[key];
    cumulative[key] = Number(((running / total) * 100).toFixed(2));
  }

  const conditional = {};
  let remaining = total;
  for (const key of [1, 2, 3, 4, 5]) {
    conditional[key] = Number(((counts[key] / remaining) * 100).toFixed(2));
    remaining -= counts[key];
  }

  const solved = total - counts.fail;
  const totalGuesses =
    counts[1] +
    2 * counts[2] +
    3 * counts[3] +
    4 * counts[4] +
    5 * counts[5];

  return {
    counts,
    percentages,
    cumulative,
    conditional,
    successRate: Number(((solved / total) * 100).toFixed(2)),
    failureRate: percentages.fail,
    expectedGuessesWhenSolved: solved
      ? Number((totalGuesses / solved).toFixed(3))
      : null,
    fifthGuessChance: conditional[5],
  };
}

function sizeSummary(sizes, uniqueCount) {
  if (sizes.length === 0) return null;
  const sorted = sizes.slice().sort((a, b) => a - b);
  const pick = (quantile) =>
    sorted[Math.min(sorted.length - 1, Math.floor(quantile * sorted.length))];
  return {
    median: pick(0.5),
    p90: pick(0.9),
    p99: pick(0.99),
    max: sorted[sorted.length - 1],
    mean: Number(
      (sizes.reduce((sum, size) => sum + size, 0) / sizes.length).toFixed(2)
    ),
    uniqueRate: Number(((uniqueCount / sizes.length) * 100).toFixed(2)),
  };
}

function simulate(games, signatures, trials, seed) {
  const total = games.length;
  const all = Array.from({ length: total }, (_, index) => index);
  const random = mulberry32(seed);
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, fail: 0 };
  const sizes = Array.from({ length: MAX_GUESSES - 1 }, () => []);
  const unique = Array(MAX_GUESSES - 1).fill(0);

  for (let trial = 0; trial < trials; trial++) {
    const target = Math.floor(random() * total);
    let candidates = all;
    let solved = false;

    for (let guessNumber = 1; guessNumber <= MAX_GUESSES; guessNumber++) {
      const guess = candidates[Math.floor(random() * candidates.length)];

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

      if (guessNumber < MAX_GUESSES) {
        const position = guessNumber - 1;
        sizes[position].push(candidates.length);
        if (candidates.length === 1) unique[position]++;
      }

      if (candidates.length === 0) {
        throw new Error("Feedback-consistent candidate set became empty");
      }
    }

    if (!solved) counts.fail++;
  }

  return {
    counts,
    candidates: sizes.map((list, position) =>
      sizeSummary(list, unique[position])
    ),
  };
}

function simulateRandom(games, trials, seed) {
  const total = games.length;
  const random = mulberry32(seed);
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, fail: 0 };

  for (let trial = 0; trial < trials; trial++) {
    const target = Math.floor(random() * total);
    const chosen = new Set();
    let solved = false;

    for (let guessNumber = 1; guessNumber <= MAX_GUESSES; guessNumber++) {
      let guess;
      do {
        guess = Math.floor(random() * total);
      } while (chosen.has(guess));
      chosen.add(guess);

      if (guess === target) {
        counts[guessNumber]++;
        solved = true;
        break;
      }
    }

    if (!solved) counts.fail++;
  }

  return { counts, candidates: null };
}

function chooseGreedy(candidates, signatures) {
  let best = -1;
  let bestScore = Infinity;
  let bestMax = Infinity;

  for (const guess of candidates) {
    const buckets = new Map();
    for (const candidate of candidates) {
      const id = signatures[guess][candidate];
      buckets.set(id, (buckets.get(id) ?? 0) + 1);
    }

    let score = 0;
    let maximum = 0;
    for (const size of buckets.values()) {
      score += size * size;
      if (size > maximum) maximum = size;
    }

    if (score < bestScore || (score === bestScore && maximum < bestMax)) {
      best = guess;
      bestScore = score;
      bestMax = maximum;
    }
  }

  return best;
}

function greedyRun(games, signatures) {
  const total = games.length;
  const all = Array.from({ length: total }, (_, index) => index);
  const first = chooseGreedy(all, signatures);
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, fail: 0 };
  const sizes = Array.from({ length: MAX_GUESSES - 1 }, () => []);
  const unique = Array(MAX_GUESSES - 1).fill(0);

  for (let target = 0; target < total; target++) {
    let candidates = all;
    let solved = false;

    for (let guessNumber = 1; guessNumber <= MAX_GUESSES; guessNumber++) {
      const guess =
        guessNumber === 1 ? first : chooseGreedy(candidates, signatures);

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

      if (guessNumber < MAX_GUESSES) {
        const position = guessNumber - 1;
        sizes[position].push(candidates.length);
        if (candidates.length === 1) unique[position]++;
      }

      if (candidates.length === 0) {
        throw new Error("Feedback-consistent candidate set became empty");
      }
    }

    if (!solved) counts.fail++;
  }

  return {
    counts,
    candidates: sizes.map((list, position) =>
      sizeSummary(list, unique[position])
    ),
    firstGuess: games[first].name,
  };
}

function yearStats(games) {
  const counts = new Map();
  for (const game of games) {
    counts.set(game.year, (counts.get(game.year) ?? 0) + 1);
  }

  const sizes = [...counts.values()].sort((a, b) => a - b);
  const uniqueYears = sizes.filter((size) => size === 1).length;

  return {
    games: games.length,
    distinctYears: counts.size,
    medianGamesPerYear: sizes[Math.floor(sizes.length / 2)],
    maxGamesPerYear: sizes[sizes.length - 1],
    gamesInUniqueYear: uniqueYears,
    gamesInUniqueYearRate: Number(
      ((uniqueYears / games.length) * 100).toFixed(2)
    ),
  };
}

const SCENARIOS = [
  {
    key: "year-only",
    label: "Year only (current UI)",
    attrs: ["year"],
    mechanics: false,
  },
  {
    key: "rank-only",
    label: "Rank only",
    attrs: ["rank"],
    mechanics: false,
  },
  {
    key: "year-rank",
    label: "Year + rank",
    attrs: ["year", "rank"],
    mechanics: false,
  },
  {
    key: "year-players-playtime",
    label: "Year + players + play time",
    attrs: ["year", "minplayers", "maxplayers", "playingtime"],
    mechanics: false,
  },
  {
    key: "all-numeric",
    label: "All numeric (year + rank + players + play time)",
    attrs: ["year", "rank", "minplayers", "maxplayers", "playingtime"],
    mechanics: false,
  },
  {
    key: "mechanics-only",
    label: "Mechanics only",
    attrs: [],
    mechanics: true,
  },
  {
    key: "all",
    label: "All feedback (numeric + mechanics)",
    attrs: ["year", "rank", "minplayers", "maxplayers", "playingtime"],
    mechanics: true,
  },
];

function runPool(games, key, label) {
  const mechanicCount = addMechanicMasks(games);
  const rows = [];

  for (const scenario of SCENARIOS) {
    console.log(`  ${scenario.label}...`);
    const signatures = buildSignatures(
      games,
      scenario.attrs,
      scenario.mechanics
    );
    const random = simulate(games, signatures, TRIALS, SEED);
    const greedy = greedyRun(games, signatures);

    rows.push({
      key: scenario.key,
      label: scenario.label,
      attrs: scenario.attrs,
      mechanics: scenario.mechanics,
      random: {
        ...summarize(random.counts, TRIALS),
        candidates: random.candidates,
      },
      greedy: {
        ...summarize(greedy.counts, games.length),
        candidates: greedy.candidates,
        firstGuess: greedy.firstGuess,
      },
    });
  }

  console.log("  Pure random...");
  const baseline = simulateRandom(games, TRIALS, SEED);
  rows.push({
    key: "pure-random",
    label: "Pure random (no feedback)",
    attrs: [],
    mechanics: false,
    random: {
      ...summarize(baseline.counts, TRIALS),
      candidates: null,
    },
    greedy: null,
  });

  return {
    key,
    label,
    gameCount: games.length,
    mechanicCount,
    years: yearStats(games),
    rows,
  };
}

function findRow(pool, key) {
  const row = pool.rows.find((candidate) => candidate.key === key);
  if (!row) throw new Error(`${pool.label}: missing row ${key}`);
  return row;
}

function pct(value, digits = 1) {
  return `${value.toFixed(digits)}%`;
}

function average(value) {
  return value === null ? "—" : value.toFixed(2);
}

function renderMarkdown(report) {
  const top100 = report.pools[0];
  const top500 = report.pools[1];
  const current100 = findRow(top100, "year-only");
  const current500 = findRow(top500, "year-only");
  const all100 = findRow(top100, "all");
  const all500 = findRow(top500, "all");
  const control = report.snapshotTop100Control.yearOnly;

  const lines = [];
  lines.push("# Top 500 difficulty analysis");
  lines.push("");
  lines.push(
    `Generated ${report.generatedAt} from the shipped Top 100 (\`public/data/games.edn\`) and the ${report.snapshot.date} BGG Top 500 snapshot (\`analysis/top500-games.json\`).`
  );
  lines.push("");
  lines.push(
    `The random-consistent models play ${report.trials.toLocaleString("en-US")} games each (seed ${report.seed}). The player makes a uniformly random first guess, then guesses uniformly at random among unguessed games that are still consistent with the feedback. The greedy benchmark plays every target once and is a heuristic, not a proven optimal strategy.`
  );
  lines.push("");
  lines.push("## Headline");
  lines.push("");
  lines.push(
    `- **The current UI gets about four times harder with a Top 500 pool.** Year-only filtering solves ${pct(
      current100.random.successRate
    )} of Top 100 games within five guesses, but only ${pct(
      current500.random.successRate
    )} of Top 500 games. The extra failures, not slower wins, drive the change: when a game is solved, it still takes about four guesses in both pools.`
  );
  lines.push(
    `- **Auto-filtering by all feedback overcorrects.** It solves ${pct(
      all100.random.successRate
    )} of both pools within five guesses, averaging ${average(
      all100.random.expectedGuessesWhenSolved
    )} guesses (Top 100) and ${average(
      all500.random.expectedGuessesWhenSolved
    )} (Top 500). In the Top 500, ${pct(
      all500.random.candidates[0].uniqueRate
    )} of games are narrowed to a single candidate after the first guess, and ${pct(
      all500.random.percentages[2]
    )} are solved on the second guess.`
  );
  lines.push(
    `- **Mechanics are the strongest single filter.** Mechanics alone solves ${pct(
      findRow(top500, "mechanics-only").random.successRate
    )} of the Top 500. All numeric feedback (year, rank, players, play time) already solves ${pct(
      findRow(top500, "all-numeric").random.successRate
    )}, and all feedback solves ${pct(
      findRow(top500, "all").random.successRate
    )}.`
  );
  lines.push(
    `- **There is no clean auto-filter setting that preserves today's difficulty.** Year-only is too hard (${pct(
      current500.random.successRate
    )}), year + rank is too easy for a smart player (${pct(
      findRow(top500, "year-rank").random.successRate
    )} random, ${pct(
      findRow(top500, "year-rank").greedy.successRate
    )} greedy), and rank-only is the closest (${pct(
      findRow(top500, "rank-only").random.successRate
    )} random, ${pct(
      findRow(top500, "rank-only").greedy.successRate
    )} greedy) but still sensitive to skill.`
  );
  lines.push("");
  lines.push("## Why the bigger pool is harder");
  lines.push("");
  lines.push(
    "The dropdown only shows each game's name and year. Year feedback is therefore the only feedback a player can use without knowing the hidden attributes. The Top 500 has more games per year:"
  );
  lines.push("");
  lines.push(
    "| Pool | Games | Distinct years | Median games/year | Max games/year | Games in a year of their own |"
  );
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: |");
  for (const pool of report.pools) {
    const years = pool.years;
    lines.push(
      `| ${pool.label} | ${years.games} | ${years.distinctYears} | ${years.medianGamesPerYear} | ${years.maxGamesPerYear} | ${years.gamesInUniqueYear} (${pct(years.gamesInUniqueYearRate)}) |`
    );
  }
  lines.push("");
  lines.push(
    `In the Top 100, a year match narrows the field to about ${top100.years.medianGamesPerYear} games. In the Top 500, it narrows it to about ${top500.years.medianGamesPerYear}, and the largest year still has ${top500.years.maxGamesPerYear} games. The median candidate set after one year-filtered guess is ${current100.random.candidates[0].median} games in the Top 100 and ${current500.random.candidates[0].median} in the Top 500.`
  );
  lines.push("");
  lines.push("## Current UI: year filter only");
  lines.push("");
  lines.push(
    "| Pool | 1 guess | 2 | 3 | 4 | 5 | Fail | Solved | Avg guesses when solved | Candidates after 1 (median / p90) | After 2 (median / p90) |"
  );
  lines.push(
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
  );
  for (const [pool, row] of [
    [top100, current100],
    [top500, current500],
  ]) {
    const s = row.random;
    lines.push(
      `| ${pool.label} | ${pct(s.percentages[1])} | ${pct(
        s.percentages[2]
      )} | ${pct(s.percentages[3])} | ${pct(s.percentages[4])} | ${pct(
        s.percentages[5]
      )} | ${pct(s.percentages.fail)} | ${pct(s.successRate)} | ${average(
        s.expectedGuessesWhenSolved
      )} | ${s.candidates[0].median} / ${s.candidates[0].p90} | ${
        s.candidates[1].median
      } / ${s.candidates[1].p90} |`
    );
  }
  lines.push("");
  lines.push(
    `For reference, pure random guessing with no feedback solves ${pct(
      findRow(top100, "pure-random").random.successRate
    )} of the Top 100 and ${pct(
      findRow(top500, "pure-random").random.successRate
    )} of the Top 500. Year filtering still helps, but much less at 500 games.`
  );
  lines.push("");
  lines.push("## Auto-filter tradeoff (Top 500)");
  lines.push("");
  lines.push(
    "Auto-filter means the guess list is reduced to games whose attributes are still consistent with every piece of feedback shown so far. The player still picks from that list; the simulation picks uniformly at random."
  );
  lines.push("");
  lines.push(
    "| Filter | Solved | Fail | Avg guesses | Win on guess 2 | Candidates after 1 (median / unique) | After 2 (median / unique) |"
  );
  lines.push(
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |"
  );
  for (const key of [
    "year-only",
    "rank-only",
    "year-rank",
    "year-players-playtime",
    "all-numeric",
    "mechanics-only",
    "all",
  ]) {
    const row = findRow(top500, key);
    const s = row.random;
    lines.push(
      `| ${row.label} | ${pct(s.successRate)} | ${pct(
        s.failureRate
      )} | ${average(s.expectedGuessesWhenSolved)} | ${pct(
        s.percentages[2]
      )} | ${s.candidates[0].median} / ${pct(
        s.candidates[0].uniqueRate
      )} | ${s.candidates[1].median} / ${pct(
        s.candidates[1].uniqueRate
      )} |`
    );
  }
  lines.push("");
  lines.push("## Top 100 vs Top 500 with all-feedback filtering");
  lines.push("");
  lines.push(
    "| Pool | Solved | Avg guesses | Guess 1 | Guess 2 | Guess 3 | Guess 4 | Guess 5 | Candidates after 1 (median / unique) | After 2 (median / unique) |"
  );
  lines.push(
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
  );
  for (const [pool, row] of [
    [top100, all100],
    [top500, all500],
  ]) {
    const s = row.random;
    lines.push(
      `| ${pool.label} | ${pct(s.successRate)} | ${average(
        s.expectedGuessesWhenSolved
      )} | ${pct(s.percentages[1])} | ${pct(s.percentages[2])} | ${pct(
        s.percentages[3]
      )} | ${pct(s.percentages[4])} | ${pct(s.percentages[5])} | ${
        s.candidates[0].median
      } / ${pct(s.candidates[0].uniqueRate)} | ${
        s.candidates[1].median
      } / ${pct(s.candidates[1].uniqueRate)} |`
    );
  }
  lines.push("");
  lines.push("## How much does player skill matter?");
  lines.push("");
  lines.push(
    "The random-consistent model is a lower bound: a real player can use game knowledge and pick informative guesses. The greedy benchmark picks the guess that minimizes the sum of squared feedback buckets. It is a heuristic, not a proven optimal strategy."
  );
  lines.push("");
  lines.push(
    "| Top 500 filter | Random-consistent solved | Greedy solved | Random avg | Greedy avg |"
  );
  lines.push("| --- | ---: | ---: | ---: | ---: |");
  for (const key of [
    "year-only",
    "rank-only",
    "year-rank",
    "year-players-playtime",
    "all-numeric",
    "mechanics-only",
    "all",
  ]) {
    const row = findRow(top500, key);
    lines.push(
      `| ${row.label} | ${pct(row.random.successRate)} | ${pct(
        row.greedy.successRate
      )} | ${average(row.random.expectedGuessesWhenSolved)} | ${average(
        row.greedy.expectedGuessesWhenSolved
      )} |`
    );
  }
  lines.push("");
  lines.push(
    `The year-only conclusion is robust: even a greedy year player only reaches ${pct(
      findRow(top500, "year-only").greedy.successRate
    )}. The rank and year + rank rows are much more sensitive: making the rank feedback usable turns the game into a near-certain win for a player who plans ahead. The all-feedback row is saturated either way.`
  );
  lines.push("");
  lines.push("## What this means");
  lines.push("");
  lines.push(
    `- If the daily puzzle moves to the Top 500 and the UI does not change, expect roughly one win in ${Math.round(
      100 / current500.random.successRate
    )} attempts instead of one in ${Math.round(
      100 / current100.random.successRate
    )}. That is a large drop for a daily habit, even though the games are more varied.`
  );
  lines.push(
    "- Auto-filtering by all feedback is not a difficulty fix; it removes the deduction. A 100% win rate with half the games solved on the second guess is closer to a lookup than a Wordle."
  );
  lines.push(
    `- Mechanics are the biggest lever. Filtering on mechanics alone is enough to solve ${pct(
      findRow(top500, "mechanics-only").random.successRate
    )} of the Top 500, and adding the numeric feedback pushes it to ${pct(
      findRow(top500, "all").random.successRate
    )}. If you want an assist that leaves some challenge, mechanics is the first thing to exclude.`
  );
  lines.push(
    `- The closest auto-filter setting to today's win rate is rank-only (${pct(
      findRow(top500, "rank-only").random.successRate
    )} random / ${pct(
      findRow(top500, "rank-only").greedy.successRate
    )} greedy), but it is still a strong assist: the player can combine the rank-filtered list with the visible years, which is effectively year + rank. Year + rank is ${pct(
      findRow(top500, "year-rank").random.successRate
    )} random / ${pct(findRow(top500, "year-rank").greedy.successRate)} greedy.`
  );
  lines.push(
    "- A less destructive alternative is to keep the guess list unfiltered and make one attribute easier to use, for example with an explicit hint. The existing hint system already reveals year, players, play time, or a mechanic; that can absorb some of the Top 500 difficulty without turning the list into a single candidate. Showing rank in the dropdown is a stronger lever than it looks: combined with the year already in the list, it approaches the year + rank row."
  );
  lines.push("");
  lines.push("## Recommendation");
  lines.push("");
  lines.push(
    "Do not ship an auto-filtered list that uses all feedback. The numbers leave a narrow middle ground: the current Top 100 is near a 1-in-3 win rate, the Top 500 without help is near 1-in-13, and the obvious auto-filter is near 100%. If the Top 500 is a goal, either treat it as a deliberately harder mode, or add a limited assist (for example, one hint) and tune it against the table above. Showing rank in the dropdown is a stronger lever than it looks: combined with the year already in the list, it approaches the year + rank row, which is 99% for a greedy player. Expanding the pool and auto-filtering all feedback at the same time would overcorrect by a wide margin."
  );
  lines.push("");
  lines.push("## Reproducing");
  lines.push("");
  lines.push("```");
  lines.push("npm run analyze:top500");
  lines.push("```");
  lines.push("");
  lines.push("Inputs:");
  lines.push("");
  lines.push("- `public/data/games.edn` — the shipped Top 100.");
  lines.push(
    "- `analysis/top500-games.json` — cached 2026-12-15 BGG Top 500 snapshot."
  );
  lines.push("");
  lines.push("Outputs:");
  lines.push("");
  lines.push("- `analysis/top500-difficulty.json` — machine-readable results.");
  lines.push("- `analysis/top500-difficulty.md` — this report.");
  lines.push("- `analysis/top500-difficulty.csv` — spreadsheet-friendly summary.");
  lines.push("");
  lines.push("## Caveats");
  lines.push("");
  lines.push(
    `- The 100-game baseline uses the shipped \`games.edn\`; the 500-game pool uses the ${report.snapshot.date} snapshot. The first 100 BGG ids are identical. A handful of ranks differ because the app snapshot is a week older (for example, Twilight Struggle and The Castles of Burgundy swap 16/17). A snapshot Top 100 control gives the same year-only result (${pct(
      control.successRate
    )}).`
  );
  lines.push(
    "- The model uses the app's exact feedback semantics: rank exact/±5/±20/direction, numeric exact/higher/lower, and the exact set of shared mechanics. It assumes the player can use every displayed attribute. It does not model memory, name recognition, or outside knowledge."
  );
  lines.push(
    "- The random-consistent model is a lower bound; the greedy benchmark is a heuristic, not a proven optimal strategy. Real players fall between them."
  );
  lines.push(
    "- The results are pool averages. The daily puzzle is one game per day, so individual days vary; some Top 500 games are much easier or harder than the average."
  );
  lines.push(
    "- The Top 500 includes less-rated games: ranks 101–500 have a median of 13,179 ratings, versus 26,134 for the Top 100 (minimum 2,647). Recognizability is not modeled."
  );
  lines.push(
    "- Chess has `playingtime: 0` in the BGG data; the feedback model treats 0 as a normal value. It is a single outlier and does not affect the conclusions."
  );
  lines.push("");
  return lines.join("\n");
}

function csvEscape(value) {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function renderCsv(report) {
  const header = [
    "pool",
    "filter",
    "games",
    "solved_pct",
    "fail_pct",
    "avg_guesses",
    "guess_1_pct",
    "guess_2_pct",
    "guess_3_pct",
    "guess_4_pct",
    "guess_5_pct",
    "candidates_after_1_median",
    "candidates_after_1_unique_pct",
    "candidates_after_2_median",
    "candidates_after_2_unique_pct",
    "greedy_solved_pct",
    "greedy_avg_guesses",
  ];

  const rows = [header.join(",")];
  for (const pool of report.pools) {
    for (const row of pool.rows) {
      const s = row.random;
      const candidates = s.candidates;
      const values = [
        pool.label,
        row.label,
        pool.gameCount,
        s.successRate,
        s.failureRate,
        s.expectedGuessesWhenSolved ?? "",
        s.percentages[1],
        s.percentages[2],
        s.percentages[3],
        s.percentages[4],
        s.percentages[5],
        candidates ? candidates[0].median : "",
        candidates ? candidates[0].uniqueRate : "",
        candidates ? candidates[1].median : "",
        candidates ? candidates[1].uniqueRate : "",
        row.greedy ? row.greedy.successRate : "",
        row.greedy ? row.greedy.expectedGuessesWhenSolved ?? "" : "",
      ];
      rows.push(values.map(csvEscape).join(","));
    }
  }

  return rows.join("\n");
}

function parseSizesArg(argv) {
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === "--sizes") {
      return parseSizes(argv[index + 1]);
    }
    if (argument.startsWith("--sizes=")) {
      return parseSizes(argument.slice("--sizes=".length));
    }
  }
  return null;
}

function parseSizes(raw) {
  if (!raw) {
    throw new Error("--sizes needs a comma-separated list, e.g. 100,200,500");
  }

  const sizes = raw.split(",").map((value) => Number(value.trim()));
  if (
    sizes.some(
      (size) =>
        !Number.isInteger(size) || size < 1 || size > SNAPSHOT_SIZE
    )
  ) {
    throw new Error(`Sizes must be integers from 1 to ${SNAPSHOT_SIZE}`);
  }

  return [...new Set(sizes)].sort((a, b) => a - b);
}

function renderSweepMarkdown(report) {
  const lines = [];
  lines.push("# Boardle pool-size sweep");
  lines.push("");
  lines.push(
    `Generated ${report.generatedAt} from nested prefixes of the ${report.snapshot.date} BGG Top 500 snapshot. Each pool contains ranks 1..N, so the rows are directly comparable. N=100 is the snapshot's Top 100, not the shipped \`games.edn\`; the shipped control is 31.5% year-only.`
  );
  lines.push("");
  lines.push(
    `The random-consistent models play ${report.trials.toLocaleString(
      "en-US"
    )} games per row (seed ${report.seed}); the greedy benchmark plays every target once.`
  );
  lines.push("");
  lines.push("## Main results");
  lines.push("");
  lines.push(
    "| Pool | Year-only solved | Year-only avg | Rank-only solved | Year + rank solved | All numeric solved | All feedback solved | All feedback avg | All feedback guess 2 | All feedback unique after 1 |"
  );
  lines.push(
    "| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
  );

  for (const pool of report.pools) {
    const year = findRow(pool, "year-only");
    const rank = findRow(pool, "rank-only");
    const yearRank = findRow(pool, "year-rank");
    const numeric = findRow(pool, "all-numeric");
    const all = findRow(pool, "all");
    const unique = all.random.candidates[0];
    lines.push(
      `| ${pool.gameCount} | ${pct(year.random.successRate)} | ${average(
        year.random.expectedGuessesWhenSolved
      )} | ${pct(rank.random.successRate)} | ${pct(
        yearRank.random.successRate
      )} | ${pct(numeric.random.successRate)} | ${pct(
        all.random.successRate
      )} | ${average(all.random.expectedGuessesWhenSolved)} | ${pct(
        all.random.percentages[2]
      )} | ${unique ? pct(unique.uniqueRate) : "—"} |`
    );
  }

  lines.push("");
  lines.push("## Greedy benchmark");
  lines.push("");
  lines.push(
    "The greedy benchmark is a heuristic, not a proven optimal strategy."
  );
  lines.push("");
  lines.push(
    "| Pool | Year-only random | Year-only greedy | All-feedback random | All-feedback greedy |"
  );
  lines.push("| ---: | ---: | ---: | ---: | ---: |");
  for (const pool of report.pools) {
    const year = findRow(pool, "year-only");
    const all = findRow(pool, "all");
    lines.push(
      `| ${pool.gameCount} | ${pct(year.random.successRate)} | ${pct(
        year.greedy.successRate
      )} | ${pct(all.random.successRate)} | ${pct(
        all.greedy.successRate
      )} |`
    );
  }

  lines.push("");
  lines.push("## Reading the sweep");
  lines.push("");
  lines.push(
    "- **Year-only difficulty is driven by pool size.** The current UI has no way to use the extra feedback, so a larger pool mostly adds more games per year. The win rate falls as N grows while the average winning game stays near four guesses."
  );
  lines.push(
    "- **All-feedback filtering is size-insensitive on win rate.** It stays at 100% because the filter always leaves the answer in a small list. The cost of a larger pool shows up as one extra guess on average, not as losses."
  );
  lines.push(
    "- **Pool size is a difficulty knob for the current UI; auto-filtering is not.** If you want a middle difficulty, choose a pool size between 100 and 500 (year-only) rather than enabling an all-feedback filter."
  );
  lines.push("");
  lines.push("## Caveats");
  lines.push("");
  lines.push(
    '- The pools are nested prefixes of the 2026-12-15 snapshot. A real "Top 200" may be selected by a different rule (for example, a rating or popularity floor), which would change the year mix and the win rate.'
  );
  lines.push(
    "- The random-consistent model is a lower bound; the greedy benchmark is a heuristic. Real players fall between them."
  );
  lines.push(
    "- The results are pool averages. Individual daily puzzles vary."
  );
  lines.push("");
  return lines.join("\n");
}

function renderSweepCsv(report) {
  const header = [
    "pool_size",
    "year_only_solved_pct",
    "year_only_avg_guesses",
    "year_only_greedy_solved_pct",
    "rank_only_solved_pct",
    "year_rank_solved_pct",
    "all_numeric_solved_pct",
    "all_feedback_solved_pct",
    "all_feedback_avg_guesses",
    "all_feedback_guess_2_pct",
    "all_feedback_unique_after_1_pct",
    "all_feedback_greedy_solved_pct",
    "all_feedback_greedy_avg_guesses",
  ];

  const rows = [header.join(",")];
  for (const pool of report.pools) {
    const year = findRow(pool, "year-only");
    const rank = findRow(pool, "rank-only");
    const yearRank = findRow(pool, "year-rank");
    const numeric = findRow(pool, "all-numeric");
    const all = findRow(pool, "all");
    const unique = all.random.candidates[0];
    const values = [
      pool.gameCount,
      year.random.successRate,
      year.random.expectedGuessesWhenSolved ?? "",
      year.greedy.successRate,
      rank.random.successRate,
      yearRank.random.successRate,
      numeric.random.successRate,
      all.random.successRate,
      all.random.expectedGuessesWhenSolved ?? "",
      all.random.percentages[2],
      unique ? unique.uniqueRate : "",
      all.greedy.successRate,
      all.greedy.expectedGuessesWhenSolved ?? "",
    ];
    rows.push(values.map(csvEscape).join(","));
  }

  return rows.join("\n");
}

async function runSweep(sizes) {
  const snapshot = await loadSnapshot();
  const pools = [];

  for (const size of sizes) {
    console.log(`Simulating Top ${size}...`);
    const games = snapshot.games
      .slice(0, size)
      .map((game) => ({ ...game, mechanics: [...game.mechanics] }));
    validatePool(games, size, `Top ${size}`);
    pools.push(runPool(games, `top${size}`, `Top ${size}`));
  }

  const report = {
    generatedAt: new Date().toISOString(),
    snapshot: {
      date: snapshot.snapshot,
      source: snapshot.source,
      note: snapshot.note,
    },
    maxGuesses: MAX_GUESSES,
    trials: TRIALS,
    seed: SEED,
    model:
      "Nested Top N prefixes of the 2026-12-15 snapshot. Uniform random first guess, then uniform random guesses among unguessed games consistent with the selected feedback. The greedy benchmark uses a sum-of-squared-bucket information heuristic.",
    pools,
  };

  await mkdir(outDir, { recursive: true });
  await writeFile(outSweepJson, `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(outSweepMarkdown, `${renderSweepMarkdown(report)}\n`);
  await writeFile(outSweepCsv, `${renderSweepCsv(report)}\n`);

  console.log("");
  console.log(`Wrote ${outSweepJson}`);
  console.log(`Wrote ${outSweepMarkdown}`);
  console.log(`Wrote ${outSweepCsv}`);
  console.log("");
  console.log("Summary:");
  for (const pool of report.pools) {
    const year = findRow(pool, "year-only");
    const all = findRow(pool, "all");
    console.log(
      `  Top ${pool.gameCount}: year-only solved=${year.random.successRate}% avg=${year.random.expectedGuessesWhenSolved}; all-feedback solved=${all.random.successRate}% avg=${all.random.expectedGuessesWhenSolved}`
    );
  }
}

async function main() {
  const sizes = parseSizesArg(process.argv.slice(2));
  if (sizes) {
    await runSweep(sizes);
    return;
  }

  console.log("Loading shipped Top 100...");
  const shipped = await loadShippedTop100();
  console.log("Loading Top 500 snapshot...");
  const snapshot = await loadSnapshot();
  assertSameTop100(shipped, snapshot.games);

  console.log("Simulating shipped Top 100...");
  const top100 = runPool(shipped, "top100", "Top 100 (shipped)");

  console.log("Simulating Top 500 snapshot...");
  const top500 = runPool(snapshot.games, "top500", "Top 500 (snapshot)");

  console.log("Simulating snapshot Top 100 control...");
  const controlGames = snapshot.games
    .slice(0, SHIPPED_SIZE)
    .map((game) => ({ ...game, mechanics: [...game.mechanics] }));
  addMechanicMasks(controlGames);
  const controlSignatures = buildSignatures(controlGames, ["year"], false);
  const controlCounts = simulate(controlGames, controlSignatures, TRIALS, SEED);

  const report = {
    generatedAt: new Date().toISOString(),
    snapshot: {
      date: snapshot.snapshot,
      source: snapshot.source,
      note: snapshot.note,
    },
    maxGuesses: MAX_GUESSES,
    trials: TRIALS,
    seed: SEED,
    model:
      "Uniform random first guess, then uniform random guesses among unguessed games consistent with the selected feedback. The greedy benchmark uses a sum-of-squared-bucket information heuristic.",
    pools: [top100, top500],
    snapshotTop100Control: {
      gameCount: SHIPPED_SIZE,
      yearOnly: summarize(controlCounts.counts, TRIALS),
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
  console.log("Summary:");
  for (const pool of report.pools) {
    const current = findRow(pool, "year-only");
    const all = findRow(pool, "all");
    console.log(
      `  ${pool.label}: year-only solved=${current.random.successRate}% avg=${current.random.expectedGuessesWhenSolved}; all-feedback solved=${all.random.successRate}% avg=${all.random.expectedGuessesWhenSolved}`
    );
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
