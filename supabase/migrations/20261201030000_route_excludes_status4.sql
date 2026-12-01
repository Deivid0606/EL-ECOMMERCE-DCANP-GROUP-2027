-- ↩️ Un pedido marcado «Devuelto a depósito» (estado 4) deja de contar como pendiente o
-- cancelado en manos del delivery: sale de su ruta (queda en «hechos» del día que se marcó).
CREATE OR REPLACE FUNCTION public.my_route_orders()
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  me text := public.current_profile_email();
  today date := (now() AT TIME ZONE 'America/Asuncion')::date;
  res jsonb;
BEGIN
  IF me IS NULL OR me = '' THEN RAISE EXCEPTION 'Sesión no válida'; END IF;
  SELECT coalesce(jsonb_agg(x ORDER BY x->>'assigned_at'), '[]'::jsonb) INTO res FROM (
    SELECT jsonb_build_object(
      'id', o.id, 'order_number', o.order_number, 'customer_name', o.customer_name, 'phone', o.phone,
      'city', o.city, 'departamento', o.departamento, 'street', o.street, 'district', o.district, 'obs', o.obs,
      'items_json', o.items_json, 'total_gs', o.total_gs, 'delivery_fee_gs', o.delivery_fee_gs,
      'status', o.status, 'status2', o.status2, 'status4', o.status4, 'status4_at', o.status4_at,
      'assigned_delivery', o.assigned_delivery, 'assigned_at', o.assigned_at,
      'delivered_at', o.delivered_at, 'updated_at', o.updated_at, 'rescheduled_for', o.rescheduled_for,
      'contacted', o.contacted, 'shipping_type', o.shipping_type, 'payment_status', o.payment_status,
      'provider_email', o.provider_email, 'provider_emails_list', o.provider_emails_list,
      'dest', (SELECT jsonb_build_object('lat', t.dest_lat, 'lng', t.dest_lng) FROM public.order_tracking_links t
               WHERE t.order_id = o.id AND t.dest_lat IS NOT NULL ORDER BY t.created_at DESC LIMIT 1)
    ) AS x
    FROM public.orders o
    WHERE lower(trim(coalesce(o.assigned_delivery, ''))) = me
      AND (
        (o.status4 IS NULL AND upper(coalesce(o.status, 'PENDIENTE')) IN ('PENDIENTE', 'EN RUTA', 'NO CONTESTA')
          AND o.assigned_at > now() - interval '30 days')
        OR (o.status4 IS NULL AND upper(o.status) = 'REAGENDADO' AND coalesce(o.rescheduled_for::date, today) <= today
          AND o.assigned_at > now() - interval '30 days')
        OR (o.status4 IS NULL AND upper(coalesce(o.status, '')) NOT IN ('PENDIENTE', 'EN RUTA', 'NO CONTESTA', 'REAGENDADO')
          AND (coalesce(o.delivered_at, o.updated_at) AT TIME ZONE 'America/Asuncion')::date = today)
        OR (o.status4 IS NOT NULL AND (o.status4_at AT TIME ZONE 'America/Asuncion')::date = today)
      )
    LIMIT 300
  ) s;
  RETURN res;
END $function$;

CREATE OR REPLACE FUNCTION public.my_route_history(p_from date, p_to date)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  me text := public.current_profile_email();
  res jsonb;
BEGIN
  IF me IS NULL OR me = '' THEN RAISE EXCEPTION 'Sesión no válida'; END IF;
  SELECT coalesce(jsonb_agg(x ORDER BY x->>'day' DESC, x->>'assigned_at'), '[]'::jsonb) INTO res FROM (
    SELECT jsonb_build_object(
      'id', o.id, 'order_number', o.order_number, 'customer_name', o.customer_name, 'phone', o.phone,
      'city', o.city, 'departamento', o.departamento, 'street', o.street, 'district', o.district, 'obs', o.obs,
      'items_json', o.items_json, 'total_gs', o.total_gs, 'delivery_fee_gs', o.delivery_fee_gs,
      'status', o.status, 'status2', o.status2, 'status4', o.status4, 'status4_at', o.status4_at,
      'assigned_delivery', o.assigned_delivery, 'assigned_at', o.assigned_at,
      'delivered_at', o.delivered_at, 'updated_at', o.updated_at, 'rescheduled_for', o.rescheduled_for,
      'contacted', o.contacted, 'shipping_type', o.shipping_type, 'payment_status', o.payment_status,
      'provider_email', o.provider_email, 'provider_emails_list', o.provider_emails_list,
      'day', d.day,
      'dest', (SELECT jsonb_build_object('lat', t.dest_lat, 'lng', t.dest_lng) FROM public.order_tracking_links t
               WHERE t.order_id = o.id AND t.dest_lat IS NOT NULL ORDER BY t.created_at DESC LIMIT 1)
    ) AS x
    FROM public.orders o
    CROSS JOIN LATERAL (
      SELECT ((CASE WHEN o.status4 IS NOT NULL THEN coalesce(o.status4_at, o.updated_at)
                    WHEN upper(coalesce(o.status, 'PENDIENTE')) IN ('PENDIENTE', 'EN RUTA', 'NO CONTESTA', 'REAGENDADO')
                    THEN o.assigned_at ELSE coalesce(o.delivered_at, o.updated_at, o.assigned_at) END)
              AT TIME ZONE 'America/Asuncion')::date AS day
    ) d
    WHERE lower(trim(coalesce(o.assigned_delivery, ''))) = me
      AND o.assigned_at IS NOT NULL
      AND d.day BETWEEN coalesce(p_from, '2020-01-01'::date) AND coalesce(p_to, (now() AT TIME ZONE 'America/Asuncion')::date)
    ORDER BY d.day DESC
    LIMIT 2000
  ) s;
  RETURN res;
END $function$;
