// Deterministic daily-puzzle helpers shared by the build scripts and tests.
export function dateHash(value) {
  let hash = 2166136261 | 0;
  for (let i = 0; i < value.length; i++) {
    hash = Math.imul(hash ^ value.charCodeAt(i), 16777619) | 0;
  }
  return hash;
}

export function positiveMod(value, divisor) {
  return ((value % divisor) + divisor) % divisor;
}

export function brtDate(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function addDays(dateString, days) {
  const date = new Date(`${dateString}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function dailyGameId(games, date) {
  if (!games.length) return null;
  return games[positiveMod(dateHash(`boardly:${date}`), games.length)].id;
}

export function buildDailySchedule(
  games,
  existing = {},
  { start, end, today = brtDate() } = {}
) {
  if (!games.length) return {};

  const byId = new Map(games.map((game) => [game.id, game]));
  const active = games.filter((game) => !game.archived);
  const pool = active.length ? active : games;
  const first = start ?? addDays(today, -365);
  const last = end ?? addDays(today, 730);
  const schedule = {};

  for (let date = first; date <= last; date = addDays(date, 1)) {
    if (existing[date] && byId.has(existing[date])) {
      schedule[date] = existing[date];
    } else {
      schedule[date] = dailyGameId(pool, date);
    }
  }

  return schedule;
}
