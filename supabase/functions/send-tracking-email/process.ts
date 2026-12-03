import type { SupabaseClient } from "npm:@supabase/supabase-js@2.115.0";
import { refreshGmailAccess, sendGmailMessage } from "../_shared/gmail.ts";
import { buildDeclarationPdf } from "./declaration-pdf.ts";
import { renderTrackingMessage } from "./message.ts";
import { buildMessage } from "./mime.ts";

type TrackingResult = { status: string; error?: string; code?: string; confirmedNow?: boolean };
type Finish = {
  status: "pendente" | "enviado" | "erro" | "incerto";
  code: string | null;
  message: string | null;
  retryAfter?: string | null;
  providerId?: string | null;
};

const waitForAdmin = "O aviso continua pendente. Consulte a integração Gmail com um administrador.";
const timing = "O aviso continua pendente. Aguarde a próxima tentativa elegível.";
const unconfirmed = "O Gmail não confirmou o resultado deste envio. Confira o histórico antes de qualquer ação.";

async function claimInitialTracking(admin: SupabaseClient, id: string) {
  const claimId = crypto.randomUUID();
  const reserved = await admin.from("rastreio_emails").update({
    status: "enviando",
    gmail_claim_id: claimId,
    gmail_claim_until: new Date(Date.now() + 180_000).toISOString(),
  }).eq("id", id).eq("status", "pendente").eq("gmail_attempts", 0)
    .is("erro", null).is("gmail_error_code", null).is("gmail_claim_id", null)
    .is("gmail_claim_until", null).is("gmail_dispatch_started_at", null)
    .is("gmail_retry_after", null).is("gmail_message_id", null).select("*").maybeSingle();
  if (reserved.error) return reserved;
  if (reserved.data) return { data: { ...reserved.data, status: "claimed", claim_id: claimId }, error: null };

  const current = await admin.from("rastreio_emails").select("status,erro,gmail_error_code").eq("id", id).maybeSingle();
  if (current.error) return current;
  return { data: current.data
    ? { status: current.data.status, error_code: current.data.gmail_error_code ?? undefined, message: current.data.erro }
    : { status: "not_found" }, error: null };
}

export async function processTrackingEmail(
  admin: SupabaseClient,
  id: string,
  { initialOnly = false } = {},
): Promise<TrackingResult> {
  const { data: job, error: claimError } = initialOnly
    ? await claimInitialTracking(admin, id)
    : await admin.rpc("claim_gmail_tracking", { p_id: id });
  if (claimError || !job) return { status: "pendente", code: "claim_unavailable", error: "Não foi possível reservar o aviso." };
  if (job.status !== "claimed") {
    if (["reauthorization_required", "configuration_error", "disconnected"].includes(job.status)) {
      return { status: "pendente", code: job.error_code ?? job.status, error: waitForAdmin };
    }
    if (job.status === "temporary_error") return { status: "pendente", code: job.error_code, error: timing };
    return { status: job.status, code: job.error_code ?? undefined, error: job.message ?? undefined };
  }

  async function finish(outcome: Finish, dispatched = false): Promise<TrackingResult> {
    const { data, error } = await admin.rpc("finish_gmail_tracking", {
      p_id: id,
      p_claim_id: job.claim_id,
      p_status: outcome.status,
      p_error_code: outcome.code,
      p_message: outcome.message,
      p_retry_after: outcome.retryAfter ?? null,
      p_provider_id: outcome.providerId ?? null,
    });
    if (error || data !== true) {
      return dispatched
        ? { status: "incerto", code: "confirmation_unavailable", error: unconfirmed }
        : { status: "enviando", code: "claim_unavailable", error: timing };
    }
    const exhausted = outcome.status === "pendente" && (job.gmail_attempts + Number(dispatched)) >= 5;
    return { status: exhausted ? "erro" : outcome.status, code: outcome.code ?? undefined,
      error: outcome.message ?? undefined, confirmedNow: outcome.status === "enviado" || undefined };
  }

  const connection = await refreshGmailAccess(admin);
  if (connection.status !== "connected") {
    return finish({ status: "pendente", code: connection.code,
      message: connection.status === "temporary_error" ? timing : waitForAdmin, retryAfter: connection.retryAfter });
  }

  const { data: declaration, error: declarationError } = await admin.from("declaracoes")
    .select("*,destinatario:destinatarios(*),assinatura:declaration_signatures(image),itens:declaracao_itens(*,brinde:brindes(*))")
    .eq("id", job.declaracao_id).maybeSingle();
  if (declarationError) {
    return finish({ status: "erro", code: "declaration_unavailable", message: "Não foi possível carregar a declaração.", retryAfter: new Date().toISOString() });
  }
  if (!declaration || declaration.deleted_at || declaration.responsavel_email !== job.email ||
      declaration.codigo_rastreio !== job.codigo || ["cancelado", "devolvido"].includes(declaration.status)) {
    return finish({ status: "erro", code: "declaration_changed", message: "Dados da declaração mudaram. Revise o aviso antes de enviar." });
  }
  const { data: senderConfig, error: configError } = await admin.from("configuracoes").select("*").eq("id", 1).maybeSingle();
  if (configError || (!declaration.remetente_snapshot && !senderConfig)) {
    return finish({ status: "erro", code: "sender_config_unavailable", message: "Não foi possível carregar os dados do remetente para o PDF.", retryAfter: new Date().toISOString() });
  }
  const recipientName = String(declaration.destinatario_snapshot?.nome || declaration.destinatario?.nome || "").trim();
  if (!recipientName) {
    return finish({ status: "erro", code: "missing_recipient_name", message: "Nome do destinatário ausente na declaração." });
  }

  let raw: string;
  try {
    const bytes = await buildDeclarationPdf(declaration, senderConfig ?? {});
    const filename = "Declaracao_" + String(declaration.numero).replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 80) + ".pdf";
    const text = renderTrackingMessage(job.mensagem, job.codigo, declaration.numero, declaration.responsavel, recipientName);
    raw = buildMessage(connection.email, job.email, text, { filename, bytes }, job.email_copia ?? "");
  } catch {
    return finish({ status: "erro", code: "message_preparation_failed", message: "Não foi possível preparar a mensagem e o PDF da declaração." });
  }

  const marked = await admin.rpc("mark_gmail_tracking_sending", {
    p_id: id, p_claim_id: job.claim_id, p_token_generation: connection.generation,
  });
  if (marked.error || marked.data !== true) {
    return finish({ status: "pendente", code: "dispatch_deferred", message: timing, retryAfter: new Date().toISOString() });
  }

  const outcome = await sendGmailMessage(admin, connection, raw);
  return finish(outcome, true);
}
