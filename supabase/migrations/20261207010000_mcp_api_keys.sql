-- 🤖 Claves para el MCP de DCANP (conectar Claude u otra IA a la cuenta del usuario).
-- Sólo se guarda el hash; la clave se muestra una sola vez al crearla.
CREATE TABLE IF NOT EXISTS public.mcp_api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  label text NOT NULL DEFAULT 'Claude',
  key_hash text NOT NULL UNIQUE,
  key_hint text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
ALTER TABLE public.mcp_api_keys ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "own mcp keys read" ON public.mcp_api_keys;
CREATE POLICY "own mcp keys read" ON public.mcp_api_keys FOR SELECT TO authenticated USING (user_id = auth.uid());
REVOKE INSERT, UPDATE, DELETE ON public.mcp_api_keys FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_mcp_key(p_label text DEFAULT 'Claude')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions', 'pg_temp' AS $function$
DECLARE
  k text;
  rid uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sesión no válida'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND coalesce(approved, false)) THEN
    RAISE EXCEPTION 'Tu cuenta no está aprobada';
  END IF;
  IF (SELECT count(*) FROM public.mcp_api_keys WHERE user_id = auth.uid() AND revoked_at IS NULL) >= 5 THEN
    RAISE EXCEPTION 'Tenés 5 claves activas: revocá alguna antes de crear otra';
  END IF;
  k := 'dcanp_' || encode(extensions.gen_random_bytes(24), 'hex');
  INSERT INTO public.mcp_api_keys (user_id, label, key_hash, key_hint)
  VALUES (auth.uid(), left(coalesce(nullif(trim(p_label), ''), 'Claude'), 60),
          encode(extensions.digest(k, 'sha256'), 'hex'), right(k, 4))
  RETURNING id INTO rid;
  RETURN jsonb_build_object('id', rid, 'key', k);
END $function$;

CREATE OR REPLACE FUNCTION public.revoke_mcp_key(p_id uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
  UPDATE public.mcp_api_keys SET revoked_at = now()
  WHERE id = p_id AND user_id = auth.uid() AND revoked_at IS NULL
  RETURNING true;
$function$;

REVOKE ALL ON FUNCTION public.create_mcp_key(text) FROM public, anon;
REVOKE ALL ON FUNCTION public.revoke_mcp_key(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.create_mcp_key(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_mcp_key(uuid) TO authenticated;
