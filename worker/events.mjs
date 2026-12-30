// First-party analytics ingestion endpoint.
//
// POST /api/events receives small JSON batches from the game client and writes
// them to Cloudflare D1. Telemetry is best-effort: invalid records are dropped,
// storage failures are logged, and the endpoint still reports success so the
// game client never has to retry or show an error.

import { API_SECURITY_HEADERS } from "./http.mjs";

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_BATCH_EVENTS = 50;

const MAX_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GAME_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
const TIMEZONE_RE = /^[A-Za-z0-9_+\-/]{1,64}$/;
const SOURCE_RE = /^[a-z_]{1,24}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const EVENT_TYPES = new Set([
  "session_start",
  "round_start",
  "guess_submitted",
  "round_end",
  "share_action",
]);
const MODES = new Set(["daily", "free", "archive", "challenge"]);
const OUTCOMES = new Set(["won", "lost", "gave_up"]);
const ACTIONS = new Set([
  "copy_result",
  "share_native",
  "copy_challenge",
  "open_image",
  "save_image",
]);

const INVALID = Symbol("invalid");

export const COLUMNS = [
  "event_type",
  "player_id",
  "session_id",
  "round_id",
  "occurred_at",
  "received_at",
  "tz_offset_min",
  "timezone",
  "mode",
  "puzzle_date",
  "entry_source",
  "resumed",
  "guess_number",
  "guess_game_id",
  "is_correct",
  "elapsed_ms",
  "outcome",
  "guesses",
  "hints",
  "duration_ms",
  "answer_game_id",
  "action_type",
  "success",
];

export const INSERT_SQL = `INSERT INTO events (${COLUMNS.join(", ")})
VALUES (${COLUMNS.map(() => "?").join(", ")})`;

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function emptyResponse(status, headers = {}) {
  return new Response(null, {
    status,
    headers: { ...API_SECURITY_HEADERS, ...headers },
  });
}

async function allowEventsRequest(request, env) {
  const limiter = env && env.EVENTS_RATE_LIMITER;
  const ip = request.headers.get("CF-Connecting-IP");
  if (!limiter || !ip) return true;
  try {
    const result = await limiter.limit({ key: `events:${ip}` });
    return !result || result.success !== false;
  } catch (error) {
    console.error(
      "analytics_rate_limit_failed",
      error && error.message ? error.message : String(error)
    );
    // Analytics is fail-open; D1 errors are already isolated from gameplay.
    return true;
  }
}

function readString(
  value,
  { required = false, max = 64, pattern = null } = {}
) {
  if (value == null) return required ? INVALID : null;
  if (typeof value !== "string" || value.length === 0 || value.length > max) {
    return INVALID;
  }
  if (pattern && !pattern.test(value)) return INVALID;
  return value;
}

function readInteger(value, { required = false, min = 0, max = 0 } = {}) {
  if (value == null) return required ? INVALID : null;
  if (!Number.isInteger(value) || value < min || value > max) return INVALID;
  return value;
}

function readBoolean(value, { required = false } = {}) {
  if (value == null) return required ? INVALID : null;
  if (typeof value !== "boolean") return INVALID;
  return value;
}

function readEnum(value, allowed, { required = false } = {}) {
  if (value == null) return required ? INVALID : null;
  if (typeof value !== "string" || !allowed.has(value)) return INVALID;
  return value;
}

function readTimestamp(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 40) {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function readDate(value) {
  if (value == null) return null;
  if (typeof value !== "string" || !DATE_RE.test(value)) return INVALID;
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    return INVALID;
  }
  return value;
}

export function normalizeEvent(raw, receivedAt) {
  if (!isObject(raw)) return null;

  const eventType = raw.type;
  if (typeof eventType !== "string" || !EVENT_TYPES.has(eventType)) return null;

  const playerId = readString(raw.player_id, {
    required: true,
    max: 36,
    pattern: UUID_RE,
  });
  const sessionId = readString(raw.session_id, {
    required: true,
    max: 36,
    pattern: UUID_RE,
  });
  const roundRequired = eventType !== "session_start";
  const roundId = readString(raw.round_id, {
    required: roundRequired,
    max: 36,
    pattern: UUID_RE,
  });
  const occurredAt = readTimestamp(raw.occurred_at);
  const tzOffset = readInteger(raw.tz_offset_min, { min: -840, max: 840 });
  const timezone = readString(raw.timezone, {
    max: 64,
    pattern: TIMEZONE_RE,
  });
  const mode = readEnum(raw.mode, MODES, { required: false });
  const puzzleDate = readDate(raw.puzzle_date);

  if (
    playerId === INVALID ||
    sessionId === INVALID ||
    roundId === INVALID ||
    !occurredAt ||
    tzOffset === INVALID ||
    timezone === INVALID ||
    mode === INVALID ||
    puzzleDate === INVALID
  ) {
    return null;
  }

  if (
    (eventType === "round_start" ||
      eventType === "guess_submitted" ||
      eventType === "round_end") &&
    !mode
  ) {
    return null;
  }

  const row = {
    event_type: eventType,
    player_id: playerId,
    session_id: sessionId,
    round_id: roundId,
    occurred_at: occurredAt,
    received_at: receivedAt,
    tz_offset_min: tzOffset,
    timezone,
    mode,
    puzzle_date: puzzleDate,
    entry_source: null,
    resumed: null,
    guess_number: null,
    guess_game_id: null,
    is_correct: null,
    elapsed_ms: null,
    outcome: null,
    guesses: null,
    hints: null,
    duration_ms: null,
    answer_game_id: null,
    action_type: null,
    success: null,
  };

  if (eventType === "session_start") {
    const entrySource = readString(raw.entry_source, {
      required: true,
      max: 24,
      pattern: SOURCE_RE,
    });
    if (entrySource === INVALID) return null;
    row.entry_source = entrySource;
  }

  if (eventType === "round_start") {
    const resumed = readBoolean(raw.resumed, { required: true });
    if (resumed === INVALID) return null;
    row.resumed = resumed ? 1 : 0;
  }

  if (eventType === "guess_submitted") {
    const guessNumber = readInteger(raw.guess_number, {
      required: true,
      min: 1,
      max: 5,
    });
    const guessGameId = readString(raw.guess_game_id, {
      required: true,
      max: 32,
      pattern: GAME_ID_RE,
    });
    const isCorrect = readBoolean(raw.is_correct, { required: true });
    const elapsedMs = readInteger(raw.elapsed_ms, {
      required: true,
      min: 0,
      max: MAX_DURATION_MS,
    });
    if (
      guessNumber === INVALID ||
      guessGameId === INVALID ||
      isCorrect === INVALID ||
      elapsedMs === INVALID
    ) {
      return null;
    }
    row.guess_number = guessNumber;
    row.guess_game_id = guessGameId;
    row.is_correct = isCorrect ? 1 : 0;
    row.elapsed_ms = elapsedMs;
  }

  if (eventType === "round_end") {
    const outcome = readEnum(raw.outcome, OUTCOMES, { required: true });
    const guesses = readInteger(raw.guesses, {
      required: true,
      min: 0,
      max: 5,
    });
    const hints = readInteger(raw.hints, {
      required: true,
      min: 0,
      max: 5,
    });
    const durationMs = readInteger(raw.duration_ms, {
      required: true,
      min: 0,
      max: MAX_DURATION_MS,
    });
    const answerGameId = readString(raw.answer_game_id, {
      required: true,
      max: 32,
      pattern: GAME_ID_RE,
    });
    if (
      outcome === INVALID ||
      guesses === INVALID ||
      hints === INVALID ||
      durationMs === INVALID ||
      answerGameId === INVALID
    ) {
      return null;
    }
    row.outcome = outcome;
    row.guesses = guesses;
    row.hints = hints;
    row.duration_ms = durationMs;
    row.answer_game_id = answerGameId;
  }

  if (eventType === "share_action") {
    const actionType = readEnum(raw.action_type, ACTIONS, { required: true });
    const success = readBoolean(raw.success, { required: true });
    if (actionType === INVALID || success === INVALID) return null;
    row.action_type = actionType;
    row.success = success ? 1 : 0;
  }

  return row;
}

export async function handleRequest(request, env) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/events") {
    return emptyResponse(404);
  }
  if (request.method !== "POST") {
    return new Response("Method not allowed", {
      status: 405,
      headers: { ...API_SECURITY_HEADERS, Allow: "POST" },
    });
  }
  // Per-IP request flood guard before reading the body or touching D1.
  // Drop overflow batches silently so clients never retry or log errors.
  if (!(await allowEventsRequest(request, env))) {
    return emptyResponse(204);
  }

  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) {
    return emptyResponse(403);
  }

  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  if (!contentType.startsWith("application/json")) {
    return new Response("Unsupported media type", {
      status: 415,
      headers: { ...API_SECURITY_HEADERS },
    });
  }

  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return emptyResponse(413);
  }

  let text;
  try {
    text = await request.text();
  } catch {
    return emptyResponse(400);
  }
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    return emptyResponse(413);
  }

  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    return emptyResponse(400);
  }
  if (!isObject(payload) || !Array.isArray(payload.events)) {
    return emptyResponse(400);
  }
  if (payload.events.length > MAX_BATCH_EVENTS) {
    return emptyResponse(413);
  }

  const receivedAt = new Date().toISOString();
  const rows = payload.events
    .map((event) => normalizeEvent(event, receivedAt))
    .filter(Boolean);

  if (!rows.length) return emptyResponse(204);

  const db = env && env.ANALYTICS_DB;
  if (!db) return emptyResponse(204);

  try {
    const statement = db.prepare(INSERT_SQL);
    const inserts = rows.map((row) =>
      statement.bind(...COLUMNS.map((column) => row[column]))
    );
    await db.batch(inserts);
  } catch (error) {
    console.error(
      "analytics_insert_failed",
      error && error.message ? error.message : String(error)
    );
  }

  return emptyResponse(204);
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
};
