// Curated BGG family enrichment for theme feedback.
//
// BGG categories are a good base, but some games only have one (for example
// Obsession: "Post-Napoleonic"). BGG families add useful thematic facets such
// as "Country: England" or "Theme: Food / Cooking". Only prefixes that describe
// a theme, setting, place, or subject are allowed; production, digital, player
// count, series, and mechanic families are intentionally ignored.
//
// A family is normally only added when it appears on at least two games in the
// catalog. That keeps one-off labels from cluttering cards and means added
// families can actually show up as shared themes during play. Games with only
// one BGG category also get their remaining curated family facets, so sparse
// games like Obsession still get a fuller theme description.

import { normalize } from "./bgg.mjs";

export const CURATED_FAMILY_PREFIXES = new Set([
  "Theme",
  "History",
  "Country",
  "Space",
  "Occupation",
  "Animals",
  "Creatures",
]);

export const MIN_FAMILY_OVERLAP = 2;
export const SPARSE_CATEGORY_THRESHOLD = 1;

const FAMILY_PATTERN = /^([^:]+):\s*(.+)$/;

export function curatedFamilyLabel(family) {
  const match = String(family ?? "").trim().match(FAMILY_PATTERN);
  if (!match) return null;
  const prefix = match[1].trim();
  if (!CURATED_FAMILY_PREFIXES.has(prefix)) return null;
  return match[2].trim().replace(/\s+/g, " ");
}

function familyCounts(games) {
  const counts = new Map();
  for (const game of games) {
    const seen = new Set();
    for (const family of game.families ?? []) {
      const label = curatedFamilyLabel(family);
      if (!label) continue;
      const key = normalize(label);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

export function withCuratedThemes(games) {
  const counts = familyCounts(games);
  const shared = new Set(
    [...counts]
      .filter(([, count]) => count >= MIN_FAMILY_OVERLAP)
      .map(([key]) => key)
  );

  return games.map((game) => {
    const sparse = (game.categories ?? []).length <= SPARSE_CATEGORY_THRESHOLD;
    const themes = [];
    const seen = new Set();
    const add = (value) => {
      const label = String(value ?? "").trim().replace(/\s+/g, " ");
      const key = normalize(label);
      if (!key || seen.has(key)) return;
      seen.add(key);
      themes.push(label);
    };

    for (const category of game.categories ?? []) add(category);
    for (const family of game.families ?? []) {
      const label = curatedFamilyLabel(family);
      if (!label) continue;
      if (!sparse && !shared.has(normalize(label))) continue;
      add(label);
    }

    return { ...game, themes };
  });
}
