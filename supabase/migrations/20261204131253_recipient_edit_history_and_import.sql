-- updated_at was also stamped on INSERT and can be later than a legacy created_at.
-- Record the last actual UPDATE separately from both of those timestamps.
ALTER TABLE public.destinatarios ADD COLUMN last_edited_at timestamptz;

DO $backfill$
BEGIN
  -- Do this inside one transaction while holding the table lock acquired by ALTER TABLE.
  -- Updating attribution metadata must not create an audit event or stamp the migration runner.
  ALTER TABLE public.destinatarios DISABLE TRIGGER a_eb_authorship;
  ALTER TABLE public.destinatarios DISABLE TRIGGER eb_destinatarios_audit;

  WITH latest_event AS (
    SELECT DISTINCT ON (registro_id) *
    FROM public.eb_auditoria
    WHERE tabela = 'destinatarios' AND acao IN ('INSERT', 'UPDATE', 'DELETE')
    ORDER BY registro_id, created_at DESC, id
  ), verified AS (
    SELECT d.id, a.created_at, a.updated_by, a.updated_by_name
    FROM public.destinatarios AS d
    JOIN latest_event AS a
      ON a.registro_id = d.id::text AND a.created_at = d.updated_at AND a.acao = 'UPDATE'
    WHERE jsonb_typeof(a.detalhes -> 'depois') = 'object'
      AND to_jsonb(d) @> (
        (a.detalhes -> 'depois') - ARRAY[
          'created_at', 'created_by', 'created_by_name',
          'updated_at', 'updated_by', 'updated_by_name', 'last_edited_at'
        ]
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.eb_auditoria other
        WHERE other.tabela = a.tabela AND other.registro_id = a.registro_id
          AND other.created_at = a.created_at AND other.id <> a.id
      )
  )
  UPDATE public.destinatarios AS d
  SET last_edited_at = v.created_at,
      updated_by = CASE WHEN nullif(btrim(d.updated_by_name), '') IS NULL
                         AND d.updated_by IS NULL AND nullif(btrim(v.updated_by_name), '') IS NOT NULL
                        THEN v.updated_by ELSE d.updated_by END,
      updated_by_name = CASE WHEN nullif(btrim(d.updated_by_name), '') IS NULL
                              AND v.updated_by IS NOT NULL AND (d.updated_by IS NULL OR d.updated_by = v.updated_by)
                              AND nullif(btrim(v.updated_by_name), '') IS NOT NULL
                             THEN v.updated_by_name ELSE d.updated_by_name END
  FROM verified AS v
  WHERE d.id = v.id;

  ALTER TABLE public.destinatarios ENABLE TRIGGER eb_destinatarios_audit;
  ALTER TABLE public.destinatarios ENABLE TRIGGER a_eb_authorship;
END $backfill$;

CREATE FUNCTION eb_audit_private.stamp_recipient_last_edit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  -- This runs after a_eb_authorship and before eb_destinatarios_audit, so
  -- the editor, the time shown in the app and the audit snapshot agree.
  NEW.last_edited_at := CASE WHEN TG_OP = 'UPDATE' THEN NEW.updated_at END;
  RETURN NEW;
END $function$;

REVOKE ALL ON FUNCTION eb_audit_private.stamp_recipient_last_edit() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER b_eb_recipient_last_edit
BEFORE INSERT OR UPDATE ON public.destinatarios
FOR EACH ROW EXECUTE FUNCTION eb_audit_private.stamp_recipient_last_edit();

-- Import all rows in one transaction with the same RLS as direct writes.
-- Only recipient fields are accepted. Missing fields on updates keep their DB values.
CREATE FUNCTION public.import_destinatarios(p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  saved jsonb;
  saved_count integer;
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'A importação deve conter uma lista de destinatários.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rows) AS r(row)
    WHERE jsonb_typeof(r.row) <> 'object' OR nullif(btrim(r.row ->> 'nome'), '') IS NULL
  ) THEN
    RAISE EXCEPTION 'O nome é obrigatório em todas as linhas da importação.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rows) AS r(row)
    WHERE r.row ->> 'id' IS NOT NULL
    GROUP BY (r.row ->> 'id')::uuid HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Há mais de uma linha para o mesmo destinatário. Mantenha apenas uma.' USING ERRCODE = '22023';
  END IF;

  WITH incoming AS (
    SELECT * FROM jsonb_to_recordset(p_rows) AS r(
      id uuid, nome text, cpf_cnpj text, cep text, endereco text, numero text,
      complemento text, bairro text, cidade text, uf text, categorias text[]
    )
  ), inserted AS (
    INSERT INTO public.destinatarios
      (nome, cpf_cnpj, cep, endereco, numero, complemento, bairro, cidade, uf, categorias)
    SELECT btrim(nome), cpf_cnpj, cep, endereco, numero, coalesce(complemento, ''),
      bairro, cidade, uf, coalesce(categorias, '{}')
    FROM incoming WHERE id IS NULL
    RETURNING *
  ), edited AS (
    UPDATE public.destinatarios AS d SET
      nome = btrim(r.nome), cpf_cnpj = coalesce(r.cpf_cnpj, d.cpf_cnpj), cep = coalesce(r.cep, d.cep),
      endereco = coalesce(r.endereco, d.endereco), numero = coalesce(r.numero, d.numero),
      complemento = coalesce(r.complemento, d.complemento), bairro = coalesce(r.bairro, d.bairro),
      cidade = coalesce(r.cidade, d.cidade), uf = coalesce(r.uf, d.uf),
      categorias = coalesce(r.categorias, d.categorias)
    FROM incoming AS r WHERE r.id = d.id
    RETURNING d.*
  ), result AS (
    SELECT * FROM inserted
    UNION ALL
    SELECT * FROM edited
  )
  SELECT coalesce(jsonb_agg(to_jsonb(result)), '[]'::jsonb), count(*)
    INTO saved, saved_count FROM result;

  IF saved_count <> jsonb_array_length(p_rows) THEN
    RAISE EXCEPTION 'Um destinatário da importação não foi encontrado ou não pode ser alterado.' USING ERRCODE = '42501';
  END IF;
  RETURN saved;
END $function$;

REVOKE ALL ON FUNCTION public.import_destinatarios(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.import_destinatarios(jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';
