-- ↩️ Estado 4: admin / proveedor marcan «DEVUELTO A DEPÓSITO» sin tocar el estado que
-- puso el delivery. Lo ven vendedores, admin y proveedor en Pedidos y Cierres.
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS status4 text;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS status4_at timestamptz;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS status4_by text;

CREATE OR REPLACE FUNCTION public.set_order_status4(p_ids uuid[], p_value text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
DECLARE
  me text := public.current_profile_email();
  is_admin boolean := public.has_role(auth.uid(), 'ADMIN');
  v text := nullif(upper(trim(coalesce(p_value, ''))), '');
  n integer;
BEGIN
  IF NOT (is_admin OR public.has_role(auth.uid(), 'PROVEEDOR')) THEN
    RAISE EXCEPTION 'Sólo el admin o el proveedor pueden cambiar el estado 4';
  END IF;
  IF v IS NOT NULL AND v NOT IN ('DEVUELTO A DEPÓSITO') THEN RAISE EXCEPTION 'Estado 4 no válido'; END IF;
  IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN RAISE EXCEPTION 'Elegí al menos un pedido'; END IF;
  UPDATE public.orders o
  SET status4 = v,
      status4_at = CASE WHEN v IS NULL THEN NULL ELSE now() END,
      status4_by = CASE WHEN v IS NULL THEN NULL ELSE me END,
      updated_at = now()
  WHERE o.id = ANY (p_ids)
    AND (is_admin OR lower(coalesce(o.provider_email, '')) = me
         OR me = ANY (regexp_split_to_array(lower(coalesce(o.provider_emails_list, '')), '[,;[:space:]]+')));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $function$;
REVOKE ALL ON FUNCTION public.set_order_status4(uuid[], text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.set_order_status4(uuid[], text) TO authenticated;
