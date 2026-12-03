import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createRemindersHandler,
  listGmailReminderCandidates,
  processGmailReminder,
  processTrackingReminders,
} from '../supabase/functions/_shared/gmail-reminders.ts';

const sender = 'sender@example.invalid';
const destination = 'logistica@example.invalid';
const now = new Date('2026-12-03T01:30:00Z');
const notification = {
  id: 'notice-1', status_envio: 'pendente', gmail_delivery_managed: true,
  gmail_claim_until: null, gmail_dispatch_started_at: null, gmail_attempts: 0, gmail_retry_after: null,
};

function declaration(id, notices = [], overrides = {}) {
  return {
    id, numero: id, data: '10/01/2024', status: 'gerado', deleted_at: null,
    codigo_rastreio: null, lembrete_rastreio_enviado: false,
    destinatarios: { nome: 'Equipe São Lucas', cidade: 'Timbó', uf: 'SC' },
    notificacoes: notices,
    ...overrides,
  };
}

function fixture(rows, { enabled = true, emailEnabled = true, failRefresh = false, uncertain = false } = {}) {
  const calls = [];
  const captured = [];
  const config = { lembretes_ativos: enabled, email_lembretes: emailEnabled, email_destino: destination };
  const admin = {
    from(table) {
      let id;
      return {
        select() { return this; },
        eq(field, value) { if (field === 'id') id = value; return this; },
        is() { return this; },
        or() { return this; },
        order() { return this; },
        limit() { return this; },
        async maybeSingle() {
          if (table === 'configuracoes') return { data: config };
          if (table === 'declaracoes') return { data: rows.find((row) => row.id === id) };
          if (table === 'notificacoes') {
            const row = rows.find((candidate) => candidate.notificacoes.some((notice) => notice.id === id));
            return { data: row ? { declaracao_id: row.id } : null };
          }
          throw new Error(`Unexpected table ${table}`);
        },
        then(resolve) { resolve({ data: rows }); },
      };
    },
    async rpc(name, params) {
      calls.push({ name, params });
      if (name === 'claim_gmail_reminder') {
        const row = rows.find(({ id }) => id === params.p_declaracao_id);
        const existing = row.notificacoes[0];
        if (existing?.status_envio === 'enviando') return { data: { status: 'enviando' } };
        const notice = existing ?? { ...notification, id: `notice-${row.id}` };
        if (!existing) row.notificacoes.push(notice);
        notice.status_envio = 'enviando';
        return { data: { status: 'claimed', id: notice.id, claim_id: 'test-lease' } };
      }
      if (name === 'mark_gmail_reminder_sending') return { data: true };
      if (name === 'finish_gmail_reminder') {
        const notice = rows.flatMap((row) => row.notificacoes).find(({ id }) => id === params.p_id);
        notice.status_envio = params.p_status;
        return { data: true };
      }
      throw new Error(`Unexpected RPC ${name}`);
    },
  };
  const gmail = {
    async refresh() {
      calls.push({ name: 'refresh' });
      return failRefresh
        ? { status: 'reauthorization_required', code: 'invalid_grant', retryAfter: null }
        : { status: 'connected', email: sender, generation: 9, accessToken: 'mock' };
    },
    async send(_admin, _auth, raw) {
      calls.push({ name: 'send' });
      captured.push(Buffer.from(raw, 'base64url').toString('utf8'));
      return {
        status: uncertain ? 'incerto' : 'enviado', providerId: uncertain ? null : 'mock-message-id',
        code: uncertain ? 'delivery_uncertain' : null, retryAfter: null, message: null,
      };
    },
  };
  return { admin, gmail, calls, captured, config };
}

test('Cron retains its authenticated health endpoint and rejects unrelated methods', async () => {
  const url = 'https://example.invalid/functions/v1/bright-handler';
  const handler = createRemindersHandler({}, 'synthetic-cron-key');
  assert.equal((await handler(new Request(url))).status, 401);
  const headers = { 'x-cron-secret': 'synthetic-cron-key' };
  assert.deepEqual(await (await handler(new Request(url, { headers }))).json(), {
    status: 'ok', message: 'Send tracking reminders function is running.',
  });
  assert.equal((await handler(new Request(url, { method: 'DELETE', headers }))).status, 405);
});

test('internal reminders survive invalid_grant and keep their delivery pending', async () => {
  const due = declaration('due', [], { data: '29/11/2026' });
  const tooRecent = declaration('recent', [], { data: '01/12/2026' });
  const { admin, gmail, calls } = fixture([due, tooRecent], { failRefresh: true });
  const result = await processTrackingReminders(admin, gmail, now);
  assert.equal(result.summary.notificacoesCriadas, 1);
  assert.equal(result.summary.pendentes, 1);
  assert.equal(result.summary.aguardando, 1);
  assert.equal(due.notificacoes[0].status_envio, 'pendente');
  assert.deepEqual(calls.map(({ name }) => name), ['claim_gmail_reminder', 'finish_gmail_reminder', 'refresh']);
  assert.equal(tooRecent.notificacoes.length, 0);
});

test('turning off only email keeps internal reminders without obtaining a token', async () => {
  const due = declaration('due');
  const { admin, gmail, calls, config } = fixture([due], { emailEnabled: false });
  const result = await processTrackingReminders(admin, gmail, new Date('2026-12-03T15:00:00Z'));
  assert.equal(result.summary.notificacoesCriadas, 1);
  assert.equal(calls[0].params.p_email, null);
  assert.equal(calls.some(({ name }) => name === 'refresh' || name === 'send'), false);
  assert.deepEqual(await listGmailReminderCandidates(admin, 10), []);
  config.lembretes_ativos = false;
  assert.equal((await processTrackingReminders(admin, gmail)).processed, 0);
});

test('confirmed manual processing uses the saved candidate and records Gmail confirmation', async () => {
  const { admin, gmail, calls, captured } = fixture([declaration('old', [{ ...notification }])]);
  assert.deepEqual(await listGmailReminderCandidates(admin, 10), [{ id: notification.id }]);
  assert.deepEqual(await processGmailReminder(admin, notification.id, gmail), { status: 'sent' });
  assert.deepEqual(calls.map(({ name }) => name), ['refresh', 'claim_gmail_reminder', 'mark_gmail_reminder_sending', 'send', 'finish_gmail_reminder']);
  assert.equal(calls[2].params.p_token_generation, 9);
  assert.equal(calls[4].params.p_provider_id, 'mock-message-id');
  const [headers, body] = captured[0].split('\r\n\r\n');
  assert.match(headers, /To: logistica@example\.invalid/);
  assert.match(headers, /Reply-To: sender@example\.invalid/);
  assert.match(Buffer.from(body, 'base64').toString('utf8'), /Equipe São Lucas, de Timbó\/SC/);
  assert.deepEqual(await listGmailReminderCandidates(admin, 10), []);
});

test('parallel workers retain a single dispatch and preserve an uncertain result', async () => {
  const legacy = { ...notification, id: 'legacy', status_envio: 'erro_envio', gmail_delivery_managed: false };
  const { admin, gmail, calls } = fixture([
    declaration('old', [{ ...notification }]), declaration('legacy', [legacy]),
  ], { uncertain: true });
  const results = await Promise.all([
    processGmailReminder(admin, notification.id, gmail),
    processGmailReminder(admin, notification.id, gmail),
  ]);
  assert.deepEqual(results.map(({ status }) => status).sort(), ['deferred', 'uncertain']);
  assert.equal(calls.filter(({ name }) => name === 'send').length, 1);
  assert.equal((await processGmailReminder(admin, notification.id, gmail)).status, 'uncertain');
  assert.deepEqual(await listGmailReminderCandidates(admin, 10), []);
  assert.equal(legacy.status_envio, 'erro_envio');
});

test('a destination changed during authorization defers the reminder', async () => {
  const { admin, gmail, calls, config } = fixture([declaration('old', [{ ...notification }])]);
  const refresh = gmail.refresh;
  gmail.refresh = async () => {
    config.email_destino = 'new-logistica@example.invalid';
    return refresh();
  };
  assert.deepEqual(await processGmailReminder(admin, notification.id, gmail), {
    status: 'deferred', code: 'reminder_settings_changed',
  });
  assert.deepEqual(calls.map(({ name }) => name), ['refresh']);
});
