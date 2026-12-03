-- Keep the deployed single-account token and state tables, including their existing rows.
create table if not exists public.gmail_oauth_tokens (
  id smallint primary key default 1 check (id = 1),
  email text not null,
  refresh_token text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.gmail_oauth_states (
  state text primary key,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

alter table public.gmail_oauth_tokens
  add column token_generation bigint not null default 0,
  add column integration_status text not null default 'connected'
    check (integration_status in ('connected', 'reauthorization_required', 'temporary_error', 'configuration_error', 'disconnected')),
  add column last_successful_refresh_at timestamptz,
  add column last_checked_at timestamptz,
  add column last_error_code text,
  add column consecutive_failures integer not null default 0,
  add column retry_after timestamptz,
  add column refresh_lease_id uuid,
  add column refresh_lease_until timestamptz;

alter table public.gmail_oauth_states
  add column admin_id uuid,
  add column code_verifier text,
  add column sender_email text,
  add column token_generation bigint;

alter table public.gmail_oauth_tokens enable row level security;
alter table public.gmail_oauth_states enable row level security;
revoke all on public.gmail_oauth_tokens, public.gmail_oauth_states from public, anon, authenticated;
grant select, insert, update, delete on public.gmail_oauth_tokens, public.gmail_oauth_states to service_role;
create index gmail_oauth_states_expiry_idx on public.gmail_oauth_states (expires_at);

create function public.gmail_create_oauth_state(
  p_state_hash text, p_admin_id uuid, p_code_verifier text, p_sender_email text, p_token_generation bigint
) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  if p_state_hash is null or p_state_hash !~ '^[a-f0-9]{64}$'
     or p_code_verifier is null or p_code_verifier !~ '^[a-zA-Z0-9_-]{43}$'
     or nullif(btrim(p_sender_email), '') is null
     or p_token_generation is distinct from coalesce((
       select t.token_generation from public.gmail_oauth_tokens t where t.id = 1
     ), 0)
     or exists (
       select 1 from public.gmail_oauth_tokens t where t.id = 1 and lower(t.email) <> lower(p_sender_email)
     )
  then
    return false;
  end if;
  perform 1 from public.app_users
    where id = p_admin_id and status = 'active' and role in ('admin', 'master') for share;
  if not found then return false; end if;

  delete from public.gmail_oauth_states where expires_at <= clock_timestamp();
  insert into public.gmail_oauth_states(state, expires_at, admin_id, code_verifier, sender_email, token_generation)
  values (p_state_hash, clock_timestamp() + interval '10 minutes', p_admin_id,
          p_code_verifier, lower(p_sender_email), p_token_generation)
  on conflict (state) do nothing;
  return found;
end;
$$;

create function public.gmail_consume_oauth_state(p_state_hash text)
returns table (admin_id uuid, code_verifier text, sender_email text, token_generation bigint)
language sql security invoker set search_path = '' as $$
  delete from public.gmail_oauth_states s
  where s.state = p_state_hash
    and s.expires_at > clock_timestamp()
    and s.admin_id is not null
    and s.code_verifier is not null
    and s.sender_email is not null
    and s.token_generation is not null
  returning s.admin_id, s.code_verifier, s.sender_email, s.token_generation;
$$;

create function public.gmail_commit_authorization(
  p_token_generation bigint, p_email text, p_refresh_token text, p_admin_id uuid
) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  if nullif(btrim(p_email), '') is null or p_token_generation is null
     or (p_refresh_token is not null and btrim(p_refresh_token) = '') then
    return false;
  end if;
  perform 1 from public.app_users
    where id = p_admin_id and status = 'active' and role in ('admin', 'master') for share;
  if not found then return false; end if;

  update public.gmail_oauth_tokens as t set
    refresh_token = coalesce(p_refresh_token, t.refresh_token),
    updated_at = clock_timestamp(),
    token_generation = t.token_generation + 1,
    integration_status = 'connected',
    last_successful_refresh_at = clock_timestamp(),
    last_checked_at = clock_timestamp(),
    last_error_code = null,
    consecutive_failures = 0,
    retry_after = null,
    refresh_lease_id = null,
    refresh_lease_until = null
  where t.id = 1 and t.token_generation = p_token_generation and lower(t.email) = lower(p_email)
    and nullif(btrim(coalesce(p_refresh_token, t.refresh_token)), '') is not null;
  if found then return true; end if;

  if p_token_generation = 0 and p_refresh_token is not null then
    insert into public.gmail_oauth_tokens (
      id, email, refresh_token, token_generation, last_successful_refresh_at, last_checked_at
    ) values (1, lower(p_email), p_refresh_token, 1, clock_timestamp(), clock_timestamp())
    on conflict (id) do nothing;
    return found;
  end if;
  return false;
end;
$$;

create function public.claim_gmail_refresh(p_probe boolean default false)
returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  account public.gmail_oauth_tokens%rowtype;
  at_time timestamptz := clock_timestamp();
  blocked_status text;
  lease_id uuid := gen_random_uuid();
begin
  select * into account from public.gmail_oauth_tokens where id = 1 for update;
  if not found or nullif(btrim(account.refresh_token), '') is null then
    return jsonb_build_object('status', 'disconnected', 'error_code', 'missing_token');
  end if;

  blocked_status := case
    when account.integration_status in ('reauthorization_required', 'disconnected') then account.integration_status
    when account.refresh_lease_until > at_time then 'busy'
    when account.retry_after > at_time then account.integration_status
    when account.integration_status in ('configuration_error', 'temporary_error')
      and (account.integration_status = 'configuration_error' or account.retry_after is null)
      and (not coalesce(p_probe, false) or account.last_checked_at > at_time - interval '1 minute')
      then account.integration_status
  end;
  if blocked_status is not null then
    return jsonb_build_object('status', blocked_status, 'error_code', account.last_error_code,
      'retry_after', account.retry_after, 'consecutive_failures', account.consecutive_failures);
  end if;

  update public.gmail_oauth_tokens set
    refresh_lease_id = lease_id,
    refresh_lease_until = at_time + interval '45 seconds',
    last_checked_at = at_time
  where id = 1;
  return jsonb_build_object('status', 'ready', 'email', account.email, 'refresh_token', account.refresh_token,
    'token_generation', account.token_generation, 'lease_id', lease_id, 'consecutive_failures', account.consecutive_failures);
end;
$$;

create function public.complete_gmail_refresh(
  p_lease_id uuid, p_token_generation bigint, p_status text, p_error_code text, p_retry_after timestamptz
) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  if p_status is null or p_status not in ('connected', 'reauthorization_required', 'temporary_error', 'configuration_error') then
    raise exception 'Invalid Gmail refresh outcome' using errcode = '22023';
  end if;
  update public.gmail_oauth_tokens as t set
    integration_status = p_status,
    last_checked_at = clock_timestamp(),
    last_successful_refresh_at = case when p_status = 'connected' then clock_timestamp() else t.last_successful_refresh_at end,
    last_error_code = case when p_status = 'connected' then null else left(p_error_code, 80) end,
    consecutive_failures = case when p_status = 'connected' then 0 else least(t.consecutive_failures + 1, 100) end,
    retry_after = case when p_status = 'temporary_error' and t.consecutive_failures < 4 then
      greatest(p_retry_after, clock_timestamp() + least(interval '15 minutes', interval '30 seconds' * power(2, t.consecutive_failures))) end,
    refresh_lease_id = null,
    refresh_lease_until = null
  where t.id = 1 and t.token_generation = p_token_generation and t.refresh_lease_id = p_lease_id;
  if found then return true; end if;
  return false;
end;
$$;

create function public.record_gmail_send_failure(
  p_token_generation bigint, p_status text, p_error_code text, p_retry_after timestamptz
) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  if p_status is null or p_status not in ('temporary_error', 'configuration_error') then
    raise exception 'Invalid Gmail send failure' using errcode = '22023';
  end if;
  update public.gmail_oauth_tokens as t set
    integration_status = p_status,
    last_checked_at = clock_timestamp(),
    last_error_code = left(p_error_code, 80),
    consecutive_failures = least(t.consecutive_failures + 1, 100),
    retry_after = case when p_status = 'temporary_error' then
      greatest(t.retry_after, p_retry_after, clock_timestamp() + interval '30 seconds') end,
    -- An overlapping refresh must not overwrite a send-side signal from this token generation.
    refresh_lease_id = null,
    refresh_lease_until = null
  where t.id = 1 and t.token_generation = p_token_generation
    and (t.integration_status in ('connected', 'temporary_error') or t.integration_status = p_status);
  return found;
end;
$$;

-- Keep queue ownership outside browser control while preserving the notification read and mark-read actions.
revoke insert, update, delete, truncate, references, trigger on public.notificacoes from public, anon, authenticated;
grant update (data_leitura) on public.notificacoes to authenticated;
grant select, insert, update, delete on public.notificacoes to service_role;

alter table public.rastreio_emails
  add column gmail_claim_id uuid,
  add column gmail_claim_until timestamptz,
  add column gmail_dispatch_started_at timestamptz,
  add column gmail_attempts integer not null default 0,
  add column gmail_error_code text,
  add column gmail_retry_after timestamptz,
  add column gmail_message_id text;

alter table public.notificacoes
  add column gmail_delivery_managed boolean not null default false,
  add column gmail_claim_id uuid,
  add column gmail_claim_until timestamptz,
  add column gmail_dispatch_started_at timestamptz,
  add column gmail_attempts integer not null default 0,
  add column gmail_error_code text,
  add column gmail_retry_after timestamptz,
  add column gmail_message_id text;

create index gmail_reminder_history_idx on public.notificacoes (declaracao_id, created_at desc, id)
  where tipo_notificacao = 'lembrete_rastreio';

create function public.gmail_tracking_eligible(p_job public.rastreio_emails, p_at timestamptz)
returns boolean
language sql immutable security invoker set search_path = '' as $$
  select case
    when (p_job).status = 'pendente' then (p_job).gmail_attempts < 5
      and ((p_job).gmail_retry_after is null or (p_job).gmail_retry_after <= p_at)
    when (p_job).status = 'enviando' then
      (p_job).gmail_attempts < 5 and (p_job).gmail_claim_until <= p_at and (p_job).gmail_dispatch_started_at is null
    when (p_job).status = 'erro' then
      (p_job).gmail_attempts < 5 and (
        (p_job).gmail_retry_after <= p_at
        or ((p_job).gmail_error_code is null and (p_job).erro = 'A autorização do Gmail precisa ser renovada.')
      )
    else false
  end;
$$;

create function public.claim_gmail_tracking(p_id uuid)
returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  job public.rastreio_emails%rowtype;
  account public.gmail_oauth_tokens%rowtype;
  at_time timestamptz := clock_timestamp();
begin
  select * into job from public.rastreio_emails where id = p_id for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;

  -- Older senders wrote 'enviando' before any provider request and did not record that boundary.
  if job.status = 'enviando'
     and (job.gmail_claim_until is null or (job.gmail_claim_until <= at_time and job.gmail_dispatch_started_at is not null)) then
    update public.rastreio_emails set status = 'incerto', erro = 'O Gmail não confirmou o resultado deste envio.',
      gmail_error_code = 'delivery_uncertain'
    where id = p_id;
    return jsonb_build_object('status', 'incerto');
  end if;

  if not coalesce(public.gmail_tracking_eligible(job, at_time), false) then
    return jsonb_build_object('status', job.status, 'error_code', job.gmail_error_code, 'retry_after', job.gmail_retry_after);
  end if;

  select * into account from public.gmail_oauth_tokens where id = 1;
  if not found or nullif(btrim(account.refresh_token), '') is null then
    return jsonb_build_object('status', 'disconnected', 'error_code', 'missing_token');
  end if;
  if account.integration_status in ('reauthorization_required', 'configuration_error', 'disconnected') or
     (account.integration_status = 'temporary_error' and (account.retry_after is null or account.retry_after > at_time)) then
    return jsonb_build_object('status', account.integration_status, 'error_code', account.last_error_code, 'retry_after', account.retry_after);
  end if;
  if job.status = 'erro' and job.gmail_error_code is null and account.last_successful_refresh_at is null then
    return jsonb_build_object('status', 'reauthorization_required', 'error_code', 'invalid_grant');
  end if;

  update public.rastreio_emails set status = 'enviando', gmail_claim_id = gen_random_uuid(),
    gmail_claim_until = at_time + interval '3 minutes', gmail_dispatch_started_at = null
  where id = p_id returning * into job;
  return to_jsonb(job) || jsonb_build_object('status', 'claimed', 'claim_id', job.gmail_claim_id);
end;
$$;

create function public.claim_gmail_reminder(p_declaracao_id uuid, p_conteudo text, p_email text)
returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  declaration public.declaracoes%rowtype;
  reminder public.notificacoes%rowtype;
  at_time timestamptz := clock_timestamp();
begin
  -- A declaration lock serializes both function entry points, including the first reminder insert.
  select * into declaration from public.declaracoes where id = p_declaracao_id for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if declaration.lembrete_rastreio_enviado then return jsonb_build_object('status', 'enviado'); end if;
  if declaration.deleted_at is not null or declaration.status in ('cancelado', 'devolvido')
     or nullif(btrim(declaration.codigo_rastreio), '') is not null then
    return jsonb_build_object('status', 'ignorado');
  end if;

  if exists (
    select 1 from public.notificacoes n where n.declaracao_id = p_declaracao_id
      and n.tipo_notificacao = 'lembrete_rastreio' and n.status_envio = 'enviado'
  ) then return jsonb_build_object('status', 'enviado'); end if;
  if exists (
    select 1 from public.notificacoes n where n.declaracao_id = p_declaracao_id
      and n.tipo_notificacao = 'lembrete_rastreio' and
      (n.status_envio = 'incerto' or (not n.gmail_delivery_managed and n.status_envio is distinct from 'ignorado'))
  ) then return jsonb_build_object('status', 'incerto'); end if;

  select * into reminder from public.notificacoes n where n.declaracao_id = p_declaracao_id
    and n.tipo_notificacao = 'lembrete_rastreio' and n.status_envio is distinct from 'ignorado'
    order by n.created_at desc nulls last, n.id limit 1 for update;
  if not found then
    insert into public.notificacoes (
      declaracao_id, tipo_notificacao, conteudo, destinatario_email, status_envio, data_envio, gmail_delivery_managed
    ) values (p_declaracao_id, 'lembrete_rastreio', p_conteudo, p_email, 'pendente', null, true)
    returning * into reminder;
  end if;

  if reminder.status_envio = 'enviando' then
    if reminder.gmail_claim_until > at_time then return jsonb_build_object('status', 'enviando'); end if;
    if reminder.gmail_dispatch_started_at is not null then
      update public.notificacoes set status_envio = 'incerto', gmail_error_code = 'delivery_uncertain' where id = reminder.id;
      return jsonb_build_object('status', 'incerto');
    end if;
  end if;
  if reminder.gmail_attempts >= 5 or reminder.gmail_retry_after > at_time
     or (reminder.status_envio = 'erro_envio' and reminder.gmail_retry_after is null) then
    return jsonb_build_object('status', reminder.status_envio, 'error_code', reminder.gmail_error_code,
      'retry_after', reminder.gmail_retry_after);
  end if;

  update public.notificacoes set status_envio = 'enviando', gmail_claim_id = gen_random_uuid(),
    gmail_claim_until = at_time + interval '3 minutes', gmail_dispatch_started_at = null,
    conteudo = p_conteudo, destinatario_email = p_email
  where id = reminder.id returning * into reminder;
  return to_jsonb(reminder) || jsonb_build_object('status', 'claimed', 'claim_id', reminder.gmail_claim_id);
end;
$$;

create function public.gmail_take_send_slot(p_token_generation bigint)
returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  -- This lock is held through the dispatch marker write in the calling transaction.
  perform 1 from public.gmail_oauth_tokens where id = 1 and token_generation = p_token_generation
    and integration_status = 'connected' for update;
  if not found then return false; end if;
  return not exists (
    select 1 from public.rastreio_emails where status = 'enviando' and gmail_dispatch_started_at is not null
      and gmail_claim_until > clock_timestamp()
  ) and not exists (
    select 1 from public.notificacoes where status_envio = 'enviando' and gmail_dispatch_started_at is not null
      and gmail_claim_until > clock_timestamp()
  );
end;
$$;

create function public.mark_gmail_tracking_sending(p_id uuid, p_claim_id uuid, p_token_generation bigint)
returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  if not public.gmail_take_send_slot(p_token_generation) then return false; end if;
  update public.rastreio_emails q set gmail_dispatch_started_at = clock_timestamp(), gmail_attempts = q.gmail_attempts + 1
  where q.id = p_id and q.status = 'enviando' and q.gmail_claim_id = p_claim_id
    and q.gmail_claim_until > clock_timestamp() and q.gmail_dispatch_started_at is null
    and exists (select 1 from public.declaracoes d where d.id = q.declaracao_id and d.deleted_at is null
      and d.status not in ('cancelado', 'devolvido') and d.responsavel_email = q.email and d.codigo_rastreio = q.codigo);
  return found;
end;
$$;

create function public.mark_gmail_reminder_sending(p_id uuid, p_claim_id uuid, p_token_generation bigint)
returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  if not public.gmail_take_send_slot(p_token_generation) then return false; end if;
  update public.notificacoes n set gmail_dispatch_started_at = clock_timestamp(), gmail_attempts = n.gmail_attempts + 1
  where n.id = p_id and n.tipo_notificacao = 'lembrete_rastreio' and n.status_envio = 'enviando' and n.gmail_claim_id = p_claim_id
    and n.gmail_claim_until > clock_timestamp() and n.gmail_dispatch_started_at is null
    and exists (select 1 from public.declaracoes d where d.id = n.declaracao_id and d.deleted_at is null
      and d.status not in ('cancelado', 'devolvido') and not coalesce(d.lembrete_rastreio_enviado, false)
      and nullif(btrim(d.codigo_rastreio), '') is null);
  return found;
end;
$$;

create function public.finish_gmail_tracking(
  p_id uuid, p_claim_id uuid, p_status text, p_error_code text, p_message text,
  p_retry_after timestamptz, p_provider_id text
) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  if p_status is null or p_status not in ('pendente', 'enviado', 'erro', 'incerto') then
    raise exception 'Invalid tracking email outcome' using errcode = '22023';
  end if;

  update public.rastreio_emails q set
    status = case when p_status = 'pendente' and q.gmail_attempts >= 5 then 'erro' else p_status end,
    erro = case when p_status <> 'enviado' then left(p_message, 240) end,
    enviado_em = case when p_status = 'enviado' then clock_timestamp() end,
    gmail_error_code = case when p_status <> 'enviado' then left(p_error_code, 80) end,
    gmail_retry_after = case when p_status in ('erro', 'pendente') and p_retry_after is not null
      and q.gmail_attempts < 5 then
      greatest(p_retry_after, clock_timestamp() + least(interval '15 minutes', interval '30 seconds' * power(2, q.gmail_attempts))) end,
    gmail_attempts = q.gmail_attempts + case when p_status = 'erro' and p_retry_after is not null
      and q.gmail_dispatch_started_at is null then 1 else 0 end,
    gmail_message_id = case when p_status in ('enviado', 'incerto') then left(p_provider_id, 160) end,
    gmail_claim_id = null,
    gmail_claim_until = null
  where q.id = p_id and q.gmail_claim_id = p_claim_id
    and (q.status = 'enviando' or (q.status = 'incerto' and p_status in ('incerto', 'enviado')))
    and (p_status <> 'enviado' or (q.gmail_dispatch_started_at is not null and nullif(p_provider_id, '') is not null));
  return found;
end;
$$;

create function public.finish_gmail_reminder(
  p_id uuid, p_claim_id uuid, p_status text, p_error_code text, p_message text,
  p_retry_after timestamptz, p_provider_id text
) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare declaration_id uuid;
begin
  if p_status is null or p_status not in ('pendente', 'enviado', 'erro_envio', 'incerto') then
    raise exception 'Invalid tracking reminder outcome' using errcode = '22023';
  end if;

  select n.declaracao_id into declaration_id from public.notificacoes n
    where n.id = p_id and n.tipo_notificacao = 'lembrete_rastreio';
  if not found then return false; end if;
  perform 1 from public.declaracoes where id = declaration_id for update;
  if not found then return false; end if;

  update public.notificacoes n set
    status_envio = case when p_status = 'pendente' and n.gmail_attempts >= 5 then 'erro_envio' else p_status end,
    data_envio = case when p_status = 'enviado' then clock_timestamp() end,
    gmail_error_code = case when p_status <> 'enviado' then left(p_error_code, 80) end,
    gmail_retry_after = case when p_status in ('erro_envio', 'pendente') and p_retry_after is not null
      and n.gmail_attempts < 5 then
      greatest(p_retry_after, clock_timestamp() + least(interval '15 minutes', interval '30 seconds' * power(2, n.gmail_attempts))) end,
    gmail_attempts = n.gmail_attempts + case when p_status = 'erro_envio' and p_retry_after is not null
      and n.gmail_dispatch_started_at is null then 1 else 0 end,
    gmail_message_id = case when p_status in ('enviado', 'incerto') then left(p_provider_id, 160) end,
    gmail_claim_id = null,
    gmail_claim_until = null
  where n.id = p_id and n.gmail_claim_id = p_claim_id and n.gmail_delivery_managed
    and (n.status_envio = 'enviando' or (n.status_envio = 'incerto' and p_status in ('incerto', 'enviado')))
    and (p_status <> 'enviado' or (n.gmail_dispatch_started_at is not null and nullif(p_provider_id, '') is not null));

  if not found then return false; end if;
  if p_status = 'enviado' then
    update public.declaracoes set lembrete_rastreio_enviado = true, data_lembrete_rastreio = clock_timestamp()
    where id = declaration_id;
  end if;
  return true;
end;
$$;

create function public.list_gmail_tracking_candidates(p_limit integer default 10)
returns table (id uuid)
language sql stable security invoker set search_path = '' as $$
  select q.id
  from public.rastreio_emails q
  join public.gmail_oauth_tokens t on t.id = 1
  where t.integration_status = 'connected' and nullif(btrim(t.refresh_token), '') is not null
    and t.last_successful_refresh_at is not null
    and public.gmail_tracking_eligible(q, statement_timestamp())
  order by q.created_at, q.id
  limit greatest(1, least(coalesce(p_limit, 10), 20));
$$;

create function public.gmail_integration_summary()
returns jsonb
language sql stable security invoker set search_path = '' as $$
  with tracking as (
    select count(*) filter (where status in ('pendente', 'enviando')) as pending_count,
      count(*) filter (where status = 'erro') as error_count,
      count(*) filter (where status = 'incerto' or (status = 'enviando' and
        (gmail_claim_until is null or (gmail_claim_until <= statement_timestamp() and gmail_dispatch_started_at is not null)))) as uncertain_count,
      count(*) filter (where public.gmail_tracking_eligible(q, statement_timestamp())) as eligible_count,
      max(enviado_em) filter (where status = 'enviado') as last_sent
    from public.rastreio_emails q
  ), reminder as (
    select count(*) filter (where gmail_delivery_managed and status_envio in ('pendente', 'enviando')) as pending_count,
      count(*) filter (where status_envio = 'erro_envio') as error_count,
      count(*) filter (where status_envio = 'incerto' or
        (not gmail_delivery_managed and status_envio in ('pendente', 'erro_envio')) or
        (status_envio = 'enviando' and gmail_claim_until <= statement_timestamp() and gmail_dispatch_started_at is not null)) as uncertain_count,
      max(data_envio) filter (where status_envio = 'enviado') as last_sent
    from public.notificacoes where tipo_notificacao = 'lembrete_rastreio'
  )
  select jsonb_build_object(
    'status', case when nullif(btrim(t.refresh_token), '') is null then 'disconnected' else t.integration_status end,
    'email', t.email,
    'last_successful_refresh_at', t.last_successful_refresh_at,
    'last_checked_at', t.last_checked_at,
    'last_error_code', t.last_error_code,
    'consecutive_failures', coalesce(t.consecutive_failures, 0),
    'retry_after', t.retry_after,
    'last_confirmed_send_at', greatest(tracking.last_sent, reminder.last_sent),
    'pending_count', tracking.pending_count,
    'error_count', tracking.error_count,
    'uncertain_count', tracking.uncertain_count,
    'eligible_count', case when t.integration_status = 'connected' and t.last_successful_refresh_at is not null
      then tracking.eligible_count else 0 end,
    'reminder_pending_count', reminder.pending_count,
    'reminder_error_count', reminder.error_count,
    'reminder_uncertain_count', reminder.uncertain_count
  )
  from tracking cross join reminder left join public.gmail_oauth_tokens t on t.id = 1;
$$;

revoke execute on function
  public.gmail_create_oauth_state(text, uuid, text, text, bigint),
  public.gmail_consume_oauth_state(text),
  public.gmail_commit_authorization(bigint, text, text, uuid),
  public.claim_gmail_refresh(boolean),
  public.complete_gmail_refresh(uuid, bigint, text, text, timestamptz),
  public.record_gmail_send_failure(bigint, text, text, timestamptz),
  public.gmail_tracking_eligible(public.rastreio_emails, timestamptz),
  public.claim_gmail_tracking(uuid),
  public.claim_gmail_reminder(uuid, text, text),
  public.gmail_take_send_slot(bigint),
  public.mark_gmail_tracking_sending(uuid, uuid, bigint),
  public.mark_gmail_reminder_sending(uuid, uuid, bigint),
  public.finish_gmail_tracking(uuid, uuid, text, text, text, timestamptz, text),
  public.finish_gmail_reminder(uuid, uuid, text, text, text, timestamptz, text),
  public.list_gmail_tracking_candidates(integer),
  public.gmail_integration_summary()
from public, anon, authenticated;

grant execute on function
  public.gmail_create_oauth_state(text, uuid, text, text, bigint),
  public.gmail_consume_oauth_state(text),
  public.gmail_commit_authorization(bigint, text, text, uuid),
  public.claim_gmail_refresh(boolean),
  public.complete_gmail_refresh(uuid, bigint, text, text, timestamptz),
  public.record_gmail_send_failure(bigint, text, text, timestamptz),
  public.gmail_tracking_eligible(public.rastreio_emails, timestamptz),
  public.claim_gmail_tracking(uuid),
  public.claim_gmail_reminder(uuid, text, text),
  public.gmail_take_send_slot(bigint),
  public.mark_gmail_tracking_sending(uuid, uuid, bigint),
  public.mark_gmail_reminder_sending(uuid, uuid, bigint),
  public.finish_gmail_tracking(uuid, uuid, text, text, text, timestamptz, text),
  public.finish_gmail_reminder(uuid, uuid, text, text, text, timestamptz, text),
  public.list_gmail_tracking_candidates(integer),
  public.gmail_integration_summary()
to service_role;

notify pgrst, 'reload schema';
