// Worker API router. Analytics stays independent and fail-open; account and
// progress routes are handled by their own modules.

import { handleRequest as handleEventsRequest } from "./events.mjs";
import { handleAuthRequest } from "./auth.mjs";
import { handleProgressRequest } from "./progress.mjs";
import { json } from "./http.mjs";

// API responses carry no-store plus the same hardening headers as static assets.

export async function handleAppRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/api/events") {
    return handleEventsRequest(request, env);
  }
  if (path === "/api/config") {
    if (request.method !== "GET") {
      return json({ error: "Method not allowed." }, 405, { Allow: "GET" });
    }
    return json({
      turnstile_site_key:
        (env && env.TURNSTILE_SITE_KEY) || null,
    });
  }
  if (path.startsWith("/api/auth/")) {
    return handleAuthRequest(request, env, url);
  }
  if (path === "/api/progress") {
    return handleProgressRequest(request, env, url);
  }
  return json({ error: "Not found." }, 404);
}

export default {
  fetch(request, env) {
    return handleAppRequest(request, env);
  },
};
