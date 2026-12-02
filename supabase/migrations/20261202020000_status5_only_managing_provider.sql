-- 🤝 Estado 5 sólo lo marca el proveedor que GESTIONA pedidos de OTRO proveedor (o el admin).
CREATE OR REPLACE FUNCTION public.set_order_status5(p_ids uuid[], p_value text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
DECLARE
  me text := public.current_profile_email();
  is_admin boolean := public.has_role(auth.uid(), 'ADMIN');
  v text := nullif(upper(trim(coalesce(p_value, ''))), '');
  n integer;
BEGIN
  IF NOT (is_admin OR public.has_role(auth.uid(), 'PROVEEDOR')) THEN
    RAISE EXCEPTION 'Sólo el admin o el proveedor pueden cambiar el estado 5';
  END IF;
  IF v IS NOT NULL AND v NOT IN ('CERRADO CON PROVEEDOR') THEN RAISE EXCEPTION 'Estado 5 no válido'; END IF;
  IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN RAISE EXCEPTION 'Elegí al menos un pedido'; END IF;
  UPDATE public.orders o
  SET status5 = v,
      status5_at = CASE WHEN v IS NULL THEN NULL ELSE now() END,
      status5_by = CASE WHEN v IS NULL THEN NULL ELSE me END,
      updated_at = now()
  WHERE o.id = ANY (p_ids)
    AND (is_admin
         OR (lower(trim(coalesce(o.provider_email, ''))) <> me
             AND (lower(coalesce(o.delivery_owner, '')) = me
                  OR lower(coalesce(o.assigned_delivery, '')) = me
                  OR EXISTS (
                    SELECT 1 FROM public.delivery_team_members dt
                    JOIN public.profiles p ON p.user_id = dt.member_user_id
                    WHERE dt.owner_user_id = auth.uid() AND dt.status = 'ACCEPTED'
                      AND lower(p.email) IN (lower(coalesce(o.assigned_delivery, '')), lower(coalesce(o.assigned_team_member, '')))))));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $function$;
