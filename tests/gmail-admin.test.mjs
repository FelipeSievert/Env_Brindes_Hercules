import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { handleGmailAdmin } from '../supabase/functions/gmail-integration-admin/handler.ts';
import { handleOAuthStart } from '../supabase/functions/gmail-oauth-start/handler.ts';
import { handleOAuthCallback } from '../supabase/functions/gmail-oauth-callback/handler.ts';

const APP_URL = 'https://app.example.invalid';
const SUPABASE_URL = 'https://project.example.invalid';
const CALLBACK_URL = `${SUPABASE_URL}/functions/v1/gmail-oauth-callback`;
const SENDER = 'sender@example.invalid';
const ADMIN_ID = '11111111-1111-4111-8111-111111111111';
const SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';

function setupOAuth({ role = 'admin', status = 'active', account = null, userInfo,
  tokenCode = 200, refreshToken = 'simulated-refresh-token',
  scope = `openid email ${SEND_SCOPE}`, commit = true, extraEnv = {} } = {}) {
  const states = new Map();
  const calls = [];
  const requests = [];
  const appUser = { id: ADMIN_ID, role, status };
  const env = {
    APP_URL,
    ALLOWED_ORIGINS: APP_URL,
    SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: 'simulated-service-key',
    GOOGLE_CLIENT_ID: 'client-id.example.invalid',
    GOOGLE_CLIENT_SECRET: 'simulated-client-secret',
    GMAIL_SENDER_EMAIL: SENDER,
    ...extraEnv,
  };

  const deps = {
    env: (name) => env[name],
    admin: {
      auth: {
        async getUser(token) {
          return token === 'admin-session'
            ? { data: { user: { id: ADMIN_ID } }, error: null }
            : { data: { user: null }, error: new Error('Sessão inválida') };
        },
      },
      from(table) {
        return {
          select() { return this; },
          eq() { return this; },
          async maybeSingle() {
            if (table === 'app_users') return { data: appUser, error: null };
            if (table === 'gmail_oauth_tokens') return { data: account, error: null };
            return { data: null, error: new Error(`Unexpected table ${table}`) };
          },
        };
      },
      async rpc(name, params) {
        calls.push({ name, params });
        if (name === 'gmail_create_oauth_state') {
          states.set(params.p_state_hash, {
            admin_id: params.p_admin_id,
            code_verifier: params.p_code_verifier,
            sender_email: params.p_sender_email,
            token_generation: params.p_token_generation,
          });
          return { data: true, error: null };
        }
        if (name === 'gmail_consume_oauth_state') {
          const state = states.get(params.p_state_hash);
          states.delete(params.p_state_hash);
          return { data: state ? [state] : [], error: null };
        }
        if (name === 'gmail_commit_authorization') return { data: commit, error: null };
        return { data: null, error: new Error(`Unexpected RPC ${name}`) };
      },
    },
    async fetcher(input, init = {}) {
      const url = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
      requests.push({ url, init });
      if (url === GOOGLE_TOKEN_URL) {
        if (tokenCode !== 200) return Response.json({ error: 'temporarily_unavailable' }, { status: tokenCode });
        return Response.json({ access_token: 'simulated-access-token', refresh_token: refreshToken, scope });
      }
      if (url === GOOGLE_USERINFO_URL) {
        return Response.json(userInfo ?? { email: SENDER, email_verified: true });
      }
      throw new Error(`Unexpected network request to ${url}`);
    },
  };

  function start(token = 'admin-session') {
    const headers = { Origin: APP_URL };
    if (token) headers.Authorization = `Bearer ${token}`;
    return handleOAuthStart(new Request(`${SUPABASE_URL}/functions/v1/gmail-oauth-start`, {
      method: 'POST', headers,
    }), deps);
  }

  async function startAndReadState() {
    const response = await start();
    assert.equal(response.status, 200);
    return new URL((await response.json()).url).searchParams.get('state');
  }

  function callback(state, query = { code: 'simulated-authorization-code' }) {
    const url = new URL(CALLBACK_URL);
    if (state) url.searchParams.set('state', state);
    Object.entries(query).forEach(([name, value]) => url.searchParams.set(name, value));
    return handleOAuthCallback(new Request(url), deps);
  }

  return { appUser, calls, requests, start, startAndReadState, callback, deps };
}

function assertRedirect(response, outcome) {
  assert.ok([302, 303].includes(response.status));
  assert.equal(response.headers.get('location'), `${APP_URL}/?gmail_oauth=${outcome}`);
  assert.match(response.headers.get('cache-control') ?? '', /no-store/i);
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
}

test('OAuth start requires an active administrator and does not contact Google', async () => {
  const admin = setupOAuth();
  assert.equal((await admin.start(null)).status, 401);
  assert.equal((await admin.start('invalid-session')).status, 401);
  assert.deepEqual(admin.calls, []);
  assert.deepEqual(admin.requests, []);

  const operator = setupOAuth({ role: 'operator' });
  assert.equal((await operator.start()).status, 403);
  assert.deepEqual(operator.calls, []);

  const blocked = setupOAuth({ role: 'master', status: 'blocked' });
  assert.equal((await blocked.start()).status, 403);
  assert.deepEqual(blocked.calls, []);
});

test('An active administrator gets an offline authorization request with limited scopes and PKCE', async () => {
  const fixture = setupOAuth({ account: { email: SENDER, token_generation: 13 } });
  const response = await fixture.start();
  assert.equal(response.status, 200);
  const authorization = new URL((await response.json()).url);
  assert.equal(`${authorization.origin}${authorization.pathname}`, 'https://accounts.google.com/o/oauth2/v2/auth');
  const params = authorization.searchParams;
  assert.equal(params.get('redirect_uri'), CALLBACK_URL);
  assert.equal(params.get('access_type'), 'offline');
  assert.match(params.get('prompt'), /\bconsent\b/);
  assert.equal(params.get('code_challenge_method'), 'S256');
  assert.deepEqual(new Set(params.get('scope').split(/\s+/)), new Set(['openid', 'email', SEND_SCOPE]));
  assert.notEqual(params.get('include_granted_scopes'), 'true');
  assert.equal(params.get('client_secret'), null);

  assert.equal(fixture.calls.length, 1);
  const [stateCall] = fixture.calls;
  assert.equal(stateCall.name, 'gmail_create_oauth_state');
  const state = params.get('state');
  assert.match(state, /^[\w-]{43}$/);
  assert.equal(stateCall.params.p_state_hash, createHash('sha256').update(state).digest('hex'));
  assert.equal(stateCall.params.p_admin_id, ADMIN_ID);
  assert.equal(stateCall.params.p_sender_email, SENDER);
  assert.equal(stateCall.params.p_token_generation, 13);
  assert.equal(params.get('code_challenge'), createHash('sha256').update(stateCall.params.p_code_verifier).digest('base64url'));
  assert.deepEqual(fixture.requests, []);
});

test('An initial consent stores a refresh token for the verified sender and consumes state once', async () => {
  const fixture = setupOAuth({ role: 'master' });
  const state = await fixture.startAndReadState();
  const outcomes = await Promise.all([fixture.callback(state), fixture.callback(state)]);
  const locations = outcomes.map((response) => new URL(response.headers.get('location')).searchParams.get('gmail_oauth'));
  assert.deepEqual(locations.sort(), ['connected', 'error']);
  outcomes.forEach((response) => assertRedirect(response, new URL(response.headers.get('location')).searchParams.get('gmail_oauth')));

  assert.deepEqual(fixture.requests.map(({ url }) => url), [GOOGLE_TOKEN_URL, GOOGLE_USERINFO_URL]);
  const [token, identity] = fixture.requests;
  const form = new URLSearchParams(token.init.body);
  assert.equal(form.get('redirect_uri'), CALLBACK_URL);
  assert.equal(form.get('grant_type'), 'authorization_code');
  assert.equal(form.get('code_verifier'), fixture.calls[0].params.p_code_verifier);
  assert.equal(new Headers(identity.init.headers).get('authorization'), 'Bearer simulated-access-token');
  assert.deepEqual(fixture.calls.filter(({ name }) => name === 'gmail_commit_authorization'), [{
    name: 'gmail_commit_authorization',
    params: { p_admin_id: ADMIN_ID, p_email: SENDER, p_refresh_token: 'simulated-refresh-token', p_token_generation: 0 },
  }]);
});

test('A callback without usable state does not exchange a code or start a new OAuth flow', async () => {
  const fixture = setupOAuth();
  const response = await fixture.callback(null, {});
  assert.ok(response.status >= 400 || response.headers.get('location') === `${APP_URL}/?gmail_oauth=error`);
  const unknown = await fixture.callback('0'.repeat(43));
  assertRedirect(unknown, 'error');
  assert.deepEqual(fixture.requests, []);
  assert.equal(fixture.calls.some(({ name }) => name === 'gmail_create_oauth_state'), false);
});

test('Canceling Google consent closes the pending authorization without exchanging a code', async () => {
  const fixture = setupOAuth();
  const state = await fixture.startAndReadState();
  assertRedirect(await fixture.callback(state, { error: 'access_denied' }), 'error');
  assertRedirect(await fixture.callback(state), 'error');
  assert.deepEqual(fixture.requests, []);
  assert.equal(fixture.calls.filter(({ name }) => name === 'gmail_consume_oauth_state').length, 2);
});

test('OAuth rejects a different or unverified sender without replacing the credential', async () => {
  for (const userInfo of [{ email: 'other@example.invalid', email_verified: true }, { email: SENDER, email_verified: false }]) {
    const fixture = setupOAuth({ userInfo });
    const state = await fixture.startAndReadState();
    assertRedirect(await fixture.callback(state), 'error');
    assert.deepEqual(fixture.requests.map(({ url }) => url), [GOOGLE_TOKEN_URL, GOOGLE_USERINFO_URL]);
    assert.equal(fixture.calls.some(({ name }) => name === 'gmail_commit_authorization'), false);
  }
});

test('OAuth exchange failures and insufficient grants leave the stored authorization intact', async () => {
  for (const options of [{ tokenCode: 503 }, { scope: 'openid email' }, { refreshToken: null }]) {
    const fixture = setupOAuth(options);
    const state = await fixture.startAndReadState();
    assertRedirect(await fixture.callback(state), 'error');
    assert.equal(fixture.requests[0]?.url, GOOGLE_TOKEN_URL);
    assert.equal(fixture.calls.some(({ name }) => name === 'gmail_commit_authorization'), false);
  }
});

test('Reconnecting the verified account commits a new refresh token against the current revision', async () => {
  const fixture = setupOAuth({ account: { email: SENDER, token_generation: 4 } });
  const state = await fixture.startAndReadState();
  assertRedirect(await fixture.callback(state), 'connected');
  assert.deepEqual(fixture.calls.find(({ name }) => name === 'gmail_commit_authorization')?.params, {
    p_admin_id: ADMIN_ID,
    p_email: SENDER,
    p_refresh_token: 'simulated-refresh-token',
    p_token_generation: 4,
  });
});

test('An authorization started by a blocked administrator cannot update credentials', async () => {
  const fixture = setupOAuth();
  const state = await fixture.startAndReadState();
  fixture.appUser.status = 'blocked';
  assertRedirect(await fixture.callback(state), 'error');
  assert.deepEqual(fixture.requests, []);
  assert.equal(fixture.calls.some(({ name }) => name === 'gmail_commit_authorization'), false);
});

test('Concurrent credential replacement prevents an older authorization from reporting success', async () => {
  const fixture = setupOAuth({ account: { email: SENDER, token_generation: 8 }, commit: false });
  const state = await fixture.startAndReadState();
  assertRedirect(await fixture.callback(state), 'error');
  assert.equal(fixture.calls.find(({ name }) => name === 'gmail_commit_authorization')?.params.p_token_generation, 8);
  assert.deepEqual(fixture.requests.map(({ url }) => url), [GOOGLE_TOKEN_URL, GOOGLE_USERINFO_URL]);
});

const TRACKING_ID = '22222222-2222-4222-8222-222222222222';
const REMINDER_ID = '33333333-3333-4333-8333-333333333333';
const NEW_TRACKING_ID = '44444444-4444-4444-8444-444444444444';

function setupAdmin({
  role = 'admin',
  verification = { status: 'connected', accessToken: 'must-never-leave-backend' },
  processStatus = () => 'sent',
} = {}) {
  const account = { email: SENDER, token_generation: 2, integration_status: 'connected' };
  const fixture = setupOAuth({ account, role });
  const summary = {
    status: 'connected',
    email: SENDER,
    last_checked_at: '2026-12-03T10:00:00.000Z',
    last_successful_refresh_at: '2026-12-03T10:00:00.000Z',
    last_confirmed_send_at: '2026-12-03T09:00:00.000Z',
    last_error_code: null,
    retry_after: null,
    pending_count: 1,
    error_count: 2,
    uncertain_count: 3,
    reminder_pending_count: 4,
    reminder_error_count: 5,
    reminder_uncertain_count: 6,
    eligible_count: 1,
    refresh_token: 'must-never-leave-backend',
    destinatario_email: 'recipient-must-stay-private@example.invalid',
  };
  const tracking = [{ id: TRACKING_ID }];
  const reminders = [{ id: REMINDER_ID }];
  const processed = [];
  const pending = { rastreio_emails: [], notificacoes: [] };
  const pendingFields = [];
  let verified = 0;
  const originalRpc = fixture.deps.admin.rpc;
  const deps = {
    ...fixture.deps,
    admin: {
      ...fixture.deps.admin,
      from(table) {
        if (!Object.hasOwn(pending, table)) return fixture.deps.admin.from(table);
        return {
          select(fields) { pendingFields.push(fields); return this; },
          eq() { return this; },
          in() { return this; },
          order() { return this; },
          async limit(limit) { return { data: pending[table].slice(0, limit), error: null }; },
        };
      },
      async rpc(name, args) {
        if (name === 'gmail_integration_summary') return { data: summary, error: null };
        if (name === 'list_gmail_tracking_candidates') return { data: tracking, error: null };
        return originalRpc(name, args);
      },
    },
    async verify() {
      verified += 1;
      return verification;
    },
    async listReminders() { return reminders; },
    async processCandidate(candidate) {
      processed.push(candidate);
      return { status: processStatus(candidate) };
    },
  };

  function request(action, extra = {}, token = 'admin-session') {
    const headers = { 'Content-Type': 'application/json', Origin: APP_URL };
    if (token) headers.Authorization = `Bearer ${token}`;
    return handleGmailAdmin(new Request(`${SUPABASE_URL}/functions/v1/gmail-integration-admin`, {
      method: 'POST', headers, body: JSON.stringify({ action, ...extra }),
    }), deps);
  }

  async function preflight(expectedCount = 2) {
    const response = await request('reprocess-preview');
    assert.equal(response.status, 200);
    const preview = await response.json();
    assert.equal(preview.count, expectedCount);
    assert.equal(typeof preview.confirmation, 'string');
    return preview.confirmation;
  }

  return { request, preflight, account, summary, tracking, reminders, processed, pending, pendingFields, verifyCount: () => verified };
}

test('The Gmail admin API rejects unauthenticated users and active operators', async () => {
  const admin = setupAdmin();
  const operator = setupAdmin({ role: 'operator' });
  for (const action of ['status', 'verify', 'reprocess-preview', 'reprocess', 'pending']) {
    assert.equal((await admin.request(action, {}, null)).status, 401);
    assert.equal((await operator.request(action)).status, 403);
  }
  assert.deepEqual(operator.processed, []);
  assert.equal(operator.verifyCount(), 0);
});

test('Gmail diagnostics report both queues and verification never dispatches a message', async () => {
  const fixture = setupAdmin();
  const initial = await fixture.request('status');
  assert.equal(initial.status, 200);
  assert.deepEqual(await initial.json(), {
    status: 'connected',
    sender: SENDER,
    lastCheckedAt: fixture.summary.last_checked_at,
    lastRefreshAt: fixture.summary.last_successful_refresh_at,
    lastSentAt: fixture.summary.last_confirmed_send_at,
    lastErrorCode: null,
    nextAttemptAt: null,
    counts: { pending: 5, error: 7, uncertain: 9 },
  });
  assert.equal(fixture.verifyCount(), 0);
  const verified = await fixture.request('verify');
  assert.equal(verified.status, 200);
  assert.equal((await verified.json()).status, 'connected');
  assert.equal(fixture.verifyCount(), 1);
  assert.deepEqual(fixture.processed, []);
});

test('Verification reports a revoked authorization while keeping all messages unsent', async () => {
  const fixture = setupAdmin({ verification: { status: 'reauthorization_required', code: 'invalid_grant' } });
  const response = await fixture.request('verify');
  assert.equal(response.status, 200);
  const verified = await response.json();
  assert.equal(verified.status, 'reauthorization_required');
  assert.equal(verified.lastErrorCode, 'invalid_grant');
  assert.deepEqual(fixture.processed, []);
});

test('The pending list flags indeterminate legacy dispatches and excludes recipient addresses', async () => {
  const fixture = setupAdmin();
  fixture.pending.rastreio_emails.push({
    id: TRACKING_ID, status: 'enviando', gmail_attempts: 1, gmail_claim_until: null,
    email: 'private-tracking-recipient@example.invalid',
  });
  fixture.pending.notificacoes.push({
    id: REMINDER_ID, status_envio: 'pendente', gmail_attempts: 0, gmail_delivery_managed: false,
    destinatario_email: 'private-reminder-recipient@example.invalid',
  });
  const response = await fixture.request('pending');
  assert.equal(response.status, 200);
  assert.equal(fixture.pendingFields.length, 2);
  assert.ok(fixture.pendingFields.every((fields) => !/email|conteudo|mensagem|\*/i.test(fields)));
  assert.deepEqual((await response.json()).items, [
    { id: TRACKING_ID, kind: 'tracking', status: 'incerto', attempts: 1, nextAttemptAt: null, lastErrorCode: 'delivery_uncertain' },
    { id: REMINDER_ID, kind: 'reminder', status: 'incerto', attempts: 0, nextAttemptAt: null, lastErrorCode: 'delivery_uncertain' },
  ]);
});

test('Reprocess needs explicit confirmation and concurrent replay cannot dispatch a second batch', async () => {
  const fixture = setupAdmin();
  assert.ok((await fixture.request('reprocess')).status >= 400);
  const confirmation = await fixture.preflight();
  assert.deepEqual(fixture.processed, []);

  const responses = await Promise.all([
    fixture.request('reprocess', { confirmation }),
    fixture.request('reprocess', { confirmation }),
  ]);
  assert.equal(responses.filter((response) => response.ok).length, 1);
  assert.deepEqual(await responses.find((response) => response.ok).json(), { attempted: 2, sent: 2 });
  assert.deepEqual(fixture.processed, [{ kind: 'tracking', id: TRACKING_ID }, { kind: 'reminder', id: REMINDER_ID }]);
});

test('An email already recorded as sent does not count as a new delivery', async () => {
  const fixture = setupAdmin({ processStatus: ({ kind }) => kind === 'tracking' ? 'enviado' : 'sent' });
  const confirmation = await fixture.preflight();
  const response = await fixture.request('reprocess', { confirmation });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { attempted: 2, sent: 1 });
});

test('A confirmation cannot authorize message IDs changed after the preview', async () => {
  const fixture = setupAdmin();
  const [nonce] = (await fixture.preflight()).split('.');
  const changedPayload = Buffer.from(JSON.stringify([{ kind: 'tracking', id: NEW_TRACKING_ID }])).toString('base64url');
  const response = await fixture.request('reprocess', { confirmation: `${nonce}.${changedPayload}` });
  assert.equal(response.status, 409);
  assert.deepEqual(fixture.processed, []);
});

test('Reprocessing cannot send newly queued records or continue after reauthorization without confirmation', async () => {
  const updatedQueue = setupAdmin();
  const oldConfirmation = await updatedQueue.preflight();
  updatedQueue.tracking.splice(0, 1, { id: NEW_TRACKING_ID });
  await updatedQueue.request('reprocess', { confirmation: oldConfirmation });
  assert.equal(updatedQueue.processed.some(({ id }) => id === NEW_TRACKING_ID), false);

  const reconnected = setupAdmin();
  const oldGeneration = await reconnected.preflight();
  reconnected.account.token_generation += 1;
  assert.ok((await reconnected.request('reprocess', { confirmation: oldGeneration })).status >= 400);
  assert.deepEqual(reconnected.processed, []);
});
