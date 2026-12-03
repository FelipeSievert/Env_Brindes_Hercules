import type { GmailAdminDeps } from "./gmail-admin-auth.ts";
import { GMAIL_SEND_SCOPE } from "./gmail.ts";

const encoder = new TextEncoder();
export const OAUTH_STATE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";

export function oauthBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function createOAuthSecret(): string {
  return oauthBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function oauthDigest(value: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}

export async function oauthStateHash(state: string) {
  return Array.from(await oauthDigest(state), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function oauthOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function oauthConfiguration(env: GmailAdminDeps["env"]) {
  const appUrl = oauthOrigin(env("APP_URL"));
  const projectUrl = oauthOrigin(env("SUPABASE_URL"));
  const clientId = env("GOOGLE_CLIENT_ID")?.trim();
  const clientSecret = env("GOOGLE_CLIENT_SECRET")?.trim();
  if (!appUrl || !projectUrl || !clientId || !clientSecret) return null;
  return { appUrl, clientId, clientSecret, redirectUri: `${projectUrl}/functions/v1/gmail-oauth-callback` };
}

export async function getGmailBinding({ admin, env }: GmailAdminDeps) {
  const { data, error } = await admin.from("gmail_oauth_tokens").select("email, token_generation, integration_status").eq("id", 1).maybeSingle();
  if (error) throw new Error("gmail_binding_lookup_failed");
  const configured = env("GMAIL_SENDER_EMAIL")?.trim().toLowerCase();
  const stored = typeof data?.email === "string" ? data.email.trim().toLowerCase() : "";
  const sender = configured || stored;
  const generation = data ? Number(data.token_generation) : 0;
  if ((configured && stored && configured !== stored) || sender.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(sender) ||
      !Number.isSafeInteger(generation) || generation < 0) return null;
  return { sender, generation, status: data?.integration_status };
}

export async function verifyOAuthGrant(input: {
  code: string;
  verifier: string;
  sender: string;
  config: NonNullable<ReturnType<typeof oauthConfiguration>>;
  fetcher: typeof fetch;
}): Promise<string | null> {
  const { code, verifier, sender, config, fetcher } = input;
  const tokenResponse = await fetcher(GOOGLE_TOKEN_URL, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      code_verifier: verifier,
      grant_type: "authorization_code",
    }),
  });
  if (!tokenResponse.ok) return null;
  const token = await tokenResponse.json();
  if (typeof token?.access_token !== "string" || !token.access_token ||
      typeof token?.refresh_token !== "string" || !token.refresh_token.trim() ||
      typeof token?.scope !== "string" || !token.scope.split(/\s+/).includes(GMAIL_SEND_SCOPE)) return null;

  const identityResponse = await fetcher(GOOGLE_USERINFO_URL, {
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${token.access_token}` },
  });
  if (!identityResponse.ok) return null;
  const identity = await identityResponse.json();
  if (identity?.email_verified !== true || typeof identity.email !== "string" ||
      identity.email.toLowerCase() !== sender) return null;
  return token.refresh_token;
}
