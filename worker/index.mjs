// Worker entry point. Keep this module limited to the default export: the
// Workers runtime treats every named export as an entrypoint.
import { handleRequest } from "./events.mjs";

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
};
