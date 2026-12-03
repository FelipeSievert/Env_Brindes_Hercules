import type { SupabaseClient } from "npm:@supabase/supabase-js@2.115.0";

export const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";

const sendingScopes = new Set([
  GMAIL_SEND_SCOPE,
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://mail.google.com/",
]);

export type GmailConnection = {
  status: "connected";
  accessToken: string;
  email: string;
  generation: number;
};

type ConnectionFailure = {
  status: "reauthorization_required" | "temporary_error" | "configuration_error" | "disconnected";
  code: string;
  retryAfter: string | null;
};

type RefreshOptions = {
  probe?: boolean;
  fetcher?: typeof fetch;
  env?: (name: string) => string | undefined;
};

type SendResult = {
  status: "enviado" | "pendente" | "erro" | "incerto";
  code: string | null;
  retryAfter: string | null;
  providerId: string | null;
  message: string | null;
};

function temporary(code: string, retryAfter: string | null = null): ConnectionFailure {
  return { status: "temporary_error", code, retryAfter };
}

function retryAt(response?: Response): string {
  const now = Date.now();
  const header = response?.headers.get("Retry-After");
  const hint = header && (/^\d{1,10}$/.test(header) ? now + Number(header) * 1000 : Date.parse(header));
  return new Date(hint && Number.isFinite(hint) && hint > now ? hint : now + 30_000).toISOString();
}

async function jsonObject(response: Response): Promise<Record<string, unknown>> {
  const body = await response.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body) ? body : {};
}

async function exchangeRefresh(
  email: string,
  token: string,
  generation: number,
  fetcher: typeof fetch,
  env: NonNullable<RefreshOptions["env"]>,
): Promise<GmailConnection | ConnectionFailure> {
  const clientId = env("GOOGLE_CLIENT_ID")?.trim();
  const clientSecret = env("GOOGLE_CLIENT_SECRET")?.trim();
  if (!clientId || !clientSecret) {
    return { status: "configuration_error", code: "missing_oauth_client", retryAfter: null };
  }

  try {
    const response = await fetcher("https://oauth2.googleapis.com/token", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: token,
        grant_type: "refresh_token",
      }),
    });
    const body = await jsonObject(response);
    if (response.ok && typeof body.access_token === "string" && body.access_token.trim()) {
      if (typeof body.scope === "string" && !body.scope.split(/\s+/).some((scope) => sendingScopes.has(scope))) {
        return { status: "configuration_error", code: "insufficient_scope", retryAfter: null };
      }
      return { status: "connected", accessToken: body.access_token, email, generation };
    }
    if (body.error === "invalid_grant") {
      return { status: "reauthorization_required", code: "invalid_grant", retryAfter: null };
    }
    if (body.error === "invalid_client" || response.status === 401) {
      return { status: "configuration_error", code: "invalid_client", retryAfter: null };
    }
    if (body.error === "unauthorized_client" || body.error === "invalid_scope" || body.error === "invalid_request" || response.status === 403) {
      const code = typeof body.error === "string" && ["unauthorized_client", "invalid_scope", "invalid_request"].includes(body.error)
        ? body.error : "oauth_client_forbidden";
      return { status: "configuration_error", code, retryAfter: null };
    }
    return temporary(response.status === 429 ? "oauth_rate_limited" : "oauth_unavailable", retryAt(response));
  } catch {
    return temporary("oauth_network_failure", retryAt());
  }
}

export async function refreshGmailAccess(
  admin: SupabaseClient,
  { probe = false, fetcher = fetch, env = (name) => Deno.env.get(name) }: RefreshOptions = {},
): Promise<GmailConnection | ConnectionFailure> {
  const claimed = await admin.rpc("claim_gmail_refresh", { p_probe: probe });
  if (claimed.error || !claimed.data) return temporary("refresh_unavailable");
  const claim = claimed.data;
  if (claim.status === "busy") return temporary("refresh_in_progress", retryAt());
  if (["disconnected", "reauthorization_required", "configuration_error", "temporary_error"].includes(claim.status)) {
    return { status: claim.status, code: claim.error_code || claim.status, retryAfter: claim.retry_after || null };
  }
  if (claim.status !== "ready" || !Number.isSafeInteger(claim.token_generation)) return temporary("refresh_unavailable");

  const result = await exchangeRefresh(claim.email, claim.refresh_token, claim.token_generation, fetcher, env);
  const completed = await admin.rpc("complete_gmail_refresh", {
    p_lease_id: claim.lease_id,
    p_token_generation: claim.token_generation,
    p_status: result.status,
    p_error_code: result.status === "connected" ? null : result.code,
    p_retry_after: result.status === "connected" ? null : result.retryAfter,
  });
  // A reconnection or another worker may have superseded this refresh while Google was responding.
  if (completed.error || completed.data !== true) return temporary("refresh_superseded", retryAt());
  return result;
}

function deliveryResult(status: SendResult["status"], code: string, message: string, retryAfter: string | null = null): SendResult {
  return { status, code, message, retryAfter, providerId: null };
}

function uncertain(): SendResult {
  return deliveryResult("incerto", "delivery_uncertain", "O Gmail não confirmou o resultado deste envio. Confira o histórico antes de qualquer ação.");
}

async function recordSendCircuit(
  admin: SupabaseClient,
  generation: number,
  status: "temporary_error" | "configuration_error",
  code: string | null,
  retryAfter: string | null,
) {
  // A failure to save the shared signal does not change the individual delivery outcome.
  await admin.rpc("record_gmail_send_failure", {
    p_token_generation: generation,
    p_status: status,
    p_error_code: code,
    p_retry_after: retryAfter,
  }).then(() => undefined, () => undefined);
}

export async function sendGmailMessage(
  admin: SupabaseClient,
  connection: GmailConnection,
  raw: string,
  fetcher = fetch,
): Promise<SendResult> {
  let response: Response;
  try {
    response = await fetcher("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
      headers: { Authorization: `Bearer ${connection.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ raw }),
    });
  } catch {
    await recordSendCircuit(admin, connection.generation, "temporary_error", "gmail_network_failure", retryAt());
    return uncertain();
  }

  const body = await jsonObject(response);
  if (response.ok) {
    if (typeof body.id !== "string" || !body.id.trim()) return uncertain();
    return { status: "enviado", code: null, retryAfter: null, providerId: body.id, message: null };
  }

  const error = body.error as { errors?: { reason?: string }[] } | undefined;
  const reasons = Array.isArray(error?.errors) ? error.errors.map((item) => item?.reason) : [];
  const limited = response.status === 429 || reasons.some((reason) =>
    reason === "rateLimitExceeded" || reason === "userRateLimitExceeded" || reason === "dailyLimitExceeded" || reason === "quotaExceeded"
  );
  let result: SendResult;
  let circuit: "temporary_error" | "configuration_error";
  if (response.status >= 500 || response.status === 408) {
    result = { ...uncertain(), retryAfter: retryAt(response) };
    circuit = "temporary_error";
  } else if (limited || response.status === 401) {
    result = deliveryResult("pendente", limited ? "gmail_rate_limited" : "gmail_authentication_failed",
      limited ? "O Gmail atingiu o limite de envio. O aviso continua pendente." : "O Gmail recusou o acesso. O aviso continua pendente.", retryAt(response));
    circuit = "temporary_error";
  } else if (response.status === 403 || response.status === 404) {
    result = deliveryResult("pendente", "gmail_send_forbidden", "O Gmail recusou a permissão de envio. Revise a configuração da integração.");
    circuit = "configuration_error";
  } else {
    return deliveryResult("erro", "gmail_message_rejected", "O Gmail recusou a mensagem. Consulte o histórico do aviso.");
  }

  await recordSendCircuit(admin, connection.generation, circuit, result.code, result.retryAfter);
  return result;
}
