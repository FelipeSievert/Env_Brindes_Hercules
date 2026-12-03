import { createClient } from "npm:@supabase/supabase-js@2.115.0";
import { corsHeaders } from "npm:@supabase/supabase-js@2.115.0/cors";
import { createCorsPolicy } from "../manage-users/cors.ts";
import { gmailAdminReply, type GmailAdminDeps } from "./gmail-admin-auth.ts";

const env = (name: string) => Deno.env.get(name);
const cors = createCorsPolicy(env("ALLOWED_ORIGINS") ?? "", env("APP_URL") ?? "", corsHeaders);

export function gmailEdgeDependencies(headers?: HeadersInit): GmailAdminDeps | null {
  const url = env("SUPABASE_URL");
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return null;
  try {
    const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    return { admin, env, headers };
  } catch {
    return null;
  }
}

export function serveGmailAdmin(handler: (req: Request, deps: GmailAdminDeps) => Promise<Response>) {
  Deno.serve((req) => {
    const origin = req.headers.get("Origin") ?? "";
    const headers = cors.headers(origin);
    if (!cors.isAllowed(origin)) return gmailAdminReply({ error: "Origem não autorizada." }, 403, headers);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
    const deps = gmailEdgeDependencies(headers);
    return deps ? handler(req, deps) : gmailAdminReply({ error: "Backend Gmail indisponível." }, 503, headers);
  });
}
