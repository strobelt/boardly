#!/usr/bin/env node
// Fetch the latest BoardGameGeek Top 100 and regenerate the game dataset.
//
// BGG's /browse/boardgame page is protected by Cloudflare, so this script reads
// the weekly public "BGG Top 100" Telegram feed (t.me/s/bggtop100), then resolves
// every game against the BGG XML API using an application token. All ranks,
// details and mechanics written to disk come from BGG itself.
//
// The token is read from the BGG_TOKEN environment variable or the gitignored
// .env file:
//   BGG_TOKEN=your-token
//
// Usage:
//   node scripts/fetch-top100.mjs

import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bgsPath = resolve(root, "src/boardly/bgs.cljs");
const mechanicsPath = resolve(root, "src/boardly/mechanics.cljs");
const envPath = resolve(root, ".env");

const TOP_N = 100;
const SEARCH_DELAY_MS = 900;
const THING_BATCH_SIZE = 20;
const THING_DELAY_MS = 1200;
const FEED_URL = "https://t.me/s/bggtop100";

function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

function decodeEntities(value) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) =>
      String.fromCodePoint(parseInt(code, 16))
    )
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

async function loadToken() {
  if (process.env.BGG_TOKEN) return process.env.BGG_TOKEN.trim();

  try {
    const env = await readFile(envPath, "utf8");
    const match = env.match(/^\s*BGG_TOKEN\s*=\s*"?([^"\n]+)"?\s*$/m);
    if (match) return match[1].trim();
  } catch {
    // .env is optional when the variable is already exported.
  }

  throw new Error("Missing BGG_TOKEN (set it in the environment or in .env)");
}

async function fetchText(url, token) {
  for (let attempt = 1; attempt <= 5; attempt++) {
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        "User-Agent": "boardly-top100-fetch/1.0",
      },
    });

    if (response.ok) return response.text();

    if (response.status === 429 || response.status >= 500) {
      const retryAfter = Number(response.headers.get("retry-after"));
      const wait = Number.isFinite(retryAfter)
        ? retryAfter * 1000
        : attempt * 3000;
      console.warn(`  HTTP ${response.status}, retrying in ${wait}ms`);
      await sleep(wait);
      continue;
    }

    throw new Error(`HTTP ${response.status} for ${url}`);
  }

  throw new Error(`Giving up on ${url}`);
}

function normalize(value) {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// --- BGG Top 100 feed -------------------------------------------------------

async function latestTop100() {
  const html = await fetchText(FEED_URL);
  const blocks = [...html.matchAll(
    /<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/g
  )].map((match) => match[1]);

  let latest = null;
  for (const block of blocks) {
    const text = decodeEntities(
      block.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")
    );
    const entries = [];
    for (const line of text.split("\n")) {
      const match = line.match(/^\s*(\d{1,3})\.\s+(.+?)\s+\((\d{4})\)/);
      if (match) {
        entries.push({
          rank: Number(match[1]),
          name: match[2].trim(),
          year: match[3],
        });
      }
    }

    if (entries.length >= TOP_N) latest = entries.slice(0, TOP_N);
  }

  if (!latest) {
    throw new Error("Could not find a complete Top 100 post in the feed");
  }

  return latest;
}

// --- Resolve names to BGG ids ----------------------------------------------

async function existingIds() {
  const source = await readFile(bgsPath, "utf8");
  const byName = new Map();

  for (const match of source.matchAll(/\{([^{}]*)\}/g)) {
    const body = match[1];
    const name = body.match(/:name\s+"((?:[^"\\]|\\.)*)"/);
    const id = body.match(/:id\s+"(\d+)"/);
    if (name && id) {
      byName.set(normalize(name[1].replace(/\\"/g, '"')), id[1]);
    }
  }

  return byName;
}

function parseSearch(xml) {
  const candidates = [];
  for (const match of xml.matchAll(
    /<item\b[^>]*\bid="(\d+)"[^>]*>([\s\S]*?)<\/item>/g
  )) {
    const body = match[2];
    const name = body.match(/<name\b[^>]*type="primary"[^>]*value="([^"]*)"/);
    const year = body.match(/<yearpublished\b[^>]*value="(\d+)"/);
    candidates.push({
      id: match[1],
      name: name ? decodeEntities(name[1]) : "",
      year: year ? year[1] : null,
    });
  }
  return candidates;
}

async function searchId(name, year, token) {
  const url =
    "https://boardgamegeek.com/xmlapi2/search?type=boardgame&query=" +
    encodeURIComponent(name);
  const candidates = parseSearch(await fetchText(url, token));
  const wanted = normalize(name);

  const exact = candidates.filter((c) => normalize(c.name) === wanted);
  const exactYear = exact.find((c) => c.year === year);
  if (exactYear) return exactYear.id;
  if (exact.length) return exact[0].id;

  const yearMatch = candidates.find((c) => c.year === year);
  if (yearMatch) return yearMatch.id;

  return candidates[0]?.id ?? null;
}

// --- BGG thing details ------------------------------------------------------

function parseThings(xml) {
  const games = [];

  for (const match of xml.matchAll(
    /<item\b[^>]*\bid="(\d+)"[^>]*>([\s\S]*?)<\/item>/g
  )) {
    const id = match[1];
    const body = match[2];
    const value = (tag) =>
      body.match(new RegExp(`<${tag}\\b[^>]*value="([^"]*)"`))?.[1];

    let rank = null;
    for (const rankMatch of body.matchAll(/<rank\b([^>]*)\/?>/g)) {
      const attrs = rankMatch[1];
      if (/name="boardgame"/.test(attrs) && /type="subtype"/.test(attrs)) {
        const rankValue = attrs.match(/value="(\d+)"/);
        if (rankValue) {
          rank = rankValue[1];
          break;
        }
      }
    }

    const mechanics = [];
    for (const linkMatch of body.matchAll(/<link\b([^>]*)\/?>/g)) {
      const attrs = linkMatch[1];
      if (!/type="boardgamemechanic"/.test(attrs)) continue;
      const mechanic = attrs.match(/value="([^"]*)"/);
      if (mechanic) mechanics.push(decodeEntities(mechanic[1]));
    }

    const name = body.match(
      /<name\b[^>]*type="primary"[^>]*value="([^"]*)"/
    )?.[1];
    const image =
      body.match(/<image>([\s\S]*?)<\/image>/)?.[1] ??
      body.match(/<thumbnail>([\s\S]*?)<\/thumbnail>/)?.[1];

    games.push({
      id,
      name: decodeEntities(name ?? ""),
      yearpublished: value("yearpublished") ?? "",
      minplayers: value("minplayers") ?? "",
      maxplayers: value("maxplayers") ?? "",
      playingtime: value("playingtime") ?? "",
      minplaytime: value("minplaytime") ?? "",
      maxplaytime: value("maxplaytime") ?? "",
      age: value("minage") ?? "",
      image: decodeEntities(image ?? ""),
      rank,
      mechanics,
    });
  }

  return games;
}

async function fetchThings(ids, token) {
  const games = [];

  for (let i = 0; i < ids.length; i += THING_BATCH_SIZE) {
    const batch = ids.slice(i, i + THING_BATCH_SIZE);
    const url = `https://boardgamegeek.com/xmlapi2/thing?id=${batch.join(
      ","
    )}&stats=1`;
    games.push(...parseThings(await fetchText(url, token)));
    if (i + THING_BATCH_SIZE < ids.length) await sleep(THING_DELAY_MS);
  }

  return games;
}

// --- Output -----------------------------------------------------------------

function ednString(value) {
  return `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function renderBgs(games) {
  const entries = games.map((game) =>
    [
      `{:maxplayers ${ednString(game.maxplayers)},`,
      `  :age ${ednString(game.age)},`,
      `  :name ${ednString(game.name)},`,
      `  :maxplaytime ${ednString(game.maxplaytime)},`,
      `  :rank ${ednString(game.rank)},`,
      `  :minplayers ${ednString(game.minplayers)},`,
      `  :playingtime ${ednString(game.playingtime)},`,
      `  :id ${ednString(game.id)},`,
      `  :yearpublished ${ednString(game.yearpublished)},`,
      `  :image ${ednString(game.image)},`,
      `  :minplaytime ${ednString(game.minplaytime)}}`,
    ].join("\n ")
  );

  return [
    "(ns boardly.bgs)",
    ";; Generated by scripts/fetch-top100.mjs from the BoardGameGeek XML API.",
    "(def bgs",
    `  [${entries.join("\n ")}])`,
    "",
  ].join("\n");
}

function renderMechanics(games) {
  const entries = games.map((game) => {
    const values = game.mechanics.map(ednString).join(" ");
    return ` ${ednString(game.id)} [${values}]`;
  });

  return [
    "(ns boardly.mechanics)",
    "",
    ";; Generated by scripts/fetch-top100.mjs from the BoardGameGeek XML API.",
    ";; Maps BGG game id -> vector of mechanic names.",
    "(def mechanics",
    `{${entries.join("\n")}})`,
    "",
  ].join("\n");
}

// --- Main -------------------------------------------------------------------

async function main() {
  const token = await loadToken();

  console.log("Fetching latest BGG Top 100 feed...");
  const top = await latestTop100();
  console.log(`Found ${top.length} ranked games (latest weekly post).`);

  const known = await existingIds();
  const ids = [];

  for (let i = 0; i < top.length; i++) {
    const entry = top[i];
    const knownId = known.get(normalize(entry.name));
    let id = knownId;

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
  const games = (await fetchThings(uniqueIds, token))
    .filter((game) => game.rank)
    .sort((a, b) => Number(a.rank) - Number(b.rank))
    .slice(0, TOP_N);

  if (games.length < TOP_N) {
    console.warn(
      `Warning: only ${games.length} ranked games were resolved (expected ${TOP_N}).`
    );
  }

  await writeFile(bgsPath, renderBgs(games));
  await writeFile(mechanicsPath, renderMechanics(games));

  console.log(`Wrote ${games.length} games to ${bgsPath}`);
  console.log(`Wrote mechanics to ${mechanicsPath}`);
  console.log(`Top 3: ${games.slice(0, 3).map((g) => g.name).join(", ")}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
