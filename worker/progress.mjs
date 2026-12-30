// Cross-browser daily progress and preference sync.

import { parsePreferences, getSessionUser } from "./auth.mjs";
import { isObject, json, originAllowed, readJsonBody } from "./http.mjs";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const GAME_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
const INVALID = Symbol("invalid");

const brtDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function todayBrtDate(nowMs = Date.now()) {
  const parts = brtDateFormatter.formatToParts(new Date(nowMs));
  const value = (type) =>
    parts.find((part) => part.type === type)?.value || "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

export function isValidDate(value) {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

function readTimestamp(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 40) {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function previousDate(date) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function parseJson(raw, fallback) {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function rowToApi(row) {
  if (!row) return null;
  const guesses = parseJson(row.guesses, []);
  const hint = parseJson(row.hint, null);
  return {
    puzzle_date: row.puzzle_date,
    game_id: row.game_id,
    guesses: Array.isArray(guesses) ? guesses : [],
    state: row.state || null,
    hint: isObject(hint) ? hint : null,
    gave_up: Boolean(row.gave_up),
    updated_at: row.updated_at,
  };
}

function readDailyPayload(raw) {
  if (!isObject(raw)) return INVALID;
  if (!isValidDate(raw.date)) return INVALID;
  if (typeof raw.game_id !== "string" || !GAME_ID_RE.test(raw.game_id)) {
    return INVALID;
  }
  if (!Array.isArray(raw.guesses) || raw.guesses.length > 5) return INVALID;
  const guesses = [];
  for (const guess of raw.guesses) {
    if (typeof guess !== "string" || !GAME_ID_RE.test(guess)) return INVALID;
    guesses.push(guess);
  }
  let state = raw.state == null ? null : raw.state;
  if (state !== null && state !== "won" && state !== "lost") return INVALID;
  let hint = null;
  if (raw.hint != null) {
    if (!isObject(raw.hint)) return INVALID;
    const text = raw.hint.text;
    const label = raw.hint.label == null ? null : raw.hint.label;
    const key = raw.hint.key == null ? null : raw.hint.key;
    if (typeof text !== "string" || text.length > 400) return INVALID;
    if (label !== null && (typeof label !== "string" || label.length > 60)) {
      return INVALID;
    }
    if (key !== null && (typeof key !== "string" || key.length > 40)) {
      return INVALID;
    }
    hint = { key, label, text };
  }
  const gaveUp = raw.gave_up == null ? false : raw.gave_up;
  if (typeof gaveUp !== "boolean") return INVALID;
  const updatedAt = raw.updated_at == null ? null : readTimestamp(raw.updated_at);
  if (raw.updated_at != null && !updatedAt) return INVALID;
  return {
    puzzle_date: raw.date,
    game_id: raw.game_id,
    guesses,
    state,
    hint,
    gave_up: gaveUp,
    updated_at: updatedAt,
  };
}

function completed(row) {
  return row.state === "won" || row.state === "lost";
}

// Canonical merge for a single puzzle date. Completed beats in-progress, a win
// beats a loss, fewer guesses wins, and the same date is never double-counted.
export function mergeDaily(existing, incoming) {
  if (!existing) return incoming;
  if (!incoming) return existing;

  const existingDone = completed(existing);
  const incomingDone = completed(incoming);
  if (existingDone && !incomingDone) return existing;
  if (!existingDone && incomingDone) return incoming;

  if (existingDone && incomingDone) {
    const existingWin = existing.state === "won";
    const incomingWin = incoming.state === "won";
    if (existingWin && !incomingWin) return existing;
    if (!existingWin && incomingWin) return incoming;
    if (existingWin && incomingWin) {
      return incoming.guesses.length < existing.guesses.length
        ? incoming
        : existing;
    }
    return existing;
  }

  // Both in progress: keep the more advanced state deterministically.
  if (incoming.guesses.length !== existing.guesses.length) {
    return incoming.guesses.length > existing.guesses.length
      ? incoming
      : existing;
  }
  const existingHint = Boolean(existing.hint);
  const incomingHint = Boolean(incoming.hint);
  if (incomingHint !== existingHint) return incomingHint ? incoming : existing;
  return incoming.updated_at > existing.updated_at ? incoming : existing;
}

export async function computeStats(db, userId) {
  const result = await db
    .prepare(
      `SELECT puzzle_date, guesses, state
         FROM daily_progress
        WHERE user_id = ? AND state IS NOT NULL
        ORDER BY puzzle_date ASC`
    )
    .bind(userId)
    .all();
  const rows = (result && result.results) || [];

  let played = 0;
  let wins = 0;
  let streak = 0;
  let maxStreak = 0;
  const distribution = [0, 0, 0, 0, 0];
  let lastDate = null;
  let lastWonDate = null;

  for (const row of rows) {
    const guesses = parseJson(row.guesses, []);
    const guessCount = Array.isArray(guesses) ? guesses.length : 0;
    const won = row.state === "won";
    played += 1;
    if (won) {
      wins += 1;
      if (guessCount >= 1 && guessCount <= 5) {
        distribution[guessCount - 1] += 1;
      }
      streak = lastWonDate === previousDate(row.puzzle_date) ? streak + 1 : 1;
      maxStreak = Math.max(maxStreak, streak);
      lastWonDate = row.puzzle_date;
    } else {
      streak = 0;
    }
    lastDate = row.puzzle_date;
  }

  return {
    played,
    wins,
    streak,
    max_streak: maxStreak,
    distribution,
    last_date: lastDate,
    last_won_date: lastWonDate,
  };
}

async function readRow(db, userId, date) {
  const row = await db
    .prepare("SELECT * FROM daily_progress WHERE user_id = ? AND puzzle_date = ?")
    .bind(userId, date)
    .first();
  return rowToApi(row);
}

async function writeRow(db, userId, row) {
  await db
    .prepare(
      `INSERT INTO daily_progress
         (user_id, puzzle_date, game_id, guesses, state, hint, gave_up, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, puzzle_date) DO UPDATE SET
         game_id = excluded.game_id,
         guesses = excluded.guesses,
         state = excluded.state,
         hint = excluded.hint,
         gave_up = excluded.gave_up,
         updated_at = excluded.updated_at`
    )
    .bind(
      userId,
      row.puzzle_date,
      row.game_id,
      JSON.stringify(row.guesses),
      row.state,
      row.hint == null ? null : JSON.stringify(row.hint),
      row.gave_up ? 1 : 0,
      row.updated_at
    )
    .run();
}

function readPreferencesPayload(raw) {
  if (!isObject(raw)) return INVALID;
  const out = {};
  if (raw.theme != null) {
    if (!["light", "dark", "system"].includes(raw.theme)) return INVALID;
    out.theme = raw.theme;
  }
  if (raw.mode != null) {
    if (!["daily", "free"].includes(raw.mode)) return INVALID;
    out.mode = raw.mode;
  }
  return out;
}

async function handleGet(request, env, url, user, db) {
  const requested = url.searchParams.get("date");
  let date = todayBrtDate();
  if (requested != null) {
    if (!isValidDate(requested)) {
      return json({ error: "Invalid date." }, 400);
    }
    date = requested;
  }
  const [daily, stats] = await Promise.all([
    readRow(db, user.id, date),
    computeStats(db, user.id),
  ]);
  return json({
    daily,
    stats,
    preferences: parsePreferences(user.preferences),
    preferences_updated_at: user.preferences_updated_at || null,
  });
}

async function handlePut(request, env, url, user, db, nowMs) {
  const parsed = await readJsonBody(request, 64 * 1024);
  if (parsed.response) return parsed.response;
  const payload = parsed.payload;
  const nowIso = new Date(nowMs).toISOString();

  let incomingDaily = null;
  if (payload.daily != null) {
    incomingDaily = readDailyPayload(payload.daily);
    if (incomingDaily === INVALID) {
      return json({ error: "Invalid daily progress.", code: "invalid_daily" }, 400);
    }
    if (!incomingDaily.updated_at) incomingDaily.updated_at = nowIso;
  }

  let incomingPrefs = null;
  let incomingPrefsAt = null;
  if (payload.preferences != null) {
    incomingPrefs = readPreferencesPayload(payload.preferences);
    if (incomingPrefs === INVALID) {
      return json(
        { error: "Invalid preferences.", code: "invalid_preferences" },
        400
      );
    }
    if (payload.preferences_updated_at != null) {
      incomingPrefsAt = readTimestamp(payload.preferences_updated_at);
      if (!incomingPrefsAt) {
        return json(
          { error: "Invalid preferences timestamp.", code: "invalid_preferences" },
          400
        );
      }
    } else {
      incomingPrefsAt = nowIso;
    }
  }

  if (!incomingDaily && !incomingPrefs) {
    return json({ error: "Nothing to sync.", code: "empty_sync" }, 400);
  }

  let canonicalDaily = null;
  if (incomingDaily) {
    const existing = await readRow(db, user.id, incomingDaily.puzzle_date);
    const merged = mergeDaily(existing, incomingDaily);
    await writeRow(db, user.id, merged);
    canonicalDaily = merged;
  }

  let preferences = parsePreferences(user.preferences);
  let preferencesUpdatedAt = user.preferences_updated_at || null;
  if (incomingPrefs && incomingPrefsAt) {
    if (
      !preferencesUpdatedAt ||
      incomingPrefsAt > preferencesUpdatedAt
    ) {
      preferences = incomingPrefs;
      preferencesUpdatedAt = incomingPrefsAt;
      await db
        .prepare(
          `UPDATE users
              SET preferences = ?, preferences_updated_at = ?, updated_at = ?
            WHERE id = ?`
        )
        .bind(
          JSON.stringify(preferences),
          preferencesUpdatedAt,
          nowIso,
          user.id
        )
        .run();
    }
  }

  if (!canonicalDaily) {
    const requested = url.searchParams.get("date");
    const date = requested != null && isValidDate(requested)
      ? requested
      : todayBrtDate(nowMs);
    canonicalDaily = await readRow(db, user.id, date);
  }
  const stats = await computeStats(db, user.id);

  return json({
    daily: canonicalDaily,
    stats,
    preferences,
    preferences_updated_at: preferencesUpdatedAt,
  });
}

export async function handleProgressRequest(request, env, url) {
  if (url.pathname !== "/api/progress") {
    return json({ error: "Not found." }, 404);
  }
  if (!originAllowed(request, url)) {
    return json({ error: "Forbidden." }, 403);
  }
  if (request.method !== "GET" && request.method !== "PUT") {
    return json({ error: "Method not allowed." }, 405, {
      Allow: "GET, PUT",
    });
  }
  const db = env && env.ANALYTICS_DB;
  if (!db) return json({ error: "Sync is unavailable right now." }, 503);

  const nowMs = Date.now();
  try {
    const user = await getSessionUser(request, env, nowMs);
    if (!user) return json({ error: "Not signed in." }, 401);
    if (request.method === "GET") {
      return await handleGet(request, env, url, user, db);
    }
    return await handlePut(request, env, url, user, db, nowMs);
  } catch (error) {
    console.error(
      "progress_request_failed",
      error && error.message ? error.message : String(error)
    );
    return json(
      { error: "Could not sync progress. Please try again.", code: "server_error" },
      500
    );
  }
}

export default {
  handleProgressRequest,
};
