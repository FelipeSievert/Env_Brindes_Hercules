import { gmailAdminActor, gmailAdminDenied, gmailAdminReply, type GmailAdminDeps } from "../_shared/gmail-admin-auth.ts";
import { GMAIL_SEND_SCOPE } from "../_shared/gmail.ts";
import {
  createOAuthSecret,
  getGmailBinding,
  GOOGLE_AUTHORIZE_URL,
  oauthBase64Url,
  oauthConfiguration,
  oauthDigest,
  oauthStateHash,
} from "../_shared/gmail-oauth.ts";

export async function handleOAuthStart(req: Request, deps: GmailAdminDeps): Promise<Response> {
  const { admin, env, headers } = deps;
  if (req.method !== "POST") return gmailAdminReply({ error: "Método não permitido." }, 405, headers);
  try {
    const actor = await gmailAdminActor(req, admin);
    if (actor.status !== 200) return gmailAdminDenied(actor.status, headers);

    const config = oauthConfiguration(env);
    const binding = config && await getGmailBinding(deps);
    if (!config || !binding) return gmailAdminReply({ error: "Configuração da autorização Gmail incompleta." }, 503, headers);

    const state = createOAuthSecret();
    const verifier = createOAuthSecret();
    const { data, error } = await admin.rpc("gmail_create_oauth_state", {
      p_state_hash: await oauthStateHash(state),
      p_admin_id: actor.id,
      p_code_verifier: verifier,
      p_sender_email: binding.sender,
      p_token_generation: binding.generation,
    });
    if (error) throw error;
    if (data !== true) return gmailAdminReply({ error: "A configuração do Gmail mudou. Tente novamente." }, 409, headers);

    const url = new URL(GOOGLE_AUTHORIZE_URL);
    url.search = new URLSearchParams({
      client_id: config.clientId,
      redirect_uri: config.redirectUri,
      response_type: "code",
      scope: `openid email ${GMAIL_SEND_SCOPE}`,
      access_type: "offline",
      prompt: "consent",
      login_hint: binding.sender,
      state,
      code_challenge_method: "S256",
      code_challenge: oauthBase64Url(await oauthDigest(verifier)),
    }).toString();
    return gmailAdminReply({ url: url.href }, 200, headers);
  } catch {
    return gmailAdminReply({ error: "Não foi possível iniciar a autorização do Gmail." }, 503, headers);
  }
}
