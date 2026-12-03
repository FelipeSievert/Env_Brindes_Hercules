import type { SupabaseClient } from "npm:@supabase/supabase-js@2.115.0";

export type GmailAdminDeps = {
  admin: SupabaseClient;
  env: (name: string) => string | undefined;
  fetcher?: typeof fetch;
  headers?: HeadersInit;
};

export function gmailAdminReply(payload: Record<string, unknown>, status = 200, headers?: HeadersInit) {
  const result = new Headers(headers);
  result.set("Content-Type", "application/json; charset=utf-8");
  result.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(payload), { status, headers: result });
}

export async function isGmailAdmin(admin: SupabaseClient, id: string): Promise<boolean> {
  const { data, error } = await admin.from("app_users").select("role, status").eq("id", id).maybeSingle();
  if (error) throw new Error("admin_lookup_failed");
  return data?.status === "active" && (data.role === "master" || data.role === "admin");
}

export async function gmailAdminActor(req: Request, admin: SupabaseClient) {
  const token = /^Bearer (\S+)$/i.exec(req.headers.get("Authorization") ?? "")?.[1];
  if (!token) return { status: 401 } as const;
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) return { status: 401 } as const;
  if (!await isGmailAdmin(admin, data.user.id)) return { status: 403 } as const;
  return { status: 200, id: data.user.id } as const;
}

export function gmailAdminDenied(status: 401 | 403, headers?: HeadersInit) {
  return gmailAdminReply({ error: status === 401 ? "Sessão inválida." : "Acesso administrativo necessário." }, status, headers);
}
