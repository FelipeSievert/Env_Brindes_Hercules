-- Run in an isolated database with two active app_users and a linked recipient fixture.
BEGIN;

SELECT set_config('test.recipient_creator',
  (SELECT min(id::text) FROM public.app_users WHERE status = 'active'), true);
SELECT set_config('test.recipient_editor',
  (SELECT max(id::text) FROM public.app_users WHERE status = 'active'), true);
SELECT set_config('test.linked_recipient',
  (SELECT min(destinatario_id::text) FROM public.declaracoes), true);
DO $preconditions$
BEGIN
  IF current_setting('test.recipient_creator') = current_setting('test.recipient_editor')
     OR current_setting('test.recipient_creator') = ''
     OR current_setting('test.linked_recipient') = '' THEN
    RAISE EXCEPTION 'Crie dois usuários ativos e uma declaração vinculada antes de executar este teste.';
  END IF;
END $preconditions$;

SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', current_setting('test.recipient_creator'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $create$
DECLARE
  recipient public.destinatarios;
BEGIN
  INSERT INTO public.destinatarios(nome, categorias, created_by, updated_by, last_edited_at)
  VALUES ('__destinatario_teste__', ARRAY['Varejo'], gen_random_uuid(), gen_random_uuid(), '2000-01-01')
  RETURNING * INTO recipient;
  IF recipient.created_by IS DISTINCT FROM auth.uid()
    OR recipient.updated_by IS DISTINCT FROM auth.uid()
    OR recipient.last_edited_at IS NOT NULL OR recipient.created_at IS DISTINCT FROM statement_timestamp() THEN
    RAISE EXCEPTION 'O cadastro não registrou a autoria, ou registrou uma edição fictícia.';
  END IF;
  PERFORM set_config('test.created_recipient', recipient.id::text, true);
END $create$;
RESET ROLE;

SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', current_setting('test.recipient_editor'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $edit_and_import$
DECLARE
  target_id uuid := current_setting('test.created_recipient')::uuid;
  recipient public.destinatarios;
  imported jsonb;
BEGIN
  UPDATE public.destinatarios
  SET cidade = 'Timbó', updated_by = gen_random_uuid(), last_edited_at = '2000-01-01'
  WHERE id = target_id RETURNING * INTO recipient;
  IF recipient.created_by::text IS DISTINCT FROM current_setting('test.recipient_creator')
    OR recipient.updated_by IS DISTINCT FROM auth.uid()
    OR recipient.last_edited_at IS DISTINCT FROM statement_timestamp() THEN
    RAISE EXCEPTION 'A edição perdeu o criador ou aceitou dados de auditoria do cliente.';
  END IF;

  imported := public.import_destinatarios(jsonb_build_array(
    jsonb_build_object('nome', '__destinatario_importado__', 'last_edited_at', '2000-01-01'),
    jsonb_build_object('id', target_id, 'nome', '__destinatario_editado__', 'cep', '01234567')
  ));
  IF jsonb_array_length(imported) <> 2 OR NOT EXISTS (
    SELECT 1 FROM public.destinatarios
    WHERE id = target_id AND cidade = 'Timbó' AND categorias = ARRAY['Varejo']
      AND cep = '01234567' AND updated_by = auth.uid() AND created_by <> updated_by
  ) OR NOT EXISTS (
    SELECT 1 FROM public.destinatarios
    WHERE nome = '__destinatario_importado__' AND created_by = auth.uid() AND last_edited_at IS NULL
  ) THEN
    RAISE EXCEPTION 'A importação perdeu campos, vínculos ou autoria.';
  END IF;

  BEGIN
    PERFORM public.import_destinatarios(jsonb_build_array(
      jsonb_build_object('nome', '__nao_deve_persistir__'),
      jsonb_build_object('id', gen_random_uuid(), 'nome', '__destinatario_inexistente__')
    ));
    RAISE EXCEPTION 'A importação aceitou um ID inexistente.';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM public.destinatarios WHERE nome = '__nao_deve_persistir__') THEN
    RAISE EXCEPTION 'A importação salvou apenas parte do lote.';
  END IF;

  BEGIN
    DELETE FROM public.destinatarios WHERE id = current_setting('test.linked_recipient')::uuid;
    RAISE EXCEPTION 'A exclusão aceitou um destinatário vinculado.';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  DELETE FROM public.destinatarios WHERE id = target_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'O destinatário de teste não foi excluído.'; END IF;
END $edit_and_import$;
RESET ROLE;

DO $history$
DECLARE
  target_id text := current_setting('test.created_recipient');
  editor_id text := current_setting('test.recipient_editor');
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.eb_auditoria
    WHERE tabela = 'destinatarios' AND registro_id = target_id AND acao = 'UPDATE'
      AND created_by::text = editor_id AND updated_by::text = editor_id
      AND (detalhes -> 'depois' ->> 'last_edited_at')::timestamptz = created_at
  ) OR NOT EXISTS (
    SELECT 1 FROM public.eb_auditoria
    WHERE tabela = 'destinatarios' AND registro_id = target_id AND acao = 'DELETE'
      AND created_by::text = editor_id
  ) THEN RAISE EXCEPTION 'O histórico não registrou o editor, a exclusão ou o horário corretos.'; END IF;
  IF has_function_privilege('anon', 'public.import_destinatarios(jsonb)', 'execute')
    OR has_table_privilege('authenticated', 'public.eb_auditoria', 'select') THEN
    RAISE EXCEPTION 'A migração ampliou o acesso à auditoria ou a usuários anônimos.';
  END IF;
END $history$;

SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $no_access$
BEGIN
  BEGIN
    PERFORM public.import_destinatarios('[{"nome":"__sem_acesso__"}]');
    RAISE EXCEPTION 'Uma conta sem acesso gravou destinatários.';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $no_access$;
RESET ROLE;
ROLLBACK;
