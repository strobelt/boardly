// Web Crypto helpers for password hashing and opaque token generation.

export const PASSWORD_ITERATIONS = 100000;
const PASSWORD_KEY_BYTES = 32;
const SALT_BYTES = 16;

const encoder = new TextEncoder();

function toBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromBase64(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function toBase64Url(bytes) {
  return toBase64(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function bytesToHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function randomToken(byteLength = 32) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

export async function sha256Hex(value) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(String(value))
  );
  return bytesToHex(new Uint8Array(digest));
}

async function derivePassword(password, saltBytes, iterations) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: saltBytes,
      iterations,
      hash: "SHA-256",
    },
    key,
    PASSWORD_KEY_BYTES * 8
  );
  return toBase64(new Uint8Array(bits));
}

export async function hashPassword(password, iterations = PASSWORD_ITERATIONS) {
  const saltBytes = new Uint8Array(SALT_BYTES);
  crypto.getRandomValues(saltBytes);
  const hash = await derivePassword(password, saltBytes, iterations);
  return {
    hash,
    salt: toBase64(saltBytes),
    iterations,
  };
}

export function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function verifyPassword(password, user) {
  const iterations = Number(user.password_iterations) || PASSWORD_ITERATIONS;
  let saltBytes;
  try {
    saltBytes = fromBase64(user.password_salt);
  } catch {
    return false;
  }
  const hash = await derivePassword(password, saltBytes, iterations);
  return constantTimeEqual(hash, user.password_hash);
}
