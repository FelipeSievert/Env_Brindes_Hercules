import { createClient } from "npm:@supabase/supabase-js@2.115.0";
import { corsHeaders } from "npm:@supabase/supabase-js@2.115.0/cors";
import { createCorsPolicy } from "../manage-users/cors.ts";
import { previewOrigins } from "../manage-users/preview-origins.ts";
import { processTrackingEmail } from "./process.ts";

export { buildMessage, encode } from "./mime.ts";

const cors = createCorsPolicy(
  [Deno.env.get("ALLOWED_ORIGINS") ?? "", ...previewOrigins].join(","),
  Deno.env.get("APP_URL") ?? "",
  corsHeaders,
);

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin") ?? "";
  const reply = (data: unknown, status = 200) => {
    const headers = cors.headers(origin);
    headers.set("Content-Type", "application/json");
    return new Response(JSON.stringify(data), { status, headers });
  };
  if (!cors.isAllowed(origin)) return reply({ error: "Origem não autorizada." }, 403);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors.headers(origin) });
  if (req.method !== "POST") return reply({ error: "Método não permitido." }, 405);

  const token = req.headers.get("Authorization")?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
  if (!token) return reply({ error: "Sessão inválida." }, 401);
  const input = await req.json().catch(() => null);
  const id = input?.id;
  if (typeof id !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) {
    return reply({ error: "Identificador inválido." }, 400);
  }

  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: auth, error: authError } = await admin.auth.getUser(token);
    if (authError || !auth.user) return reply({ error: "Sessão inválida." }, 401);
    const { data: actor } = await admin.from("app_users").select("status").eq("id", auth.user.id).maybeSingle();
    if (actor?.status !== "active") return reply({ error: "Conta sem acesso ativo." }, 403);

    const result = await processTrackingEmail(admin, id, { initialOnly: true });
    if (result.status === "not_found") return reply({ error: "Aviso não encontrado." }, 404);
    return reply(result);
  } catch {
    return reply({ error: "Não foi possível confirmar o processamento. Consulte o histórico." }, 503);
  }
});
