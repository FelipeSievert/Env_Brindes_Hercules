import { gmailAdminActor, gmailAdminDenied, gmailAdminReply, isGmailAdmin, type GmailAdminDeps } from "../_shared/gmail-admin-auth.ts";
import { createOAuthSecret, getGmailBinding, oauthBase64Url, oauthDigest, oauthStateHash, OAUTH_STATE_PATTERN } from "../_shared/gmail-oauth.ts";

const batchLimit = 5;
const batchWindowMs = 90_000;
const diagnosticLimit = 25;
const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const integrationStatuses = new Set(["connected", "reauthorization_required", "temporary_error", "configuration_error", "disconnected"]);
type Candidate = { kind: "tracking" | "reminder"; id: string };
type Verification = { status: string; code?: string; retryAfter?: string | null };
type AdminDeps = GmailAdminDeps & {
  verify(): Promise<Verification>;
  listReminders(limit: number): Promise<{ id: string }[]>;
  processCandidate(candidate: Candidate): Promise<{ status: string }>;
};

function stringOrNull(value: unknown) {
  return typeof value === "string" ? value : null;
}

function safeErrorCode(value: unknown) {
  return typeof value === "string" && /^[a-z][a-z0-9_]{0,79}$/.test(value) ? value : null;
}

function count(value: unknown) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : 0;
}

async function getSummary({ admin }: AdminDeps) {
  const { data, error } = await admin.rpc("gmail_integration_summary");
  if (error || !data || !integrationStatuses.has(data.status)) throw new Error("gmail_summary_unavailable");
  return data;
}

function summaryResponse(summary: Awaited<ReturnType<typeof getSummary>>, verification?: Verification) {
  return {
    status: verification && integrationStatuses.has(verification.status) ? verification.status : summary.status,
    sender: stringOrNull(summary.email),
    lastCheckedAt: stringOrNull(summary.last_checked_at),
    lastRefreshAt: stringOrNull(summary.last_successful_refresh_at),
    lastSentAt: stringOrNull(summary.last_confirmed_send_at),
    lastErrorCode: safeErrorCode(verification?.code ?? summary.last_error_code),
    nextAttemptAt: stringOrNull(verification?.retryAfter ?? summary.retry_after),
    counts: {
      pending: count(summary.pending_count) + count(summary.reminder_pending_count),
      error: count(summary.error_count) + count(summary.reminder_error_count),
      uncertain: count(summary.uncertain_count) + count(summary.reminder_uncertain_count),
    },
  };
}

async function listPending({ admin }: AdminDeps) {
  const fields = "id,gmail_attempts,gmail_retry_after,gmail_error_code,gmail_claim_until,gmail_dispatch_started_at";
  const [tracking, reminders] = await Promise.all([
    admin.from("rastreio_emails").select(`status,${fields}`).in("status", ["pendente", "enviando", "erro", "incerto"])
      .order("created_at", { ascending: false }).order("id").limit(diagnosticLimit),
    admin.from("notificacoes").select(`status_envio,gmail_delivery_managed,${fields}`).eq("tipo_notificacao", "lembrete_rastreio")
      .in("status_envio", ["pendente", "enviando", "erro_envio", "incerto"])
      .order("gmail_delivery_managed", { ascending: false })
      .order("created_at", { ascending: true }).order("id").limit(diagnosticLimit),
  ]);
  if (tracking.error || reminders.error) throw new Error("gmail_pending_unavailable");
  const now = Date.now();
  return [...(tracking.data ?? []).map((row) => ({ ...row, kind: "tracking", legacy: false })),
    ...(reminders.data ?? []).map((row) => ({ ...row, kind: "reminder", status: row.status_envio, legacy: !row.gmail_delivery_managed }))]
    .map((row) => {
      const legacyUncertain = row.legacy && ["pendente", "erro_envio"].includes(row.status);
      const elapsed = row.gmail_claim_until && Date.parse(row.gmail_claim_until) <= now;
      const interrupted = row.status === "enviando" && (Boolean(elapsed && row.gmail_dispatch_started_at) ||
        (row.kind === "tracking" && !row.gmail_claim_until));
      return {
        id: row.id,
        kind: row.kind,
        status: legacyUncertain || interrupted ? "incerto" : row.status === "erro_envio" ? "erro" : row.status,
        attempts: count(row.gmail_attempts),
        nextAttemptAt: legacyUncertain || interrupted ? null : stringOrNull(row.gmail_retry_after),
        lastErrorCode: legacyUncertain || interrupted ? "delivery_uncertain" : safeErrorCode(row.gmail_error_code),
      };
    });
}

function confirmationHash(nonce: string) {
  return oauthStateHash(`gmail-reprocess:${nonce}`);
}

async function createConfirmation(deps: AdminDeps, actorId: string) {
  const { admin } = deps;
  const summary = await getSummary(deps);
  if (summary.status !== "connected" || !summary.last_successful_refresh_at) return { count: 0, confirmation: "" };
  const binding = await getGmailBinding(deps);
  if (!binding || binding.status !== "connected") return { count: 0, confirmation: "" };

  const tracking = await admin.rpc("list_gmail_tracking_candidates", { p_limit: batchLimit });
  if (tracking.error || !Array.isArray(tracking.data)) throw new Error("gmail_candidates_unavailable");
  const candidates: Candidate[] = tracking.data.map(({ id }) => ({ kind: "tracking", id }));
  const remaining = batchLimit - candidates.length;
  if (remaining > 0) candidates.push(...(await deps.listReminders(remaining)).map(({ id }) => ({ kind: "reminder" as const, id })));
  if (candidates.length === 0) return { count: 0, confirmation: "" };
  if (candidates.length > batchLimit || candidates.some(({ id }) => !uuidPattern.test(id))) throw new Error("invalid_gmail_candidates");

  // Store a digest of the exact reviewed batch in the existing single-use state store.
  const payload = oauthBase64Url(new TextEncoder().encode(JSON.stringify(candidates)));
  const nonce = createOAuthSecret();
  const { data, error } = await admin.rpc("gmail_create_oauth_state", {
    p_state_hash: await confirmationHash(nonce),
    p_admin_id: actorId,
    p_code_verifier: oauthBase64Url(await oauthDigest(payload)),
    p_sender_email: binding.sender,
    p_token_generation: binding.generation,
  });
  if (error) throw error;
  return data === true ? { count: candidates.length, confirmation: `${nonce}.${payload}` } : null;
}

function decodeCandidates(payload: string): Candidate[] | null {
  if (!/^[A-Za-z0-9_-]{1,1024}$/.test(payload)) return null;
  try {
    const rows: unknown = JSON.parse(atob(payload.replaceAll("-", "+").replaceAll("_", "/")));
    if (!Array.isArray(rows) || rows.length === 0 || rows.length > batchLimit || rows.some((row) =>
      !row || !["tracking", "reminder"].includes(row.kind) || typeof row.id !== "string" || !uuidPattern.test(row.id))) return null;
    if (new Set(rows.map(({ kind, id }) => `${kind}:${id.toLowerCase()}`)).size !== rows.length) return null;
    return rows;
  } catch {
    return null;
  }
}

async function processConfirmation(deps: AdminDeps, actorId: string, confirmation: unknown) {
  if (typeof confirmation !== "string" || confirmation.length > 1100) return null;
  const [nonce, payload, extra] = confirmation.split(".");
  if (!OAUTH_STATE_PATTERN.test(nonce) || !payload || extra !== undefined) return null;
  const candidates = decodeCandidates(payload);
  if (!candidates) return null;

  const { data, error } = await deps.admin.rpc("gmail_consume_oauth_state", { p_state_hash: await confirmationHash(nonce) });
  if (error) throw error;
  const saved = Array.isArray(data) && data.length === 1 ? data[0] : null;
  if (!saved || saved.admin_id !== actorId || saved.code_verifier !== oauthBase64Url(await oauthDigest(payload))) return null;
  const summary = await getSummary(deps);
  if (summary.status !== "connected" || !summary.last_successful_refresh_at) return null;

  const deadline = Date.now() + batchWindowMs;
  let attempted = 0;
  let sent = 0;
  for (const candidate of candidates) {
    if (Date.now() >= deadline) break;
    const binding = await getGmailBinding(deps);
    if (!binding || binding.sender !== saved.sender_email || binding.generation !== Number(saved.token_generation) ||
        binding.status !== "connected" || !await isGmailAdmin(deps.admin, actorId)) {
      if (attempted === 0) return null;
      break;
    }
    const result = await deps.processCandidate(candidate);
    attempted++;
    if (result.status === "sent") sent++;
  }
  return { attempted, sent };
}

export async function handleGmailAdmin(req: Request, deps: AdminDeps): Promise<Response> {
  const { admin, headers } = deps;
  const reply = (value: Record<string, unknown>, status = 200) => gmailAdminReply(value, status, headers);
  if (req.method !== "POST") return reply({ error: "Método não permitido." }, 405);
  try {
    const actor = await gmailAdminActor(req, admin);
    if (actor.status !== 200) return gmailAdminDenied(actor.status, headers);
    const body = await req.json().catch(() => null);
    switch (body?.action) {
      case "status": return reply(summaryResponse(await getSummary(deps)));
      case "verify": {
        const verification = await deps.verify();
        return reply(summaryResponse(await getSummary(deps), verification));
      }
      case "pending": return reply({ items: await listPending(deps) });
      case "reprocess-preview": {
        const result = await createConfirmation(deps, actor.id);
        return result ? reply(result) : reply({ error: "A configuração do Gmail mudou. Confira as pendências novamente." }, 409);
      }
      case "reprocess": {
        const result = await processConfirmation(deps, actor.id, body.confirmation);
        return result ? reply(result) : reply({ error: "Confirmação inválida ou vencida. Confira as pendências novamente." }, 409);
      }
      default: return reply({ error: "Ação inválida." }, 400);
    }
  } catch {
    return reply({ error: "Não foi possível processar a solicitação do Gmail. Consulte a situação atual antes de tentar novamente." }, 503);
  }
}
