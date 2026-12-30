// Small HTTP helpers shared by the account and progress endpoints.

export const API_SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
};

export function json(data, status = 200, headers = {}) {
  const responseHeaders = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...API_SECURITY_HEADERS,
  });
  for (const [name, value] of Object.entries(headers)) {
    if (Array.isArray(value)) {
      for (const item of value) responseHeaders.append(name, item);
    } else if (value !== undefined) {
      responseHeaders.set(name, value);
    }
  }
  return new Response(JSON.stringify(data), {
    status,
    headers: responseHeaders,
  });
}

export function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function originAllowed(request, url) {
  const origin = request.headers.get("origin");
  return !origin || origin === url.origin;
}

// Reads a JSON request body with a hard byte limit. Returns
// `{ response }` when parsing failed, otherwise `{ payload }`.
export async function readJsonBody(request, maxBytes = 16 * 1024) {
  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  if (!contentType.startsWith("application/json")) {
    return { response: json({ error: "Unsupported media type." }, 415) };
  }

  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return { response: json({ error: "Request is too large." }, 413) };
  }

  let text;
  try {
    text = await request.text();
  } catch {
    return { response: json({ error: "Could not read request." }, 400) };
  }

  if (new TextEncoder().encode(text).length > maxBytes) {
    return { response: json({ error: "Request is too large." }, 413) };
  }

  let payload;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    return { response: json({ error: "Invalid JSON." }, 400) };
  }

  if (!isObject(payload)) {
    return { response: json({ error: "Invalid request body." }, 400) };
  }
  return { payload };
}
