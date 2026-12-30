import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handleAppRequest } from "./app.mjs";
import { mergeDaily } from "./progress.mjs";

const ROOT = new URL("..", import.meta.url).pathname;

function createD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const migrations = readdirSync(`${ROOT}migrations-auth`).sort();
  for (const file of migrations) {
    if (file.endsWith(".sql")) {
      sqlite.exec(readFileSync(`${ROOT}migrations-auth/${file}`, "utf8"));
    }
  }

  function wrap(sql, params = []) {
    return {
      sql,
      params,
      bind(...values) {
        return wrap(sql, values);
      },
      async first() {
        const row = sqlite.prepare(sql).get(...params);
        return row === undefined ? null : row;
      },
      async all() {
        const results = sqlite.prepare(sql).all(...params);
        return { results, success: true };
      },
      async run() {
        const info = sqlite.prepare(sql).run(...params);
        return { success: true, meta: { changes: Number(info.changes) } };
      },
    };
  }

  return {
    sqlite,
    prepare(sql) {
      return wrap(sql);
    },
    async batch(statements) {
      return Promise.all(statements.map((statement) => statement.run()));
    },
  };
}

function installFetchStub() {
  const sentEmails = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("api.resend.com")) {
      sentEmails.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ id: "email_test" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("challenges.cloudflare.com/turnstile")) {
      const params = new URLSearchParams(init.body);
      const token = params.get("response");
      return new Response(
        JSON.stringify({ success: token === "good-token" }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      );
    }
    throw new Error(`Unexpected fetch in test: ${url}`);
  };
  return {
    sentEmails,
    restore() {
      globalThis.fetch = originalFetch;
    },
  };
}

function baseEnv(db, extra = {}) {
  return {
    AUTH_DB: db,
    RESEND_API_KEY: "test-resend-key",
    TURNSTILE_SECRET_KEY: "test-turnstile-secret",
    APP_URL: "https://boardle.app",
    ...extra,
  };
}

function request(path, { method = "POST", body, cookie, headers = {} } = {}) {
  const requestHeaders = {
    Origin: "https://boardle.app",
    ...headers,
  };
  if (body !== undefined) {
    requestHeaders["Content-Type"] = "application/json";
  }
  if (cookie) requestHeaders.Cookie = cookie;
  return new Request(`https://boardle.app${path}`, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function call(env, path, options) {
  const response = await handleAppRequest(request(path, options), env);
  let json = null;
  const text = await response.text();
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
  }
  return { response, json };
}

function cookieFrom(response) {
  const value = response.headers.get("set-cookie");
  assert.ok(value, "expected Set-Cookie header");
  return value.split(";")[0];
}

function tokenFromEmail(email, kind) {
  const match = email.text.match(new RegExp(`#${kind}=([A-Za-z0-9_-]+)`));
  assert.ok(match, `expected #${kind}= link in email`);
  return match[1];
}

async function createVerifiedUser(env, fetchStub, {
  email = "Player@Example.com",
  username = "Player_One",
  password = "correct horse battery",
} = {}) {
  const register = await call(env, "/api/auth/register", {
    body: {
      email,
      username,
      password,
      turnstile_token: "good-token",
    },
  });
  assert.equal(register.response.status, 201, JSON.stringify(register.json));
  const emailPayload = fetchStub.sentEmails.at(-1);
  const token = tokenFromEmail(emailPayload, "verify");
  const verified = await call(env, "/api/auth/verify", {
    body: { token },
  });
  assert.equal(verified.response.status, 200, JSON.stringify(verified.json));
  const login = await call(env, "/api/auth/login", {
    body: { email, password, turnstile_token: "good-token" },
  });
  assert.equal(login.response.status, 200, JSON.stringify(login.json));
  return {
    user: login.json.user,
    cookie: cookieFrom(login.response),
    password,
  };
}

test("registration validates fields, verifies email, and manages sessions", async () => {
  const db = createD1();
  const env = baseEnv(db);
  const fetchStub = installFetchStub();
  try {
    const badEmail = await call(env, "/api/auth/register", {
      body: {
        email: "nope",
        username: "good_name",
        password: "password123",
        turnstile_token: "good-token",
      },
    });
    assert.equal(badEmail.response.status, 400);
    assert.equal(badEmail.json.code, "invalid_email");

    const badUsername = await call(env, "/api/auth/register", {
      body: {
        email: "a@example.com",
        username: "bad name!",
        password: "password123",
        turnstile_token: "good-token",
      },
    });
    assert.equal(badUsername.response.status, 400);
    assert.equal(badUsername.json.code, "invalid_username");

    const shortPassword = await call(env, "/api/auth/register", {
      body: {
        email: "a@example.com",
        username: "good_name",
        password: "short",
        turnstile_token: "good-token",
      },
    });
    assert.equal(shortPassword.response.status, 400);
    assert.equal(shortPassword.json.code, "invalid_password");

    const missingTurnstile = await call(env, "/api/auth/register", {
      body: {
        email: "a@example.com",
        username: "good_name",
        password: "password123",
      },
    });
    assert.equal(missingTurnstile.response.status, 400);
    assert.equal(missingTurnstile.json.code, "turnstile_required");

    const badTurnstile = await call(env, "/api/auth/register", {
      body: {
        email: "a@example.com",
        username: "good_name",
        password: "password123",
        turnstile_token: "bad-token",
      },
    });
    assert.equal(badTurnstile.response.status, 400);
    assert.equal(badTurnstile.json.code, "turnstile_failed");

    const register = await call(env, "/api/auth/register", {
      body: {
        email: " Player@Example.com ",
        username: " Player_One ",
        password: "password123",
        turnstile_token: "good-token",
      },
    });
    assert.equal(register.response.status, 201);
    assert.equal(register.json.ok, true);
    assert.equal(fetchStub.sentEmails.length, 1);
    const email = fetchStub.sentEmails[0];
    assert.deepEqual(email.to, ["Player@Example.com"]);
    assert.equal(email.from, "Boardle <no-reply@boardle.app>");
    const verifyToken = tokenFromEmail(email, "verify");

    const duplicateEmail = await call(env, "/api/auth/register", {
      body: {
        email: "player@example.com",
        username: "another_name",
        password: "password123",
        turnstile_token: "good-token",
      },
    });
    assert.equal(duplicateEmail.response.status, 409);
    assert.equal(duplicateEmail.json.code, "email_taken");

    const duplicateUsername = await call(env, "/api/auth/register", {
      body: {
        email: "other@example.com",
        username: "PLAYER_ONE",
        password: "password123",
        turnstile_token: "good-token",
      },
    });
    assert.equal(duplicateUsername.response.status, 409);
    assert.equal(duplicateUsername.json.code, "username_taken");

    const missingLoginTurnstile = await call(env, "/api/auth/login", {
      body: { email: "player@example.com", password: "password123" },
    });
    assert.equal(missingLoginTurnstile.response.status, 400);
    assert.equal(missingLoginTurnstile.json.code, "turnstile_required");

    const badLoginTurnstile = await call(env, "/api/auth/login", {
      body: {
        email: "player@example.com",
        password: "password123",
        turnstile_token: "bad-token",
      },
    });
    assert.equal(badLoginTurnstile.response.status, 400);
    assert.equal(badLoginTurnstile.json.code, "turnstile_failed");

    const wrongBeforeVerify = await call(env, "/api/auth/login", {
      body: {
        email: "player@example.com",
        password: "password123",
        turnstile_token: "good-token",
      },
    });
    assert.equal(wrongBeforeVerify.response.status, 403);
    assert.equal(wrongBeforeVerify.json.code, "email_unverified");

    const wrongPassword = await call(env, "/api/auth/login", {
      body: {
        email: "player@example.com",
        password: "wrong-password",
        turnstile_token: "good-token",
      },
    });
    assert.equal(wrongPassword.response.status, 401);
    assert.equal(wrongPassword.json.code, "invalid_credentials");

    const badVerify = await call(env, "/api/auth/verify", {
      body: { token: "not-a-token" },
    });
    assert.equal(badVerify.response.status, 400);

    const verify = await call(env, "/api/auth/verify", {
      body: { token: verifyToken },
    });
    assert.equal(verify.response.status, 200);

    const verifyAgain = await call(env, "/api/auth/verify", {
      body: { token: verifyToken },
    });
    assert.equal(verifyAgain.response.status, 400);

    const login = await call(env, "/api/auth/login", {
      body: {
        email: "PLAYER@example.com",
        password: "password123",
        turnstile_token: "good-token",
      },
    });
    assert.equal(login.response.status, 200);
    assert.equal(login.json.user.username, "Player_One");
    assert.equal(login.json.user.email, "Player@Example.com");
    const cookie = cookieFrom(login.response);
    assert.match(cookie, /^__Host-boardle_session=/);
    const setCookie = login.response.headers.get("set-cookie");
    assert.match(setCookie, /Path=\//);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /Secure/);
    assert.match(setCookie, /SameSite=Lax/);
    assert.doesNotMatch(setCookie, /Domain=/i);

    const me = await call(env, "/api/auth/me", { method: "GET", cookie });
    assert.equal(me.response.status, 200);
    assert.equal(me.json.user.username, "Player_One");

    const noMe = await call(env, "/api/auth/me", { method: "GET" });
    assert.equal(noMe.response.status, 401);

    const logout = await call(env, "/api/auth/logout", {
      body: {},
      cookie,
    });
    assert.equal(logout.response.status, 200);
    const afterLogout = await call(env, "/api/auth/me", {
      method: "GET",
      cookie,
    });
    assert.equal(afterLogout.response.status, 401);
  } finally {
    fetchStub.restore();
  }
});

test("password reset invalidates sessions and login always requires Turnstile", async () => {
  const db = createD1();
  const env = baseEnv(db);
  const fetchStub = installFetchStub();
  try {
    const { cookie, password } = await createVerifiedUser(env, fetchStub);

    const missingTurnstile = await call(env, "/api/auth/login", {
      body: { email: "player@example.com", password },
    });
    assert.equal(missingTurnstile.response.status, 400);
    assert.equal(missingTurnstile.json.code, "turnstile_required");

    const badTurnstile = await call(env, "/api/auth/login", {
      body: {
        email: "player@example.com",
        password,
        turnstile_token: "bad-token",
      },
    });
    assert.equal(badTurnstile.response.status, 400);
    assert.equal(badTurnstile.json.code, "turnstile_failed");

    for (let i = 0; i < 3; i += 1) {
      const failed = await call(env, "/api/auth/login", {
        body: {
          email: "player@example.com",
          password: "wrong-password",
          turnstile_token: "good-token",
        },
      });
      assert.equal(failed.response.status, 401);
    }
    const needsTurnstile = await call(env, "/api/auth/login", {
      body: { email: "player@example.com", password },
    });
    assert.equal(needsTurnstile.response.status, 400);
    assert.equal(needsTurnstile.json.code, "turnstile_required");

    const withTurnstile = await call(env, "/api/auth/login", {
      body: {
        email: "player@example.com",
        password,
        turnstile_token: "good-token",
      },
    });
    assert.equal(withTurnstile.response.status, 200);

    const forgotBadTurnstile = await call(env, "/api/auth/forgot-password", {
      body: { email: "player@example.com", turnstile_token: "bad-token" },
    });
    assert.equal(forgotBadTurnstile.response.status, 400);
    assert.equal(forgotBadTurnstile.json.code, "turnstile_failed");

    const beforeForgotCount = fetchStub.sentEmails.length;
    const forgotMissing = await call(env, "/api/auth/forgot-password", {
      body: { email: "nobody@example.com", turnstile_token: "good-token" },
    });
    assert.equal(forgotMissing.response.status, 200);
    assert.equal(fetchStub.sentEmails.length, beforeForgotCount);

    const forgot = await call(env, "/api/auth/forgot-password", {
      body: { email: "player@example.com", turnstile_token: "good-token" },
    });
    assert.equal(forgot.response.status, 200);
    assert.equal(fetchStub.sentEmails.length, beforeForgotCount + 1);
    const resetToken = tokenFromEmail(fetchStub.sentEmails.at(-1), "reset");

    const newPassword = "a brand new password";
    const reset = await call(env, "/api/auth/reset-password", {
      body: {
        token: resetToken,
        password: newPassword,
        turnstile_token: "good-token",
      },
    });
    assert.equal(reset.response.status, 200, JSON.stringify(reset.json));

    const resetAgain = await call(env, "/api/auth/reset-password", {
      body: {
        token: resetToken,
        password: "another password",
        turnstile_token: "good-token",
      },
    });
    assert.equal(resetAgain.response.status, 400);

    const oldSession = await call(env, "/api/auth/me", {
      method: "GET",
      cookie,
    });
    assert.equal(oldSession.response.status, 401);

    const oldPassword = await call(env, "/api/auth/login", {
      body: { email: "player@example.com", password, turnstile_token: "good-token" },
    });
    assert.equal(oldPassword.response.status, 401);

    const newLogin = await call(env, "/api/auth/login", {
      body: {
        email: "player@example.com",
        password: newPassword,
        turnstile_token: "good-token",
      },
    });
    assert.equal(newLogin.response.status, 200);
  } finally {
    fetchStub.restore();
  }
});

test("global daily email budget stops sends below Resend's limit", async () => {
  const db = createD1();
  const env = baseEnv(db, { EMAIL_DAILY_BUDGET: "1" });
  const fetchStub = installFetchStub();
  try {
    const first = await call(env, "/api/auth/register", {
      body: {
        email: "one@example.com",
        username: "user_one",
        password: "password123",
        turnstile_token: "good-token",
      },
    });
    assert.equal(first.response.status, 201);

    const second = await call(env, "/api/auth/register", {
      body: {
        email: "two@example.com",
        username: "user_two",
        password: "password123",
        turnstile_token: "good-token",
      },
    });
    assert.equal(second.response.status, 429);
    assert.equal(second.json.code, "email_budget");
    assert.equal(fetchStub.sentEmails.length, 1);
  } finally {
    fetchStub.restore();
  }
});

test("progress sync merges daily results, derives stats, and syncs preferences", async () => {
  const db = createD1();
  const env = baseEnv(db);
  const fetchStub = installFetchStub();
  try {
    const { cookie } = await createVerifiedUser(env, fetchStub);

    const unauthenticated = await call(env, "/api/progress", {
      method: "GET",
    });
    assert.equal(unauthenticated.response.status, 401);

    const empty = await call(env, "/api/progress?date=2026-12-01", {
      method: "GET",
      cookie,
    });
    assert.equal(empty.response.status, 200);
    assert.equal(empty.json.daily, null);
    assert.equal(empty.json.stats.played, 0);

    const inProgress = await call(env, "/api/progress", {
      method: "PUT",
      cookie,
      body: {
        daily: {
          date: "2026-12-01",
          game_id: "266810",
          guesses: ["224517"],
          state: null,
          hint: null,
          gave_up: false,
          updated_at: "2026-12-01T12:00:00.000Z",
        },
      },
    });
    assert.equal(inProgress.response.status, 200);
    assert.equal(inProgress.json.daily.state, null);
    assert.equal(inProgress.json.stats.played, 0);

    const win = await call(env, "/api/progress", {
      method: "PUT",
      cookie,
      body: {
        daily: {
          date: "2026-12-01",
          game_id: "266810",
          guesses: ["224517", "161936", "266810"],
          state: "won",
          hint: { key: "yearpublished", label: "Year", text: "Published in 2020." },
          gave_up: false,
          updated_at: "2026-12-01T12:05:00.000Z",
        },
      },
    });
    assert.equal(win.response.status, 200);
    assert.equal(win.json.daily.state, "won");
    assert.equal(win.json.stats.played, 1);
    assert.equal(win.json.stats.wins, 1);
    assert.deepEqual(win.json.stats.distribution, [0, 0, 1, 0, 0]);
    assert.equal(win.json.stats.streak, 1);
    assert.equal(win.json.stats.max_streak, 1);

    const lossAfterWin = await call(env, "/api/progress", {
      method: "PUT",
      cookie,
      body: {
        daily: {
          date: "2026-12-01",
          game_id: "266810",
          guesses: ["224517", "161936"],
          state: "lost",
          hint: null,
          gave_up: false,
          updated_at: "2026-12-01T12:06:00.000Z",
        },
      },
    });
    assert.equal(lossAfterWin.json.daily.state, "won");
    assert.equal(lossAfterWin.json.stats.played, 1);

    const loseDay = await call(env, "/api/progress", {
      method: "PUT",
      cookie,
      body: {
        daily: {
          date: "2026-12-02",
          game_id: "161936",
          guesses: ["224517", "161936"],
          state: "lost",
          hint: null,
          gave_up: false,
          updated_at: "2026-12-02T12:00:00.000Z",
        },
      },
    });
    assert.equal(loseDay.json.stats.played, 2);
    assert.equal(loseDay.json.stats.streak, 0);

    const nextWinSlow = await call(env, "/api/progress", {
      method: "PUT",
      cookie,
      body: {
        daily: {
          date: "2026-12-03",
          game_id: "224517",
          guesses: ["1", "2", "3", "224517"],
          state: "won",
          hint: null,
          gave_up: false,
          updated_at: "2026-12-03T12:00:00.000Z",
        },
      },
    });
    assert.equal(nextWinSlow.json.stats.streak, 1);
    assert.equal(nextWinSlow.json.stats.max_streak, 1);

    const nextWinFast = await call(env, "/api/progress", {
      method: "PUT",
      cookie,
      body: {
        daily: {
          date: "2026-12-03",
          game_id: "224517",
          guesses: ["1", "224517"],
          state: "won",
          hint: null,
          gave_up: false,
          updated_at: "2026-12-03T12:01:00.000Z",
        },
      },
    });
    assert.equal(nextWinFast.json.daily.guesses.length, 2);
    assert.deepEqual(nextWinFast.json.stats.distribution, [0, 1, 1, 0, 0]);

    const consecutive = await call(env, "/api/progress", {
      method: "PUT",
      cookie,
      body: {
        daily: {
          date: "2026-12-04",
          game_id: "224517",
          guesses: ["224517"],
          state: "won",
          hint: null,
          gave_up: false,
          updated_at: "2026-12-04T12:00:00.000Z",
        },
      },
    });
    assert.equal(consecutive.json.stats.streak, 2);
    assert.equal(consecutive.json.stats.max_streak, 2);
    assert.equal(consecutive.json.stats.last_won_date, "2026-12-04");

    const prefsDark = await call(env, "/api/progress", {
      method: "PUT",
      cookie,
      body: {
        preferences: { theme: "dark", mode: "free" },
        preferences_updated_at: "2026-12-04T12:10:00.000Z",
      },
    });
    assert.equal(prefsDark.response.status, 200);
    assert.deepEqual(prefsDark.json.preferences, { theme: "dark", mode: "free" });

    const stalePrefs = await call(env, "/api/progress", {
      method: "PUT",
      cookie,
      body: {
        preferences: { theme: "light", mode: "daily" },
        preferences_updated_at: "2026-12-04T11:00:00.000Z",
      },
    });
    assert.deepEqual(stalePrefs.json.preferences, { theme: "dark", mode: "free" });

    const newerPrefs = await call(env, "/api/progress", {
      method: "PUT",
      cookie,
      body: {
        preferences: { theme: "light", mode: "daily" },
        preferences_updated_at: "2026-12-04T13:00:00.000Z",
      },
    });
    assert.deepEqual(newerPrefs.json.preferences, { theme: "light", mode: "daily" });

    const fetched = await call(env, "/api/progress?date=2026-12-03", {
      method: "GET",
      cookie,
    });
    assert.equal(fetched.response.status, 200);
    assert.equal(fetched.json.daily.puzzle_date, "2026-12-03");
    assert.equal(fetched.json.stats.played, 4);
    assert.equal(fetched.json.stats.wins, 3);

    const invalidPayload = await call(env, "/api/progress", {
      method: "PUT",
      cookie,
      body: {
        daily: {
          date: "2026-12-05",
          game_id: "bad id",
          guesses: [],
          state: "won",
        },
      },
    });
    assert.equal(invalidPayload.response.status, 400);
  } finally {
    fetchStub.restore();
  }
});

test("mergeDaily follows deterministic conflict rules", () => {
  const base = {
    puzzle_date: "2026-12-01",
    game_id: "g",
    guesses: [],
    state: null,
    hint: null,
    gave_up: false,
    updated_at: "2026-12-01T10:00:00.000Z",
  };
  const later = { ...base, updated_at: "2026-12-01T11:00:00.000Z" };
  assert.equal(mergeDaily(null, base), base);
  assert.equal(mergeDaily(base, null), base);
  assert.equal(mergeDaily(base, later), later);
  assert.equal(
    mergeDaily(base, { ...base, guesses: ["a"], updated_at: "2026-12-01T09:00:00.000Z" }).guesses.length,
    1
  );
  const inProgress = { ...base, guesses: ["a"] };
  const lost = { ...base, state: "lost", guesses: ["a"] };
  assert.equal(mergeDaily(inProgress, lost).state, "lost");
  assert.equal(mergeDaily(lost, inProgress).state, "lost");
  const slowWin = { ...base, state: "won", guesses: ["a", "b", "c"] };
  const fastWin = { ...base, state: "won", guesses: ["a"] };
  assert.equal(mergeDaily(slowWin, fastWin), fastWin);
  assert.equal(mergeDaily(fastWin, slowWin), fastWin);
  assert.equal(mergeDaily(slowWin, lost), slowWin);
  assert.equal(mergeDaily(lost, slowWin), slowWin);
});

test("Turnstile failures and edge limits stop before D1 writes", async () => {
  const db = createD1();
  const env = baseEnv(db);
  const fetchStub = installFetchStub();
  const throttleCount = () =>
    Number(
      db.sqlite.prepare("SELECT COUNT(*) AS count FROM auth_throttle").get()
        .count
    );
  try {
    const before = throttleCount();
    const missing = await call(env, "/api/auth/register", {
      body: {
        email: "blocked@example.com",
        username: "blocked_one",
        password: "password123",
      },
    });
    assert.equal(missing.response.status, 400);
    assert.equal(missing.json.code, "turnstile_required");

    const bad = await call(env, "/api/auth/login", {
      body: {
        email: "blocked@example.com",
        password: "password123",
        turnstile_token: "bad-token",
      },
    });
    assert.equal(bad.response.status, 400);
    assert.equal(bad.json.code, "turnstile_failed");
    assert.equal(throttleCount(), before);

    const limitedEnv = baseEnv(db, {
      AUTH_RATE_LIMITER: {
        async limit() {
          return { success: false };
        },
      },
    });
    const limited = await call(limitedEnv, "/api/auth/login", {
      headers: { "CF-Connecting-IP": "203.0.113.9" },
      body: {
        email: "blocked@example.com",
        password: "password123",
        turnstile_token: "good-token",
      },
    });
    assert.equal(limited.response.status, 429);
    assert.equal(limited.json.code, "rate_limited");
    assert.equal(throttleCount(), before);
  } finally {
    fetchStub.restore();
  }
});

test("login failures lock an email across many IPs", async () => {
  const db = createD1();
  const env = baseEnv(db);
  const fetchStub = installFetchStub();
  try {
    await createVerifiedUser(env, fetchStub, {
      email: "lock@example.com",
      username: "lock_user",
      password: "password123",
    });
    for (let i = 0; i < 10; i += 1) {
      const failed = await call(env, "/api/auth/login", {
        headers: { "CF-Connecting-IP": `198.51.100.${i + 1}` },
        body: {
          email: "lock@example.com",
          password: "wrong-password",
          turnstile_token: "good-token",
        },
      });
      assert.equal(failed.response.status, 401, JSON.stringify(failed.json));
    }
    const locked = await call(env, "/api/auth/login", {
      headers: { "CF-Connecting-IP": "198.51.100.99" },
      body: {
        email: "lock@example.com",
        password: "password123",
        turnstile_token: "good-token",
      },
    });
    assert.equal(locked.response.status, 429);
    assert.equal(locked.json.code, "too_many_attempts");
  } finally {
    fetchStub.restore();
  }
});

test("session last_seen_at is written at most once per hour", async () => {
  const db = createD1();
  const env = baseEnv(db);
  const fetchStub = installFetchStub();
  const lastSeen = () =>
    db.sqlite
      .prepare("SELECT last_seen_at FROM sessions ORDER BY created_at DESC LIMIT 1")
      .get().last_seen_at;
  try {
    const { cookie } = await createVerifiedUser(env, fetchStub);
    const first = lastSeen();
    const me = await call(env, "/api/auth/me", { method: "GET", cookie });
    assert.equal(me.response.status, 200);
    assert.equal(lastSeen(), first);

    const old = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    db.sqlite.prepare("UPDATE sessions SET last_seen_at = ?").run(old);
    const refreshed = await call(env, "/api/auth/me", { method: "GET", cookie });
    assert.equal(refreshed.response.status, 200);
    const updated = lastSeen();
    assert.notEqual(updated, old);
    assert.ok(Date.parse(updated) > Date.now() - 60 * 1000);
  } finally {
    fetchStub.restore();
  }
});

test("verification tokens are consumed atomically", async () => {
  const db = createD1();
  const env = baseEnv(db);
  const fetchStub = installFetchStub();
  try {
    const register = await call(env, "/api/auth/register", {
      body: {
        email: "race-verify@example.com",
        username: "race_verify",
        password: "password123",
        turnstile_token: "good-token",
      },
    });
    assert.equal(register.response.status, 201);
    const token = tokenFromEmail(fetchStub.sentEmails.at(-1), "verify");
    const [first, second] = await Promise.all([
      call(env, "/api/auth/verify", { body: { token } }),
      call(env, "/api/auth/verify", { body: { token } }),
    ]);
    const statuses = [first.response.status, second.response.status].sort(
      (a, b) => a - b
    );
    assert.deepEqual(statuses, [200, 400]);
  } finally {
    fetchStub.restore();
  }
});

test("daily email budget is enforced atomically under concurrency", async () => {
  const db = createD1();
  const env = baseEnv(db, { EMAIL_DAILY_BUDGET: "1" });
  const fetchStub = installFetchStub();
  try {
    const [first, second] = await Promise.all([
      call(env, "/api/auth/register", {
        body: {
          email: "race-one@example.com",
          username: "race_one",
          password: "password123",
          turnstile_token: "good-token",
        },
      }),
      call(env, "/api/auth/register", {
        body: {
          email: "race-two@example.com",
          username: "race_two",
          password: "password123",
          turnstile_token: "good-token",
        },
      }),
    ]);
    const statuses = [first.response.status, second.response.status].sort(
      (a, b) => a - b
    );
    assert.deepEqual(statuses, [201, 429]);
    assert.equal(fetchStub.sentEmails.length, 1);
  } finally {
    fetchStub.restore();
  }
});

test("account routes use the auth database binding only", async () => {
  const authDb = createD1();
  const me = await call(
    { AUTH_DB: authDb },
    "/api/auth/me",
    { method: "GET" }
  );
  assert.equal(me.response.status, 401);

  const analyticsOnly = await call(
    { ANALYTICS_DB: authDb },
    "/api/auth/me",
    { method: "GET" }
  );
  assert.equal(analyticsOnly.response.status, 503);
});
