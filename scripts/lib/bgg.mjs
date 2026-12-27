// Shared helpers for talking to BoardGameGeek and normalizing its XML.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export const FEED_URL = "https://t.me/s/bggtop100";

export function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  pound: "£",
  euro: "€",
  yen: "¥",
  cent: "¢",
  copy: "©",
  reg: "®",
  trade: "™",
  hellip: "…",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  bull: "•",
  middot: "·",
  deg: "°",
  plusmn: "±",
  times: "×",
  divide: "÷",
  frac12: "½",
  frac14: "¼",
  frac34: "¾",
  dagger: "†",
  Dagger: "‡",
  para: "¶",
  sect: "§",
  szlig: "ß",
  agrave: "à",
  aacute: "á",
  acirc: "â",
  atilde: "ã",
  auml: "ä",
  aring: "å",
  aelig: "æ",
  ccedil: "ç",
  egrave: "è",
  eacute: "é",
  ecirc: "ê",
  euml: "ë",
  igrave: "ì",
  iacute: "í",
  icirc: "î",
  iuml: "ï",
  ntilde: "ñ",
  ograve: "ò",
  oacute: "ó",
  ocirc: "ô",
  otilde: "õ",
  ouml: "ö",
  oslash: "ø",
  ugrave: "ù",
  uacute: "ú",
  ucirc: "û",
  uuml: "ü",
  yacute: "ý",
  yuml: "ÿ",
  Agrave: "À",
  Aacute: "Á",
  Acirc: "Â",
  Atilde: "Ã",
  Auml: "Ä",
  Aring: "Å",
  AElig: "Æ",
  Ccedil: "Ç",
  Egrave: "È",
  Eacute: "É",
  Ecirc: "Ê",
  Euml: "Ë",
  Igrave: "Ì",
  Iacute: "Í",
  Icirc: "Î",
  Iuml: "Ï",
  Ntilde: "Ñ",
  Ograve: "Ò",
  Oacute: "Ó",
  Ocirc: "Ô",
  Otilde: "Õ",
  Ouml: "Ö",
  Oslash: "Ø",
  Ugrave: "Ù",
  Uacute: "Ú",
  Ucirc: "Û",
  Uuml: "Ü",
  Yacute: "Ý",
};

export function decodeEntities(value) {
  let text = String(value);
  for (let pass = 0; pass < 3; pass++) {
    const next = text
      .replace(/&#x([0-9a-f]+);/gi, (_, code) =>
        String.fromCodePoint(parseInt(code, 16))
      )
      .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
      .replace(/&([a-zA-Z][a-zA-Z0-9]+);/g, (match, name) =>
        Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, name)
          ? NAMED_ENTITIES[name]
          : match
      );
    if (next === text) break;
    text = next;
  }
  return text;
}

export function stripHtml(value) {
  return decodeEntities(
    String(value)
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function normalize(value) {
  return String(value)
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export async function loadToken(root) {
  if (process.env.BGG_TOKEN) return process.env.BGG_TOKEN.trim();

  try {
    const env = await readFile(resolve(root, ".env"), "utf8");
    const match = env.match(/^\s*BGG_TOKEN\s*=\s*"?([^"\n]+)"?\s*$/m);
    if (match) return match[1].trim();
  } catch {
    // .env is optional when the variable is already exported.
  }

  throw new Error("Missing BGG_TOKEN (set it in the environment or in .env)");
}

export async function fetchText(url, token, userAgent = "boardle/1.0") {
  for (let attempt = 1; attempt <= 5; attempt++) {
    const response = await fetch(url, {
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        "User-Agent": userAgent,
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

// --- BGG Top 100 feed -------------------------------------------------------

export async function latestTop100() {
  const html = await fetchText(FEED_URL, null, "boardle-top100-fetch/1.0");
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

    if (entries.length >= 100) latest = entries.slice(0, 100);
  }

  if (!latest) {
    throw new Error("Could not find a complete Top 100 post in the feed");
  }

  return latest;
}

// --- Resolve names to BGG ids ----------------------------------------------

export function parseSearch(xml) {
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

export async function searchId(name, year, token) {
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

function linkValues(body, type) {
  const values = [];
  for (const match of body.matchAll(/<link\b([^>]*)\/?>/g)) {
    const attrs = match[1];
    if (!attrs.includes(`type="${type}"`)) continue;
    const value = attrs.match(/\bvalue="([^"]*)"/);
    if (value) values.push(decodeEntities(value[1]));
  }
  return values;
}

export function parseThingItems(xml) {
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

    const name = body.match(
      /<name\b[^>]*type="primary"[^>]*value="([^"]*)"/
    )?.[1];
    const image =
      body.match(/<image>([\s\S]*?)<\/image>/)?.[1] ??
      body.match(/<thumbnail>([\s\S]*?)<\/thumbnail>/)?.[1];
    const thumbnail = body.match(/<thumbnail>([\s\S]*?)<\/thumbnail>/)?.[1];
    const description = body.match(/<description>([\s\S]*?)<\/description>/)?.[1];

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
      thumbnail: decodeEntities(thumbnail ?? ""),
      description: stripHtml(description ?? ""),
      designers: linkValues(body, "boardgamedesigner"),
      categories: linkValues(body, "boardgamecategory"),
      families: linkValues(body, "boardgamefamily"),
      mechanics: linkValues(body, "boardgamemechanic"),
      weight: value("averageweight") ?? "",
      rating: value("average") ?? "",
      rank,
    });
  }

  return games;
}

export async function fetchThings(
  ids,
  token,
  { batchSize = 20, delayMs = 1200 } = {}
) {
  const games = [];

  for (let i = 0; i < ids.length; i += batchSize) {
    const batch = ids.slice(i, i + batchSize);
    const url = `https://boardgamegeek.com/xmlapi2/thing?id=${batch.join(
      ","
    )}&stats=1`;
    games.push(...parseThingItems(await fetchText(url, token)));
    if (i + batchSize < ids.length) await sleep(delayMs);
  }

  return games;
}
