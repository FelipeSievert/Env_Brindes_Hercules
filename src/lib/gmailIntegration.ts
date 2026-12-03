import { FunctionsHttpError } from "@supabase/supabase-js";
import { supabase } from "./supabase";

export type GmailStatus = "connected" | "reauthorization_required" | "temporary_error" | "configuration_error" | "disconnected";
export type GmailOAuthOutcome = "connected" | "error";

export interface GmailDiagnostics {
  status: GmailStatus;
  sender: string | null;
  lastCheckedAt: string | null;
  lastRefreshAt: string | null;
  lastSentAt: string | null;
  lastErrorCode: string | null;
  nextAttemptAt: string | null;
  counts: { pending: number; error: number; uncertain: number };
}

export interface GmailPendingItem {
  id: string;
  kind: "tracking" | "reminder";
  status: string;
  attempts: number;
  nextAttemptAt: string | null;
  lastErrorCode: string | null;
}

interface ActionResponses {
  status: GmailDiagnostics;
  verify: GmailDiagnostics;
  pending: { items: GmailPendingItem[] };
  "reprocess-preview": { count: number; confirmation: string | null };
  reprocess: { attempted: number; sent: number };
}

type Action = keyof ActionResponses;

async function invokeGmail<T>(name: string, body: object): Promise<T> {
  const { data, error } = await supabase.functions.invoke<T>(name, { body });
  if (error instanceof FunctionsHttpError) {
    const { status } = error.context as Response;
    if (status === 401) throw new Error("Sua sessão expirou. Entre novamente para gerenciar o Gmail.");
    if (status === 403) throw new Error("Sua conta não tem permissão para gerenciar o Gmail.");
    if (status === 409) throw new Error("A integração ou as pendências mudaram. Consulte o estado atual e revise a operação.");
    if (status === 429) throw new Error("Muitas solicitações. Aguarde antes de tentar novamente.");
  }
  if (error || !data) throw new Error("Não foi possível concluir a solicitação ao serviço Gmail.");
  return data;
}

export function callGmailAdmin<A extends Action>(
  action: A,
  ...params: A extends "reprocess" ? [confirmation: string] : []
): Promise<ActionResponses[A]> {
  return invokeGmail("gmail-integration-admin", { action, confirmation: params[0] });
}

export async function startGmailOAuth(): Promise<URL> {
  const { url } = await invokeGmail<{ url: string }>("gmail-oauth-start", {});
  const destination = URL.canParse(url) ? new URL(url) : null;
  if (destination?.origin !== "https://accounts.google.com" || destination.pathname !== "/o/oauth2/v2/auth" ||
      destination.username || destination.password) {
    throw new Error("O endereço de autorização do Gmail é inválido.");
  }
  return destination;
}
