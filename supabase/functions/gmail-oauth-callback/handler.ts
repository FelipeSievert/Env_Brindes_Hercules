import { gmailAdminReply, isGmailAdmin, type GmailAdminDeps } from "../_shared/gmail-admin-auth.ts";
import { getGmailBinding, oauthConfiguration, oauthOrigin, oauthStateHash, OAUTH_STATE_PATTERN, verifyOAuthGrant } from "../_shared/gmail-oauth.ts";

const responseHeaders = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

export async function handleOAuthCallback(req: Request, deps: GmailAdminDeps): Promise<Response> {
  if (req.method !== "GET") return gmailAdminReply({ error: "Método não permitido." }, 405, responseHeaders);

  const { admin, env, fetcher = fetch } = deps;
  const appUrl = oauthOrigin(env("APP_URL"));
  if (!appUrl) return gmailAdminReply({ error: "Retorno da autorização Gmail indisponível." }, 503, responseHeaders);
  const returnToApp = (result: "connected" | "error") => {
    const location = new URL("/", appUrl);
    location.searchParams.set("gmail_oauth", result);
    return new Response(null, { status: 303, headers: { ...responseHeaders, Location: location.href } });
  };

  try {
    const config = oauthConfiguration(env);
    const params = new URL(req.url).searchParams;
    const state = params.get("state");
    if (!config || !state || params.getAll("state").length !== 1 || !OAUTH_STATE_PATTERN.test(state)) return returnToApp("error");

    const { data, error } = await admin.rpc("gmail_consume_oauth_state", { p_state_hash: await oauthStateHash(state) });
    const saved = Array.isArray(data) && data.length === 1 ? data[0] : null;
    const code = params.get("code");
    if (error || !saved || params.has("error") || params.getAll("code").length !== 1 || !code || code.length > 2048 ||
        !OAUTH_STATE_PATTERN.test(saved.code_verifier) || !await isGmailAdmin(admin, saved.admin_id)) return returnToApp("error");

    const binding = await getGmailBinding(deps);
    if (!binding || binding.sender !== saved.sender_email || binding.generation !== Number(saved.token_generation)) return returnToApp("error");
    const refreshToken = await verifyOAuthGrant({ code, verifier: saved.code_verifier, sender: binding.sender, config, fetcher });
    if (!refreshToken) return returnToApp("error");

    const { data: committed, error: commitError } = await admin.rpc("gmail_commit_authorization", {
      p_token_generation: binding.generation,
      p_email: binding.sender,
      p_refresh_token: refreshToken,
      p_admin_id: saved.admin_id,
    });
    return returnToApp(!commitError && committed === true ? "connected" : "error");
  } catch {
    return returnToApp("error");
  }
}
