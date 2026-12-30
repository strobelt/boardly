// Worker entry point. Keep this module limited to the default export: the
// Workers runtime treats every named export as an entrypoint.
import { handleAppRequest } from "./app.mjs";

export default {
  fetch(request, env) {
    return handleAppRequest(request, env);
  },
};
