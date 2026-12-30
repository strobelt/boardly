import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  COLUMNS,
  MAX_BATCH_EVENTS,
  MAX_BODY_BYTES,
  handleRequest,
  normalizeEvent,
} from "./events.mjs";
import worker from "./index.mjs";

const PLAYER = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";
const ROUND = "33333333-3333-4333-8333-333333333333";

function baseEvent(type, fields = {}) {
  return {
    type,
    player_id: PLAYER,
    session_id: SESSION,
    round_id: type === "session_start" ? null : ROUND,
    occurred_at: "2026-12-26T15:00:00.000Z",
    tz_offset_min: 180,
    timezone: "America/Sao_Paulo",
    mode: type === "session_start" ? null : "daily",
    puzzle_date: type === "session_start" ? null : "2026-12-26",
    ...fields,
  };
}

const validEvents = [
  baseEvent("session_start", { entry_source: "direct", mode: "daily" }),
  baseEvent("round_start", { resumed: false }),
  baseEvent("guess_submitted", {
    guess_number: 1,
    guess_game_id: "224517",
    is_correct: false,
    elapsed_ms: 4200,
  }),
  baseEvent("round_end", {
    outcome: "won",
    guesses: 2,
    hints: 1,
    duration_ms: 18000,
    answer_game_id: "266810",
  }),
  baseEvent("share_action", {
    action_type: "copy_result",
    success: true,
  }),
];

function createFakeDb() {
  const bindings = [];
  let batchCalls = 0;
  return {
    bindings,
    get batchCalls() {
      return batchCalls;
    },
    prepare(sql) {
      assert.match(sql, /^INSERT INTO events/);
      return {
        bind(...values) {
          assert.equal(values.length, COLUMNS.length);
          bindings.push(values);
          return { values, sql };
        },
      };
    },
    async batch(statements) {
      batchCalls += 1;
      assert.ok(statements.length > 0);
      return [];
    },
  };
}

function postRequest(body, headers = {}) {
  return new Request("https://boardle.app/api/events", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://boardle.app",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("normalizes all five V1 events", () => {
  const rows = validEvents.map((event) =>
    normalizeEvent(event, "2026-12-26T15:00:01.000Z")
  );
  assert.ok(rows.every(Boolean));
  assert.deepEqual(
    rows.map((row) => row.event_type),
    [
      "session_start",
      "round_start",
      "guess_submitted",
      "round_end",
      "share_action",
    ]
  );
  assert.equal(rows[1].resumed, 0);
  assert.equal(rows[2].is_correct, 0);
  assert.equal(rows[3].outcome, "won");
  assert.equal(rows[4].success, 1);
});

test("filters malformed and unknown events", () => {
  const receivedAt = "2026-12-26T15:00:01.000Z";
  const bad = [
    null,
    {},
    baseEvent("unknown_event"),
    baseEvent("round_start", { resumed: true, player_id: "not-a-uuid" }),
    baseEvent("round_start", { resumed: "yes" }),
    baseEvent("round_start", { resumed: false, mode: "weekly" }),
    baseEvent("round_start", { resumed: false, occurred_at: "not a date" }),
    baseEvent("round_start", { resumed: false, tz_offset_min: 9999 }),
    baseEvent("guess_submitted", { guess_number: 6 }),
    baseEvent("guess_submitted", {
      guess_number: 1,
      guess_game_id: "224517",
      is_correct: true,
      elapsed_ms: -1,
    }),
    baseEvent("round_end", {
      outcome: "draw",
      guesses: 2,
      hints: 0,
      duration_ms: 100,
      answer_game_id: "224517",
    }),
    baseEvent("share_action", { action_type: "tweet", success: true }),
    baseEvent("session_start", { entry_source: "direct", puzzle_date: "2026-02-31" }),
  ];
  for (const event of bad) {
    assert.equal(normalizeEvent(event, receivedAt), null, JSON.stringify(event));
  }
});

test("writes a valid mixed batch to D1", async () => {
  const db = createFakeDb();
  const response = await handleRequest(
    postRequest({
      events: [
        ...validEvents,
        baseEvent("round_start", { resumed: true, player_id: "bad" }),
      ],
    }),
    { ANALYTICS_DB: db }
  );
  assert.equal(response.status, 204);
  assert.equal(db.batchCalls, 1);
  assert.equal(db.bindings.length, 5);
  const guessRow = Object.fromEntries(
    COLUMNS.map((column, index) => [column, db.bindings[2][index]])
  );
  assert.equal(guessRow.guess_game_id, "224517");
  assert.equal(guessRow.is_correct, 0);
});

test("drops batches cleanly when D1 fails or is not configured", async () => {
  const originalError = console.error;
  console.error = () => {};
  try {
    const failingDb = {
      prepare() {
        return { bind: () => ({}) };
      },
      async batch() {
        throw new Error("daily write limit reached");
      },
    };
    const failed = await handleRequest(
      postRequest({ events: validEvents }),
      { ANALYTICS_DB: failingDb }
    );
    assert.equal(failed.status, 204);

    const missing = await handleRequest(postRequest({ events: validEvents }), {});
    assert.equal(missing.status, 204);
  } finally {
    console.error = originalError;
  }
});

test("rejects bad requests without throwing", async () => {
  const db = createFakeDb();
  const env = { ANALYTICS_DB: db };

  assert.equal(
    (await handleRequest(new Request("https://boardle.app/api/events"), env))
      .status,
    405
  );
  assert.equal(
    (await handleRequest(new Request("https://boardle.app/other"), env)).status,
    404
  );
  assert.equal(
    (
      await handleRequest(
        postRequest({ events: [] }, { Origin: "https://evil.example" }),
        env
      )
    ).status,
    403
  );
  assert.equal(
    (
      await handleRequest(
        postRequest({ events: [] }, { "Content-Type": "text/plain" }),
        env
      )
    ).status,
    415
  );
  assert.equal(
    (await handleRequest(postRequest("{not json"), env)).status,
    400
  );
  assert.equal(
    (await handleRequest(postRequest({ nope: [] }), env)).status,
    400
  );
  assert.equal(
    (
      await handleRequest(
        postRequest({
          events: Array.from({ length: MAX_BATCH_EVENTS + 1 }, () =>
            baseEvent("round_start", { resumed: false })
          ),
        }),
        env
      )
    ).status,
    413
  );
  assert.equal(
    (
      await handleRequest(
        postRequest({
          events: [baseEvent("session_start", { entry_source: "direct" })],
          padding: "x".repeat(MAX_BODY_BYTES),
        }),
        env
      )
    ).status,
    413
  );
  assert.equal(db.batchCalls, 0);
});

test("worker default export handles requests", async () => {
  const response = await worker.fetch(
    postRequest({ events: [] }),
    { ANALYTICS_DB: createFakeDb() }
  );
  assert.equal(response.status, 204);
});

test("adds security headers and applies the events rate limiter", async () => {
  const db = createFakeDb();
  const response = await handleRequest(postRequest({ events: validEvents }), {
    ANALYTICS_DB: db,
  });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.match(
    response.headers.get("content-security-policy") || "",
    /default-src 'none'/
  );
  assert.equal(db.batchCalls, 1);

  const limitedDb = createFakeDb();
  let seenKey = null;
  const limited = await handleRequest(
    postRequest(
      { events: validEvents },
      { "CF-Connecting-IP": "203.0.113.7" }
    ),
    {
      ANALYTICS_DB: limitedDb,
      EVENTS_RATE_LIMITER: {
        async limit({ key }) {
          seenKey = key;
          return { success: false };
        },
      },
    }
  );
  assert.equal(limited.status, 204);
  assert.equal(seenKey, "events:203.0.113.7");
  assert.equal(limitedDb.batchCalls, 0);
});

test("static shell ships strict CSP and no inline scripts", () => {
  const headers = readFileSync(
    new URL("../public/_headers", import.meta.url),
    "utf8"
  );
  assert.match(headers, /Content-Security-Policy:/);
  assert.doesNotMatch(headers, /script-src[^;]*'unsafe-inline'/);
  const html = readFileSync(
    new URL("../public/index.html", import.meta.url),
    "utf8"
  );
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i);
});
