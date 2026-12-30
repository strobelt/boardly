// Account authentication endpoints backed by Cloudflare D1.
//
// Routes:
//   POST /api/auth/register
//   POST /api/auth/verify
//   POST /api/auth/resend-verification
//   POST /api/auth/login
//   POST /api/auth/logout
//   GET  /api/auth/me
//   POST /api/auth/forgot-password
//   POST /api/auth/reset-password

import {
  hashPassword,
  randomToken,
  sha256Hex,
  verifyPassword,
} from "./crypto.mjs";
import { isObject, json, originAllowed, readJsonBody } from "./http.mjs";
import {
  appUrl,
  sendPasswordResetEmail,
  sendVerificationEmail,
} from "./mailer.mjs";

export const SESSION_COOKIE = "boardle_session";
export const SESSION_COOKIE_HOST = "__Host-boardle_session";
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const LAST_SEEN_UPDATE_MS = HOUR_MS;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;

const DEFAULT_EMAIL_DAILY_BUDGET = 80;

// ---------------------------------------------------------------------------
// Validation

export function normalizeEmail(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function normalizeUsername(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function validateEmail(value) {
  if (typeof value !== "string") return "Enter a valid email address.";
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 254 ||
    !EMAIL_RE.test(trimmed)
  ) {
    return "Enter a valid email address.";
  }
  return null;
}

export function validateUsername(value) {
  if (typeof value !== "string") {
    return "Username must be 3–20 characters using letters, numbers, and underscores.";
  }
  const trimmed = value.trim();
  if (!USERNAME_RE.test(trimmed)) {
    return "Username must be 3–20 characters using letters, numbers, and underscores.";
  }
  return null;
}

export function validatePassword(value) {
  if (typeof value !== "string") {
    return "Password must be at least 8 characters.";
  }
  if (value.length < 8) return "Password must be at least 8 characters.";
  if (value.length > 200) return "Password must be at most 200 characters.";
  return null;
}

// ---------------------------------------------------------------------------
// Cookies and sessions

export function parseCookies(header) {
  const cookies = {};
  if (!header || typeof header !== "string") return cookies;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name && !(name in cookies)) cookies[name] = value;
  }
  return cookies;
}

function sessionCookieName(url) {
  return url && url.protocol === "https:" ? SESSION_COOKIE_HOST : SESSION_COOKIE;
}

function sessionCookie(token, url, maxAgeSeconds) {
  const secure = url.protocol === "https:" ? "; Secure" : "";
  return `${sessionCookieName(url)}=${token}; Path=/; HttpOnly${secure}; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

function clearSessionCookies(url) {
  const secure = url.protocol === "https:" ? "; Secure" : "";
  const names =
    url.protocol === "https:"
      ? [SESSION_COOKIE_HOST, SESSION_COOKIE]
      : [SESSION_COOKIE];
  return names.map(
    (name) =>
      `${name}=; Path=/; HttpOnly${secure}; SameSite=Lax; Max-Age=0`
  );
}

export function serializeUser(row) {
  return {
    id: row.id,
    email: row.email,
    username: row.username,
  };
}

export function parsePreferences(raw) {
  if (isObject(raw)) return raw;
  if (typeof raw !== "string" || !raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export async function getSessionUser(request, env, nowMs = Date.now()) {
  const db = env && env.AUTH_DB;
  if (!db) return null;
  const cookies = parseCookies(request.headers.get("cookie"));
  const requestUrl = new URL(request.url);
  const token =
    requestUrl.protocol === "https:"
      ? cookies[SESSION_COOKIE_HOST]
      : cookies[SESSION_COOKIE];
  if (!token || token.length > 256) return null;
  const tokenHash = await sha256Hex(token);
  const nowIso = new Date(nowMs).toISOString();
  const row = await db
    .prepare(
      `SELECT s.id AS session_id, s.expires_at AS session_expires_at,
              s.last_seen_at AS session_last_seen_at, u.*
         FROM sessions s
         JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND s.expires_at > ?
          AND u.email_verified_at IS NOT NULL`
    )
    .bind(tokenHash, nowIso)
    .first();
  if (!row) return null;
  const lastSeenMs = Date.parse(row.session_last_seen_at || "");
  if (!Number.isFinite(lastSeenMs) || nowMs - lastSeenMs >= LAST_SEEN_UPDATE_MS) {
    try {
      await db
        .prepare(
          "UPDATE sessions SET last_seen_at = ? WHERE id = ? AND last_seen_at = ?"
        )
        .bind(nowIso, row.session_id, row.session_last_seen_at)
        .run();
    } catch {
      // Touch failures should never invalidate a session.
    }
  }
  return row;
}

async function createSession(db, userId, nowMs, url) {
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const nowIso = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + SESSION_TTL_MS).toISOString();
  await db
    .prepare(
      `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .bind(crypto.randomUUID(), userId, tokenHash, expiresAt, nowIso, nowIso)
    .run();
  return sessionCookie(token, url, Math.floor(SESSION_TTL_MS / 1000));
}

// ---------------------------------------------------------------------------
// Throttling (D1-backed; keys are SHA-256 hashes, never raw IPs/emails)

function windowStartIso(nowMs, windowMs) {
  const start = Math.floor(nowMs / windowMs) * windowMs;
  return new Date(start).toISOString();
}

export async function hitThrottle(db, rawKey, windowMs, nowMs) {
  const keyHash = await sha256Hex(rawKey);
  const windowStart = windowStartIso(nowMs, windowMs);
  const nowIso = new Date(nowMs).toISOString();
  const row = await db
    .prepare(
      `INSERT INTO auth_throttle (key_hash, window_start, count, updated_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(key_hash) DO UPDATE SET
         count = CASE
           WHEN auth_throttle.window_start = excluded.window_start
             THEN auth_throttle.count + 1
           ELSE 1
         END,
         window_start = excluded.window_start,
         updated_at = excluded.updated_at
       RETURNING count`
    )
    .bind(keyHash, windowStart, nowIso)
    .first();
  return { count: row ? Number(row.count) : 1, keyHash, windowStart };
}

export async function peekThrottle(db, rawKey, windowMs, nowMs) {
  const keyHash = await sha256Hex(rawKey);
  const windowStart = windowStartIso(nowMs, windowMs);
  const row = await db
    .prepare(
      "SELECT count FROM auth_throttle WHERE key_hash = ? AND window_start = ?"
    )
    .bind(keyHash, windowStart)
    .first();
  return row ? Number(row.count) : 0;
}

export async function clearThrottle(db, rawKey) {
  const keyHash = await sha256Hex(rawKey);
  await db
    .prepare("DELETE FROM auth_throttle WHERE key_hash = ?")
    .bind(keyHash)
    .run();
}

async function clientIp(request) {
  return (request.headers.get("CF-Connecting-IP") || "unknown").slice(0, 80);
}

async function allowAuthRequest(request, env, key) {
  const limiter = env && env.AUTH_RATE_LIMITER;
  const ip = request.headers.get("CF-Connecting-IP");
  if (!limiter || !ip) return true;
  try {
    const result = await limiter.limit({ key: `auth:${key}:${ip}` });
    return !result || result.success !== false;
  } catch (error) {
    console.error(
      "auth_rate_limit_failed",
      error && error.message ? error.message : String(error)
    );
    // Fail open for limiter outages; D1-backed throttles still apply.
    return true;
  }
}

function rateLimitedResponse() {
  return json(
    { error: "Too many attempts. Please wait and try again.", code: "rate_limited" },
    429,
    { "Retry-After": "60" }
  );
}

async function checkIpRateLimit(db, request, route, nowMs, limit, windowMs) {
  const ip = await clientIp(request);
  const result = await hitThrottle(db, `ip:${route}:${ip}`, windowMs, nowMs);
  return result.count <= limit;
}

async function reserveGlobalEmailBudget(db, nowMs, dailyBudget) {
  if (dailyBudget <= 0) return false;
  const keyHash = await sha256Hex("global:email-budget");
  const windowStart = windowStartIso(nowMs, DAY_MS);
  const nowIso = new Date(nowMs).toISOString();
  // Atomic conditional UPSERT: only increments while below the cap, so
  // concurrent requests cannot overshoot the daily send budget.
  const row = await db
    .prepare(
      `INSERT INTO auth_throttle (key_hash, window_start, count, updated_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(key_hash) DO UPDATE SET
         count = CASE
           WHEN auth_throttle.window_start = excluded.window_start
             THEN auth_throttle.count + 1
           ELSE 1
         END,
         window_start = excluded.window_start,
         updated_at = excluded.updated_at
       WHERE auth_throttle.window_start <> excluded.window_start
          OR auth_throttle.count < ?
       RETURNING count`
    )
    .bind(keyHash, windowStart, nowIso, dailyBudget)
    .first();
  return Boolean(row);
}

async function reserveEmailSend(db, emailNormalized, nowMs, env) {
  const configured = Number(env && env.EMAIL_DAILY_BUDGET);
  const dailyBudget =
    Number.isFinite(configured) && configured >= 0
      ? Math.floor(configured)
      : DEFAULT_EMAIL_DAILY_BUDGET;
  if (dailyBudget <= 0) return { ok: false, reason: "budget" };

  const perEmail = await hitThrottle(
    db,
    `email-send:${emailNormalized}`,
    HOUR_MS,
    nowMs
  );
  if (perEmail.count > 3) {
    return { ok: false, reason: "throttled" };
  }

  const reserved = await reserveGlobalEmailBudget(db, nowMs, dailyBudget);
  if (!reserved) return { ok: false, reason: "budget" };
  return { ok: true };
}

function emailLimitResponse(reason) {
  if (reason === "budget") {
    return json(
      {
        error: "Too many emails requested today. Please try again later.",
        code: "email_budget",
      },
      429
    );
  }
  return json(
    {
      error: "Please wait a bit before requesting another email.",
      code: "email_throttled",
    },
    429
  );
}

// ---------------------------------------------------------------------------
// Cloudflare Turnstile

async function verifyTurnstile(request, env, token) {
  const secret = env && env.TURNSTILE_SECRET_KEY;
  // In local development without a secret configured, do not block forms.
  if (!secret) return { ok: true };
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) {
    return { ok: false, missing: true };
  }
  const form = new URLSearchParams();
  form.set("secret", secret);
  form.set("response", token);
  const ip = request.headers.get("CF-Connecting-IP");
  if (ip) form.set("remoteip", ip);
  try {
    const response = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form,
      }
    );
    if (!response.ok) return { ok: false, missing: false };
    const data = await response.json();
    return { ok: Boolean(data && data.success), missing: false };
  } catch {
    return { ok: false, missing: false };
  }
}

function turnstileFailure(requiredCode = "turnstile_required") {
  const missing = requiredCode === "turnstile_required";
  return json(
    {
      error: missing
        ? "Please complete the security check and try again."
        : "Security check failed. Please try again.",
      code: requiredCode,
      turnstile_required: true,
    },
    400
  );
}

// ---------------------------------------------------------------------------
// Cleanup

async function cleanupExpiredAuth(db, nowMs) {
  const nowIso = new Date(nowMs).toISOString();
  const staleUnverified = new Date(nowMs - 7 * DAY_MS).toISOString();
  try {
    await db
      .prepare("DELETE FROM sessions WHERE expires_at <= ?")
      .bind(nowIso)
      .run();
    await db
      .prepare(
        "DELETE FROM email_verifications WHERE expires_at <= ? OR used_at IS NOT NULL"
      )
      .bind(nowIso)
      .run();
    await db
      .prepare(
        "DELETE FROM password_resets WHERE expires_at <= ? OR used_at IS NOT NULL"
      )
      .bind(nowIso)
      .run();
    await db
      .prepare(
        "DELETE FROM users WHERE email_verified_at IS NULL AND created_at < ?"
      )
      .bind(staleUnverified)
      .run();
    await db
      .prepare("DELETE FROM auth_throttle WHERE updated_at < ?")
      .bind(new Date(nowMs - 2 * DAY_MS).toISOString())
      .run();
  } catch (error) {
    console.error(
      "auth_cleanup_failed",
      error && error.message ? error.message : String(error)
    );
  }
}

// ---------------------------------------------------------------------------
// Route handlers

async function handleRegister(request, env, url, nowMs) {
  const db = env.AUTH_DB;
  const parsed = await readJsonBody(request, 8 * 1024);
  if (parsed.response) return parsed.response;
  const payload = parsed.payload;

  const emailError = validateEmail(payload.email);
  if (emailError) return json({ error: emailError, code: "invalid_email" }, 400);
  const usernameError = validateUsername(payload.username);
  if (usernameError) {
    return json({ error: usernameError, code: "invalid_username" }, 400);
  }
  const passwordError = validatePassword(payload.password);
  if (passwordError) {
    return json({ error: passwordError, code: "invalid_password" }, 400);
  }

  const turnstile = await verifyTurnstile(
    request,
    env,
    payload.turnstile_token
  );
  if (!turnstile.ok) {
    return turnstileFailure(turnstile.missing ? "turnstile_required" : "turnstile_failed");
  }

  if (!(await checkIpRateLimit(db, request, "register", nowMs, 20, 10 * MINUTE_MS))) {
    return json(
      { error: "Too many attempts. Please wait and try again.", code: "rate_limited" },
      429
    );
  }

  const email = payload.email.trim();
  const emailNormalized = normalizeEmail(email);
  const username = payload.username.trim();
  const usernameNormalized = normalizeUsername(username);

  const existingEmail = await db
    .prepare("SELECT id FROM users WHERE email_normalized = ?")
    .bind(emailNormalized)
    .first();
  if (existingEmail) {
    return json(
      { error: "That email is already registered.", code: "email_taken" },
      409
    );
  }
  const existingUsername = await db
    .prepare("SELECT id FROM users WHERE username_normalized = ?")
    .bind(usernameNormalized)
    .first();
  if (existingUsername) {
    return json(
      { error: "That username is already taken.", code: "username_taken" },
      409
    );
  }

  const reserved = await reserveEmailSend(db, emailNormalized, nowMs, env);
  if (!reserved.ok) return emailLimitResponse(reserved.reason);

  const password = await hashPassword(payload.password);
  const userId = crypto.randomUUID();
  const nowIso = new Date(nowMs).toISOString();

  try {
    await db
      .prepare(
        `INSERT INTO users
           (id, email, email_normalized, username, username_normalized,
            password_hash, password_salt, password_iterations,
            email_verified_at, preferences, preferences_updated_at,
            created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, '{}', NULL, ?, ?)`
      )
      .bind(
        userId,
        email,
        emailNormalized,
        username,
        usernameNormalized,
        password.hash,
        password.salt,
        password.iterations,
        nowIso,
        nowIso
      )
      .run();
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    if (message.includes("email_normalized")) {
      return json(
        { error: "That email is already registered.", code: "email_taken" },
        409
      );
    }
    if (message.includes("username_normalized")) {
      return json(
        { error: "That username is already taken.", code: "username_taken" },
        409
      );
    }
    throw error;
  }

  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  await db
    .prepare(
      `INSERT INTO email_verifications
         (id, user_id, token_hash, expires_at, used_at, created_at)
       VALUES (?, ?, ?, ?, NULL, ?)`
    )
    .bind(
      crypto.randomUUID(),
      userId,
      tokenHash,
      new Date(nowMs + VERIFY_TTL_MS).toISOString(),
      nowIso
    )
    .run();

  const link = `${appUrl(env, url)}/#verify=${token}`;
  let sent;
  try {
    sent = await sendVerificationEmail(
      { to: email, username, link },
      env
    );
  } catch (error) {
    console.error(
      "verification_email_failed",
      error && error.message ? error.message : String(error)
    );
    return json(
      {
        error:
          "Your account was created, but we couldn't send the verification email. Please try resending it in a moment.",
        code: "email_send_failed",
      },
      502
    );
  }

  await cleanupExpiredAuth(db, nowMs);
  return json(
    {
      ok: true,
      email_sent: Boolean(sent && sent.sent),
      message: "Check your email to verify your account.",
    },
    201
  );
}

async function handleVerify(request, env, nowMs) {
  const db = env.AUTH_DB;
  const parsed = await readJsonBody(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const token = parsed.payload.token;
  if (typeof token !== "string" || !token || token.length > 256) {
    return json(
      { error: "This verification link is invalid or has expired.", code: "invalid_token" },
      400
    );
  }
  const tokenHash = await sha256Hex(token);
  const nowIso = new Date(nowMs).toISOString();
  // Atomic single-use claim; concurrent verify calls cannot both succeed.
  const claim = await db
    .prepare(
      `UPDATE email_verifications
          SET used_at = ?
        WHERE token_hash = ?
          AND used_at IS NULL
          AND expires_at > ?
          AND EXISTS (
            SELECT 1 FROM users u
             WHERE u.id = email_verifications.user_id
               AND u.email_verified_at IS NULL
          )
        RETURNING id, user_id`
    )
    .bind(nowIso, tokenHash, nowIso)
    .first();
  if (!claim) {
    return json(
      { error: "This verification link is invalid or has expired.", code: "invalid_token" },
      400
    );
  }

  await db.batch([
    db
      .prepare(
        "UPDATE email_verifications SET used_at = ? WHERE user_id = ? AND used_at IS NULL"
      )
      .bind(nowIso, claim.user_id),
    db
      .prepare(
        "UPDATE users SET email_verified_at = ?, updated_at = ? WHERE id = ? AND email_verified_at IS NULL"
      )
      .bind(nowIso, nowIso, claim.user_id),
  ]);

  return json({ ok: true, message: "Email verified. You can log in now." });
}

async function handleResendVerification(request, env, url, nowMs) {
  const db = env.AUTH_DB;
  const parsed = await readJsonBody(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const payload = parsed.payload;

  const emailError = validateEmail(payload.email);
  if (emailError) return json({ error: emailError, code: "invalid_email" }, 400);

  const turnstile = await verifyTurnstile(
    request,
    env,
    payload.turnstile_token
  );
  if (!turnstile.ok) {
    return turnstileFailure(turnstile.missing ? "turnstile_required" : "turnstile_failed");
  }

  if (
    !(await checkIpRateLimit(
      db,
      request,
      "resend-verification",
      nowMs,
      20,
      10 * MINUTE_MS
    ))
  ) {
    return json(
      { error: "Too many attempts. Please wait and try again.", code: "rate_limited" },
      429
    );
  }

  const emailNormalized = normalizeEmail(payload.email);
  const emailAttempt = await hitThrottle(
    db,
    `resend-request:${emailNormalized}`,
    HOUR_MS,
    nowMs
  );
  if (emailAttempt.count > 3) return emailLimitResponse("throttled");
  const user = await db
    .prepare(
      "SELECT id, email, username, email_verified_at FROM users WHERE email_normalized = ?"
    )
    .bind(emailNormalized)
    .first();
  // Always return the same response so this endpoint doesn't reveal accounts.
  if (!user || user.email_verified_at) {
    return json({
      ok: true,
      message: "If that account still needs verification, a new email is on its way.",
    });
  }

  const reserved = await reserveEmailSend(db, emailNormalized, nowMs, env);
  if (!reserved.ok) return emailLimitResponse(reserved.reason);

  const nowIso = new Date(nowMs).toISOString();
  await db
    .prepare(
      "UPDATE email_verifications SET used_at = ? WHERE user_id = ? AND used_at IS NULL"
    )
    .bind(nowIso, user.id)
    .run();
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  await db
    .prepare(
      `INSERT INTO email_verifications
         (id, user_id, token_hash, expires_at, used_at, created_at)
       VALUES (?, ?, ?, ?, NULL, ?)`
    )
    .bind(
      crypto.randomUUID(),
      user.id,
      tokenHash,
      new Date(nowMs + VERIFY_TTL_MS).toISOString(),
      nowIso
    )
    .run();

  const link = `${appUrl(env, url)}/#verify=${token}`;
  try {
    await sendVerificationEmail(
      { to: user.email, username: user.username, link },
      env
    );
  } catch (error) {
    console.error(
      "verification_email_failed",
      error && error.message ? error.message : String(error)
    );
    return json(
      {
        error: "We couldn't send the email right now. Please try again in a moment.",
        code: "email_send_failed",
      },
      502
    );
  }

  return json({
    ok: true,
    message: "If that account still needs verification, a new email is on its way.",
  });
}

async function handleLogin(request, env, url, nowMs) {
  const db = env.AUTH_DB;
  const parsed = await readJsonBody(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const payload = parsed.payload;

  if (
    typeof payload.email !== "string" ||
    typeof payload.password !== "string" ||
    payload.email.length > 254 ||
    payload.password.length > 200
  ) {
    return json({ error: "Incorrect email or password.", code: "invalid_credentials" }, 401);
  }

  const turnstile = await verifyTurnstile(
    request,
    env,
    payload.turnstile_token
  );
  if (!turnstile.ok) {
    return turnstileFailure(
      turnstile.missing ? "turnstile_required" : "turnstile_failed"
    );
  }

  if (
    !(await checkIpRateLimit(db, request, "login", nowMs, 120, 15 * MINUTE_MS))
  ) {
    return json(
      { error: "Too many login attempts. Please wait and try again.", code: "too_many_attempts" },
      429
    );
  }

  const ip = await clientIp(request);
  const emailNormalized = normalizeEmail(payload.email);
  const failKey = `login-fail:${ip}:${emailNormalized}`;
  const emailFailKey = `login-fail-email:${emailNormalized}`;
  const failures = await peekThrottle(db, failKey, 15 * MINUTE_MS, nowMs);
  const emailFailures = await peekThrottle(
    db,
    emailFailKey,
    15 * MINUTE_MS,
    nowMs
  );
  if (failures >= 10 || emailFailures >= 10) {
    return json(
      { error: "Too many login attempts. Please wait and try again.", code: "too_many_attempts" },
      429
    );
  }

  const user = await db
    .prepare("SELECT * FROM users WHERE email_normalized = ?")
    .bind(emailNormalized)
    .first();
  const passwordOk = user
    ? await verifyPassword(payload.password, user)
    : false;

  if (!user || !passwordOk) {
    await hitThrottle(db, failKey, 15 * MINUTE_MS, nowMs);
    await hitThrottle(db, emailFailKey, 15 * MINUTE_MS, nowMs);
    return json(
      { error: "Incorrect email or password.", code: "invalid_credentials" },
      401
    );
  }

  if (!user.email_verified_at) {
    return json(
      {
        error: "Please verify your email before logging in.",
        code: "email_unverified",
        can_resend: true,
      },
      403
    );
  }

  await clearThrottle(db, failKey);
  await clearThrottle(db, emailFailKey);
  const setCookie = await createSession(db, user.id, nowMs, url);
  return json(
    {
      ok: true,
      user: serializeUser(user),
      preferences: parsePreferences(user.preferences),
      preferences_updated_at: user.preferences_updated_at || null,
    },
    200,
    { "Set-Cookie": setCookie }
  );
}

async function handleLogout(request, env, url) {
  const db = env.AUTH_DB;
  const cookies = parseCookies(request.headers.get("cookie"));
  const tokens = new Set();
  for (const name of [SESSION_COOKIE_HOST, SESSION_COOKIE]) {
    const token = cookies[name];
    if (token && token.length <= 256) tokens.add(token);
  }
  for (const token of tokens) {
    const tokenHash = await sha256Hex(token);
    await db
      .prepare("DELETE FROM sessions WHERE token_hash = ?")
      .bind(tokenHash)
      .run();
  }
  return json(
    { ok: true },
    200,
    { "Set-Cookie": clearSessionCookies(url) }
  );
}

async function handleMe(request, env, nowMs) {
  const user = await getSessionUser(request, env, nowMs);
  if (!user) return json({ error: "Not signed in." }, 401);
  return json({
    user: serializeUser(user),
    preferences: parsePreferences(user.preferences),
    preferences_updated_at: user.preferences_updated_at || null,
  });
}

async function handleForgotPassword(request, env, url, nowMs) {
  const db = env.AUTH_DB;
  const parsed = await readJsonBody(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const payload = parsed.payload;

  const emailError = validateEmail(payload.email);
  if (emailError) return json({ error: emailError, code: "invalid_email" }, 400);

  const turnstile = await verifyTurnstile(
    request,
    env,
    payload.turnstile_token
  );
  if (!turnstile.ok) {
    return turnstileFailure(turnstile.missing ? "turnstile_required" : "turnstile_failed");
  }

  if (
    !(await checkIpRateLimit(
      db,
      request,
      "forgot-password",
      nowMs,
      20,
      10 * MINUTE_MS
    ))
  ) {
    return json(
      { error: "Too many attempts. Please wait and try again.", code: "rate_limited" },
      429
    );
  }

  const emailNormalized = normalizeEmail(payload.email);
  const emailAttempt = await hitThrottle(
    db,
    `forgot-request:${emailNormalized}`,
    HOUR_MS,
    nowMs
  );
  if (emailAttempt.count > 3) return emailLimitResponse("throttled");
  const user = await db
    .prepare("SELECT id, email, username FROM users WHERE email_normalized = ?")
    .bind(emailNormalized)
    .first();
  const genericMessage =
    "If an account exists for that email, we sent a password reset link.";
  if (!user) {
    return json({ ok: true, message: genericMessage });
  }

  const reserved = await reserveEmailSend(db, emailNormalized, nowMs, env);
  if (!reserved.ok) return emailLimitResponse(reserved.reason);

  const nowIso = new Date(nowMs).toISOString();
  await db
    .prepare(
      "UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL"
    )
    .bind(nowIso, user.id)
    .run();
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  await db
    .prepare(
      `INSERT INTO password_resets
         (id, user_id, token_hash, expires_at, used_at, created_at)
       VALUES (?, ?, ?, ?, NULL, ?)`
    )
    .bind(
      crypto.randomUUID(),
      user.id,
      tokenHash,
      new Date(nowMs + RESET_TTL_MS).toISOString(),
      nowIso
    )
    .run();

  const link = `${appUrl(env, url)}/#reset=${token}`;
  try {
    await sendPasswordResetEmail(
      { to: user.email, username: user.username, link },
      env
    );
  } catch (error) {
    console.error(
      "password_reset_email_failed",
      error && error.message ? error.message : String(error)
    );
    return json(
      {
        error: "We couldn't send the email right now. Please try again in a moment.",
        code: "email_send_failed",
      },
      502
    );
  }

  return json({ ok: true, message: genericMessage });
}

async function handleResetPassword(request, env, nowMs) {
  const db = env.AUTH_DB;
  const parsed = await readJsonBody(request, 4 * 1024);
  if (parsed.response) return parsed.response;
  const payload = parsed.payload;

  if (typeof payload.token !== "string" || !payload.token || payload.token.length > 256) {
    return json(
      { error: "This reset link is invalid or has expired.", code: "invalid_token" },
      400
    );
  }
  const passwordError = validatePassword(payload.password);
  if (passwordError) {
    return json({ error: passwordError, code: "invalid_password" }, 400);
  }

  const turnstile = await verifyTurnstile(
    request,
    env,
    payload.turnstile_token
  );
  if (!turnstile.ok) {
    return turnstileFailure(turnstile.missing ? "turnstile_required" : "turnstile_failed");
  }

  if (
    !(await checkIpRateLimit(
      db,
      request,
      "reset-password",
      nowMs,
      20,
      10 * MINUTE_MS
    ))
  ) {
    return json(
      { error: "Too many attempts. Please wait and try again.", code: "rate_limited" },
      429
    );
  }

  const tokenHash = await sha256Hex(payload.token);
  const nowIso = new Date(nowMs).toISOString();
  const row = await db
    .prepare(
      `SELECT id, user_id, expires_at, used_at
         FROM password_resets
        WHERE token_hash = ?`
    )
    .bind(tokenHash)
    .first();
  if (!row || row.used_at || row.expires_at <= nowIso) {
    return json(
      { error: "This reset link is invalid or has expired.", code: "invalid_token" },
      400
    );
  }

  const password = await hashPassword(payload.password);
  const claim = await db
    .prepare(
      `UPDATE password_resets
          SET used_at = ?
        WHERE token_hash = ?
          AND used_at IS NULL
          AND expires_at > ?
        RETURNING id, user_id`
    )
    .bind(nowIso, tokenHash, nowIso)
    .first();
  if (!claim) {
    return json(
      { error: "This reset link is invalid or has expired.", code: "invalid_token" },
      400
    );
  }

  await db.batch([
    db
      .prepare(
        `UPDATE users
            SET password_hash = ?, password_salt = ?, password_iterations = ?,
                updated_at = ?
          WHERE id = ?`
      )
      .bind(
        password.hash,
        password.salt,
        password.iterations,
        nowIso,
        claim.user_id
      ),
    db
      .prepare(
        "UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL"
      )
      .bind(nowIso, claim.user_id),
    db
      .prepare("DELETE FROM sessions WHERE user_id = ?")
      .bind(claim.user_id),
  ]);

  return json({
    ok: true,
    message: "Password updated. You can log in with your new password.",
  });
}

export async function handleAuthRequest(request, env, url) {
  const path = url.pathname;
  const db = env && env.AUTH_DB;
  const nowMs = Date.now();

  if (path === "/api/auth/me") {
    if (request.method !== "GET") {
      return json({ error: "Method not allowed." }, 405, { Allow: "GET" });
    }
    if (!(await allowAuthRequest(request, env, "me"))) {
      return rateLimitedResponse();
    }
    if (!db) return json({ error: "Accounts are unavailable right now." }, 503);
    return handleMe(request, env, nowMs);
  }

  const postRoutes = new Set([
    "/api/auth/register",
    "/api/auth/verify",
    "/api/auth/resend-verification",
    "/api/auth/login",
    "/api/auth/logout",
    "/api/auth/forgot-password",
    "/api/auth/reset-password",
  ]);
  if (!postRoutes.has(path)) return json({ error: "Not found." }, 404);
  if (request.method !== "POST") {
    return json({ error: "Method not allowed." }, 405, { Allow: "POST" });
  }
  if (!originAllowed(request, url)) {
    return json({ error: "Forbidden." }, 403);
  }
  if (!(await allowAuthRequest(request, env, path))) {
    return rateLimitedResponse();
  }
  if (!db) return json({ error: "Accounts are unavailable right now." }, 503);

  try {
    switch (path) {
      case "/api/auth/register":
        return await handleRegister(request, env, url, nowMs);
      case "/api/auth/verify":
        return await handleVerify(request, env, nowMs);
      case "/api/auth/resend-verification":
        return await handleResendVerification(request, env, url, nowMs);
      case "/api/auth/login":
        return await handleLogin(request, env, url, nowMs);
      case "/api/auth/logout":
        return await handleLogout(request, env, url);
      case "/api/auth/forgot-password":
        return await handleForgotPassword(request, env, url, nowMs);
      case "/api/auth/reset-password":
        return await handleResetPassword(request, env, nowMs);
      default:
        return json({ error: "Not found." }, 404);
    }
  } catch (error) {
    console.error(
      "auth_request_failed",
      error && error.message ? error.message : String(error)
    );
    return json(
      { error: "Something went wrong. Please try again.", code: "server_error" },
      500
    );
  }
}

export default {
  handleAuthRequest,
};
