-- Solo deliveries que tienen pedidos no rendidos de este proveedor.
-- No revela pedidos ni tarifas de otros proveedores.
CREATE OR REPLACE FUNCTION public.provider_active_delivery_emails()
RETURNS TABLE(delivery_email text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO public, pg_temp
AS $$
DECLARE
  me text := lower(trim(public.current_profile_email()));
BEGIN
  IF auth.uid() IS NULL OR me IS NULL OR me = '' OR NOT public.has_role(auth.uid(),'PROVEEDOR'::public.app_role) THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT DISTINCT lower(trim(o.assigned_delivery))::text
  FROM public.orders o
  WHERE nullif(trim(o.assigned_delivery),'') IS NOT NULL
    AND coalesce(o.delivery_settled,false) = false
    AND upper(trim(coalesce(o.status,''))) NOT IN ('CANCELADO','CANCELÓ POR WHATSAPP','RECHAZADO','RECHAZADO EN EL LUGAR','DEVUELTO A DEPÓSITO')
    AND (
      lower(trim(coalesce(o.provider_email,''))) = me
      OR me = ANY(regexp_split_to_array(lower(trim(coalesce(o.provider_emails_list,''))), '[,;[:space:]]+'))
    )
  ORDER BY 1;
END;
$$;
REVOKE ALL ON FUNCTION public.provider_active_delivery_emails() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.provider_active_delivery_emails() TO authenticated;
COMMENT ON FUNCTION public.provider_active_delivery_emails() IS 'Cuenta PROVEEDOR: solo repartidores con pedidos propios todavía sin rendir y no cancelados.';
