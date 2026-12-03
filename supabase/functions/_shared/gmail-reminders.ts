import type { SupabaseClient } from "npm:@supabase/supabase-js@2.115.0";
import { refreshGmailAccess, sendGmailMessage } from "./gmail.ts";

const REMINDER_TYPE = "lembrete_rastreio";
const MIN_DAYS = 2;
const PAGE_SIZE = 100;
const SEND_LIMIT = 5;

type Notification = {
  id: string;
  status_envio: string | null;
  created_at: string | null;
  gmail_delivery_managed: boolean;
  gmail_claim_until: string | null;
  gmail_dispatch_started_at: string | null;
  gmail_attempts: number;
  gmail_retry_after: string | null;
};

type Declaration = {
  id: string;
  numero: string;
  data: string | null;
  status: string | null;
  deleted_at: string | null;
  codigo_rastreio: string | null;
  lembrete_rastreio_enviado: boolean | null;
  destinatarios: { nome: string | null; cidade: string | null; uf: string | null } | null;
  notificacoes: Notification[];
};

type Result = {
  status: "sent" | "skipped" | "deferred" | "failed" | "uncertain";
  code?: string;
};

type Delivery = Awaited<ReturnType<typeof sendGmailMessage>>;
type Gmail = { refresh: typeof refreshGmailAccess; send: typeof sendGmailMessage };
const gmailProvider: Gmail = { refresh: refreshGmailAccess, send: sendGmailMessage };
const reminderColumns = `
  id, numero, data, status, deleted_at, codigo_rastreio, lembrete_rastreio_enviado,
  destinatarios(nome, cidade, uf),
  notificacoes(id, status_envio, created_at, gmail_delivery_managed, gmail_claim_until,
    gmail_dispatch_started_at, gmail_attempts, gmail_retry_after)
`;

function validEmail(email: string): boolean {
  return email.length <= 254 && /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email);
}

async function readSettings(admin: SupabaseClient) {
  const { data, error } = await admin.from("configuracoes")
    .select("lembretes_ativos,email_lembretes,email_destino").eq("id", 1).maybeSingle();
  if (error) throw new Error("reminder_settings_unavailable");
  const enabled = data?.lembretes_ativos === true;
  const email = data?.email_destino?.trim() ?? "";
  return { enabled, email: enabled && data?.email_lembretes === true && validEmail(email) ? email : null };
}

function brazilianToday(now: Date): number {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "numeric", day: "numeric",
  }).formatToParts(now);
  const datePart = (name: string) => Number(parts.find(({ type }) => type === name)?.value);
  return Date.UTC(datePart("year"), datePart("month") - 1, datePart("day"));
}

function declarationDay(value: string | null): { date: number; dayMonth: string } | null {
  const match = value?.trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) return null;
  const [, day, month, year] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() + 1 !== Number(month) ||
      date.getUTCDate() !== Number(day)) return null;
  return { date: date.getTime(), dayMonth: `${day}/${month}` };
}

function dueMessage(declaration: Declaration, today: number) {
  if (declaration.deleted_at || declaration.status !== "gerado" || declaration.codigo_rastreio?.trim() ||
      declaration.lembrete_rastreio_enviado) return null;
  const date = declarationDay(declaration.data);
  if (!date || today - date.date < MIN_DAYS * 86_400_000) return null;

  const name = declaration.destinatarios?.nome?.trim();
  const city = declaration.destinatarios?.cidade?.trim();
  const state = declaration.destinatarios?.uf?.trim();
  const external = Boolean(name && city && state);
  const text = external
    ? `Bom dia,\n\nQueria pedir o código de rastreio da ${name}, de ${city}/${state}, enviado no dia ${date.dayMonth}.\n\nPoderiam me encaminhar, por favor?\n\nObrigado!`
    : `A declaração ${declaration.numero} de ${date.dayMonth} ainda precisa do código de rastreio.`;
  return { text, external };
}

function currentNotification(history: Notification[]): Notification | null {
  return history.find(({ status_envio }) => status_envio !== "ignorado") ?? null;
}

function eligibility(history: Notification[], now: number) {
  if (history.some(({ status_envio }) => status_envio === "enviado")) return "already_sent";
  if (history.some((notice) => notice.status_envio === "incerto" ||
      (!notice.gmail_delivery_managed && notice.status_envio !== "ignorado"))) return "uncertain";
  const notice = currentNotification(history);
  if (!notice) return "new";

  if (notice.status_envio === "enviando") {
    if (notice.gmail_claim_until && Date.parse(notice.gmail_claim_until) > now) return "waiting";
    if (notice.gmail_dispatch_started_at) return "expired_dispatch";
  } else if (notice.status_envio !== "pendente" && notice.status_envio !== "erro_envio") {
    return "waiting";
  }
  if (notice.gmail_attempts >= 5 || (notice.status_envio === "erro_envio" && !notice.gmail_retry_after)) {
    return "failed";
  }
  if (notice.gmail_retry_after && Date.parse(notice.gmail_retry_after) > now) return "waiting";
  return "ready";
}

function declarations(admin: SupabaseClient) {
  return admin.from("declaracoes").select(reminderColumns)
    .eq("notificacoes.tipo_notificacao", REMINDER_TYPE)
    .order("created_at", { referencedTable: "notificacoes", ascending: false, nullsFirst: false })
    .order("id", { referencedTable: "notificacoes", ascending: true });
}

async function* scanDeclarations(admin: SupabaseClient) {
  let cursor = "";
  while (true) {
    const query = declarations(admin).eq("status", "gerado").is("deleted_at", null)
      .or("lembrete_rastreio_enviado.is.null,lembrete_rastreio_enviado.eq.false")
      .order("id").limit(PAGE_SIZE);
    if (cursor) query.gt("id", cursor);
    const { data, error } = await query;
    if (error) throw new Error("reminder_declarations_unavailable");
    const page = (data ?? []) as unknown as Declaration[];
    for (const declaration of page) yield declaration;
    if (page.length < PAGE_SIZE) break;
    cursor = page[page.length - 1].id;
  }
}

export async function listGmailReminderCandidates(admin: SupabaseClient, limit: number) {
  const { email } = await readSettings(admin);
  if (!email || limit < 1) return [];
  const now = new Date();
  const today = brazilianToday(now);
  const candidates: { id: string }[] = [];
  for await (const declaration of scanDeclarations(admin)) {
    const candidate = currentNotification(declaration.notificacoes);
    if (!candidate || eligibility(declaration.notificacoes, now.getTime()) !== "ready" ||
        !dueMessage(declaration, today)?.external) continue;
    candidates.push({ id: candidate.id });
    if (candidates.length >= limit) break;
  }
  return candidates;
}

async function claim(admin: SupabaseClient, declarationId: string, text: string, email: string | null) {
  const { data, error } = await admin.rpc("claim_gmail_reminder", {
    p_declaracao_id: declarationId, p_conteudo: text, p_email: email,
  });
  if (error || !data) throw new Error("reminder_claim_unavailable");
  return data as { status: string; id?: string; claim_id?: string };
}

function deliverable(claimed: Awaited<ReturnType<typeof claim>>): claimed is { status: "claimed"; id: string; claim_id: string } {
  return claimed.status === "claimed" && Boolean(claimed.id && claimed.claim_id);
}

async function finish(admin: SupabaseClient, claimed: { id: string; claim_id: string }, result: Delivery) {
  const { data, error } = await admin.rpc("finish_gmail_reminder", {
    p_id: claimed.id,
    p_claim_id: claimed.claim_id,
    p_status: result.status === "erro" ? "erro_envio" : result.status,
    p_error_code: result.code,
    p_message: result.message,
    p_retry_after: result.retryAfter,
    p_provider_id: result.providerId,
  });
  return !error && data === true;
}

function deferred(code: string | null, retryAfter: string | null = null): Delivery {
  return { status: "pendente", code, retryAfter, providerId: null, message: null };
}

function buildReminderMessage(sender: string, destination: string, text: string): string {
  if (!validEmail(sender) || !validEmail(destination)) throw new Error("reminder_invalid_address");
  const bytesToBase64 = (value: string) => {
    const bytes = new TextEncoder().encode(value);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 32_768) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 32_768));
    }
    return btoa(binary);
  };
  const encodedHeader = (value: string) => `=?UTF-8?B?${bytesToBase64(value)}?=`;
  const escaped = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#039;").replaceAll("\n", "<br />");
  const html = `<div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; color: #333;"><p style="line-height: 1.6; white-space: normal;">${escaped}</p></div>`;
  const body = bytesToBase64(html).match(/.{1,76}/g)?.join("\r\n") ?? "";
  const message = [
    `From: ${encodedHeader("Hércules Motores")} <${sender}>`, `To: ${destination}`, `Reply-To: ${sender}`,
    `Subject: ${encodedHeader("Solicitação de código de rastreio")}`, "MIME-Version: 1.0",
    'Content-Type: text/html; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", body,
  ].join("\r\n");
  return bytesToBase64(message).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function fromClaim(status: string): Result {
  if (status === "incerto") return { status: "uncertain", code: "delivery_uncertain" };
  if (status === "pendente" || status === "enviando") return { status: "deferred" };
  if (status === "erro_envio") return { status: "failed" };
  return { status: "skipped" };
}

async function processDueReminder(
  admin: SupabaseClient,
  declaration: Declaration,
  message: NonNullable<ReturnType<typeof dueMessage>>,
  expectedId: string,
  email: string,
  gmail: Gmail,
): Promise<Result> {
  const auth = await gmail.refresh(admin);
  if (auth.status !== "connected") return { status: "deferred", code: auth.code };
  if ((await readSettings(admin)).email !== email) return { status: "deferred", code: "reminder_settings_changed" };
  const raw = buildReminderMessage(auth.email, email, message.text);
  const claimed = await claim(admin, declaration.id, message.text, email);
  if (!deliverable(claimed)) return fromClaim(claimed.status);
  if (expectedId !== claimed.id) {
    await finish(admin, claimed, deferred("reminder_selection_changed"));
    return { status: "skipped", code: "reminder_selection_changed" };
  }

  const marked = await admin.rpc("mark_gmail_reminder_sending", {
    p_id: claimed.id, p_claim_id: claimed.claim_id, p_token_generation: auth.generation,
  });
  if (marked.error || marked.data !== true) {
    await finish(admin, claimed, deferred("reminder_dispatch_deferred", new Date(Date.now() + 30_000).toISOString()));
    return { status: "deferred", code: "reminder_dispatch_deferred" };
  }

  let result: Delivery;
  try {
    result = await gmail.send(admin, auth, raw);
  } catch {
    result = { status: "incerto", code: "delivery_uncertain", retryAfter: null, providerId: null, message: null };
  }
  if (!await finish(admin, claimed, result)) return { status: "uncertain", code: "delivery_record_unconfirmed" };
  if (result.status === "enviado") return { status: "sent" };
  return fromClaim(result.status === "erro" ? "erro_envio" : result.status);
}

export async function processGmailReminder(
  admin: SupabaseClient,
  id: string,
  gmail: Gmail = gmailProvider,
): Promise<Result> {
  try {
    const settings = await readSettings(admin);
    if (!settings.email) return { status: "skipped", code: "reminder_email_disabled" };
    const notice = await admin.from("notificacoes").select("declaracao_id").eq("id", id)
      .eq("tipo_notificacao", REMINDER_TYPE).eq("gmail_delivery_managed", true).maybeSingle();
    if (notice.error) throw new Error("reminder_notice_unavailable");
    if (!notice.data) return { status: "skipped" };
    const { data, error } = await declarations(admin).eq("id", notice.data.declaracao_id).maybeSingle();
    if (error) throw new Error("reminder_declaration_unavailable");
    const declaration = data as unknown as Declaration | null;
    if (!declaration || currentNotification(declaration.notificacoes)?.id !== id) return { status: "skipped" };
    const now = new Date();
    const message = dueMessage(declaration, brazilianToday(now));
    if (!message?.external) return { status: "skipped" };
    const state = eligibility(declaration.notificacoes, now.getTime());
    if (state === "uncertain" || state === "expired_dispatch") return { status: "uncertain", code: "delivery_uncertain" };
    if (state !== "ready") return { status: "skipped" };
    return await processDueReminder(admin, declaration, message, id, settings.email, gmail);
  } catch {
    return { status: "failed", code: "reminder_processing_failed" };
  }
}

export async function processTrackingReminders(admin: SupabaseClient, gmail: Gmail = gmailProvider, now = new Date()) {
  const settings = await readSettings(admin);
  const summary = { aguardando: 0, enviados: 0, jaEnviados: 0, pendentes: 0, erros: 0, incertos: 0, notificacoesCriadas: 0 };
  let processed = 0;
  if (!settings.enabled) return { success: true, processed, summary };

  const today = brazilianToday(now);
  const candidates: {
    declaration: Declaration;
    message: NonNullable<ReturnType<typeof dueMessage>>;
    noticeId: string;
    email: string;
  }[] = [];
  for await (const declaration of scanDeclarations(admin)) {
    processed++;
    const message = dueMessage(declaration, today);
    if (!message) {
      summary.aguardando++;
      continue;
    }

    try {
      const email = message.external ? settings.email : null;
      const state = eligibility(declaration.notificacoes, now.getTime());
      let noticeId = currentNotification(declaration.notificacoes)?.id;
      if (state === "new" || state === "expired_dispatch") {
        const claimed = await claim(admin, declaration.id, message.text, email);
        if (!deliverable(claimed)) {
          if (claimed.status === "incerto") summary.incertos++;
          else if (claimed.status === "enviado") summary.jaEnviados++;
          else summary.pendentes++;
          continue;
        }
        const queued = await finish(admin, claimed, deferred(null));
        if (!queued) {
          summary.erros++;
          continue;
        }
        noticeId = claimed.id;
        if (state === "new") summary.notificacoesCriadas++;
      } else if (state !== "ready") {
        if (state === "uncertain") summary.incertos++;
        else if (state === "already_sent") summary.jaEnviados++;
        else if (state === "failed") summary.erros++;
        else summary.pendentes++;
        continue;
      }

      if (!email || !noticeId || candidates.length >= SEND_LIMIT) {
        summary.pendentes++;
        continue;
      }
      candidates.push({ declaration, message, noticeId, email });
    } catch {
      summary.erros++;
    }
  }

  // Internal notices are committed before contacting Google, even on slow or unavailable responses.
  let authResult: ReturnType<typeof refreshGmailAccess> | undefined;
  const provider: Gmail = { send: gmail.send, refresh: (db) => authResult ??= gmail.refresh(db) };
  for (const { declaration, message, noticeId, email } of candidates) {
    try {
      const result = await processDueReminder(admin, declaration, message, noticeId, email, provider);
      if (result.status === "sent") summary.enviados++;
      else if (result.status === "uncertain") summary.incertos++;
      else if (result.status === "failed") summary.erros++;
      else summary.pendentes++;
    } catch {
      summary.erros++;
    }
  }
  return { success: true, processed, summary };
}

export function createRemindersHandler(admin: SupabaseClient, cronSecret: string | undefined) {
  const reply = (data: unknown, status = 200) => Response.json(data, {
    status, headers: { "Cache-Control": "no-store" },
  });
  return async (request: Request) => {
    if (!cronSecret || request.headers.get("x-cron-secret") !== cronSecret) {
      return reply({ error: "Unauthorized" }, 401);
    }
    if (request.method === "GET") return reply({ status: "ok", message: "Send tracking reminders function is running." });
    if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405);
    try {
      return reply(await processTrackingReminders(admin));
    } catch {
      return reply({ success: false, error: "Não foi possível processar os lembretes de rastreio." }, 500);
    }
  };
}
