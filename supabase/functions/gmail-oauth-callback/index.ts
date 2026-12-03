import { gmailEdgeDependencies } from "../_shared/gmail-admin-edge.ts";
import { gmailAdminReply } from "../_shared/gmail-admin-auth.ts";
import { handleOAuthCallback } from "./handler.ts";

Deno.serve((req) => {
  const deps = gmailEdgeDependencies();
  return deps ? handleOAuthCallback(req, deps) : gmailAdminReply({ error: "Backend Gmail indisponível." }, 503, { "Referrer-Policy": "no-referrer" });
});
