-- 🔁 Traspaso de pedido entre deliverys: un delivery escanea un pedido que ya tiene otro
-- delivery → le pide el traspaso; el delivery que lo tiene acepta (o rechaza).
CREATE TABLE IF NOT EXISTS public.order_transfer_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  from_delivery text NOT NULL,
  to_delivery text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACCEPTED', 'REJECTED', 'CANCELLED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS order_transfer_one_pending ON public.order_transfer_requests (order_id, to_delivery) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS order_transfer_from_idx ON public.order_transfer_requests (lower(from_delivery)) WHERE status = 'PENDING';
ALTER TABLE public.order_transfer_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "transfer parties read" ON public.order_transfer_requests;
CREATE POLICY "transfer parties read" ON public.order_transfer_requests FOR SELECT TO authenticated
  USING (lower(from_delivery) = (SELECT public.current_profile_email()) OR lower(to_delivery) = (SELECT public.current_profile_email())
         OR public.has_role(auth.uid(), 'ADMIN'));

CREATE OR REPLACE FUNCTION public.order_is_closed(o public.orders) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT o.status4 IS NOT NULL OR upper(coalesce(o.status, '')) IN ('ENTREGADO', 'ENCOMIENDA ENTREGADA', 'CANCELADO', 'DEVUELTO A DEPÓSITO',
    'RECHAZADO', 'RECHAZADO EN EL LUGAR', 'CANCELÓ POR WHATSAPP', 'NO DESEA')
$$;

-- Pedir el traspaso.
CREATE OR REPLACE FUNCTION public.request_order_transfer(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
DECLARE
  me text := public.current_profile_email();
  o public.orders;
  rid uuid;
  myname text;
  uid uuid;
BEGIN
  IF NOT public.has_role(auth.uid(), 'DELIVERY') THEN RAISE EXCEPTION 'Sólo un delivery puede pedir un traspaso'; END IF;
  SELECT * INTO o FROM public.orders WHERE id = p_order_id;
  IF o.id IS NULL THEN RAISE EXCEPTION 'Pedido no encontrado'; END IF;
  IF coalesce(trim(o.assigned_delivery), '') = '' THEN RAISE EXCEPTION 'El pedido no tiene delivery: escanealo de nuevo'; END IF;
  IF lower(trim(o.assigned_delivery)) = me THEN RAISE EXCEPTION 'Este pedido ya es tuyo'; END IF;
  IF public.order_is_closed(o) THEN RAISE EXCEPTION 'El pedido está cerrado (%), no se puede traspasar', coalesce(o.status4, o.status); END IF;

  SELECT id INTO rid FROM public.order_transfer_requests
  WHERE order_id = o.id AND lower(to_delivery) = me AND status = 'PENDING';
  IF rid IS NULL THEN
    INSERT INTO public.order_transfer_requests (order_id, from_delivery, to_delivery)
    VALUES (o.id, lower(trim(o.assigned_delivery)), me) RETURNING id INTO rid;
    SELECT coalesce(nullif(trim(name), ''), me) INTO myname FROM public.profiles WHERE lower(email) = me LIMIT 1;
    FOR uid IN SELECT public.push_users(o.assigned_delivery) LOOP
      PERFORM public.push_add(uid, 'transfer:' || rid, '🔁 Te piden un pedido',
        coalesce(myname, me) || ' quiere llevar el pedido ' || coalesce(o.order_number, '') || '. Tocá para aceptar o rechazar.', '/');
    END LOOP;
  END IF;
  RETURN jsonb_build_object('ok', true, 'id', rid);
END $function$;

-- Aceptar / rechazar (el delivery que tiene el pedido). También el que pidió puede cancelar.
CREATE OR REPLACE FUNCTION public.respond_order_transfer(p_id uuid, p_accept boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
DECLARE
  me text := public.current_profile_email();
  r public.order_transfer_requests;
  o public.orders;
  uid uuid;
  myname text;
BEGIN
  SELECT * INTO r FROM public.order_transfer_requests WHERE id = p_id FOR UPDATE;
  IF r.id IS NULL OR r.status <> 'PENDING' THEN RAISE EXCEPTION 'La solicitud ya no está pendiente'; END IF;

  IF lower(r.to_delivery) = me AND NOT coalesce(p_accept, false) THEN
    UPDATE public.order_transfer_requests SET status = 'CANCELLED', responded_at = now() WHERE id = r.id;
    RETURN jsonb_build_object('ok', true, 'status', 'CANCELLED');
  END IF;
  IF lower(r.from_delivery) <> me AND NOT public.has_role(auth.uid(), 'ADMIN') THEN
    RAISE EXCEPTION 'Sólo el delivery que tiene el pedido puede aceptar el traspaso';
  END IF;

  SELECT * INTO o FROM public.orders WHERE id = r.order_id FOR UPDATE;
  IF o.id IS NULL OR lower(trim(coalesce(o.assigned_delivery, ''))) <> lower(r.from_delivery) OR public.order_is_closed(o) THEN
    UPDATE public.order_transfer_requests SET status = 'CANCELLED', responded_at = now() WHERE id = r.id;
    RAISE EXCEPTION 'El pedido ya cambió (otro delivery o cerrado); la solicitud se canceló';
  END IF;

  SELECT coalesce(nullif(trim(name), ''), me) INTO myname FROM public.profiles WHERE lower(email) = me LIMIT 1;
  IF NOT coalesce(p_accept, false) THEN
    UPDATE public.order_transfer_requests SET status = 'REJECTED', responded_at = now() WHERE id = r.id;
    FOR uid IN SELECT public.push_users(r.to_delivery) LOOP
      PERFORM public.push_add(uid, 'transfer-no:' || r.id, '❌ Traspaso rechazado',
        coalesce(myname, me) || ' no aceptó pasarte el pedido ' || coalesce(o.order_number, ''), '/');
    END LOOP;
    RETURN jsonb_build_object('ok', true, 'status', 'REJECTED');
  END IF;

  UPDATE public.orders SET
    assigned_delivery = lower(r.to_delivery),
    assigned_at = now(),
    status = CASE WHEN upper(coalesce(status, 'PENDIENTE')) = 'PENDIENTE' THEN 'EN RUTA' ELSE status END,
    qr_scanned_at = now(),
    qr_scanned_by = lower(r.to_delivery),
    updated_at = now()
  WHERE id = o.id;
  UPDATE public.order_transfer_requests SET status = 'ACCEPTED', responded_at = now() WHERE id = r.id;
  -- Las demás solicitudes del mismo pedido quedan sin efecto.
  UPDATE public.order_transfer_requests SET status = 'CANCELLED', responded_at = now()
  WHERE order_id = o.id AND status = 'PENDING' AND id <> r.id;
  BEGIN
    INSERT INTO public.order_status_history (order_id, previous_status, new_status, changed_by_email, changed_by_role, message, event_type)
    VALUES (o.id, coalesce(o.status, 'PENDIENTE'), coalesce(o.status, 'PENDIENTE'), me, 'DELIVERY',
            '🔁 Traspaso aceptado: ' || r.from_delivery || ' → ' || r.to_delivery, 'edit');
  EXCEPTION WHEN others THEN NULL;
  END;
  FOR uid IN SELECT public.push_users(r.to_delivery) LOOP
    PERFORM public.push_add(uid, 'transfer-ok:' || r.id, '✅ Traspaso aceptado',
      'Ya tenés el pedido ' || coalesce(o.order_number, '') || ' (te lo pasó ' || coalesce(myname, me) || ')', '/');
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'status', 'ACCEPTED');
END $function$;

-- Solicitudes pendientes del delivery: las que le piden a él y las que él pidió.
CREATE OR REPLACE FUNCTION public.my_order_transfers()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id, 'order_id', r.order_id, 'created_at', r.created_at,
    'incoming', lower(r.from_delivery) = public.current_profile_email(),
    'from_delivery', r.from_delivery, 'to_delivery', r.to_delivery,
    'from_name', (SELECT coalesce(nullif(trim(p.name), ''), r.from_delivery) FROM public.profiles p WHERE lower(p.email) = lower(r.from_delivery) LIMIT 1),
    'to_name', (SELECT coalesce(nullif(trim(p.name), ''), r.to_delivery) FROM public.profiles p WHERE lower(p.email) = lower(r.to_delivery) LIMIT 1),
    'order_number', o.order_number, 'customer_name', o.customer_name, 'city', o.city, 'status', o.status, 'total_gs', o.total_gs
  ) ORDER BY r.created_at DESC), '[]'::jsonb)
  FROM public.order_transfer_requests r JOIN public.orders o ON o.id = r.order_id
  WHERE r.status = 'PENDING'
    AND public.current_profile_email() IN (lower(r.from_delivery), lower(r.to_delivery))
$function$;

REVOKE ALL ON FUNCTION public.request_order_transfer(uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.respond_order_transfer(uuid, boolean) FROM public, anon;
REVOKE ALL ON FUNCTION public.my_order_transfers() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.request_order_transfer(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.respond_order_transfer(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.my_order_transfers() TO authenticated;

-- El escaneo de un pedido de otro delivery devuelve el id y si se puede pedir el traspaso.
CREATE OR REPLACE FUNCTION public.scan_order_qr(p_code text, p_delivery text DEFAULT NULL::text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  me text := public.current_profile_email();
  v_role text;
  code text := regexp_replace(trim(coalesce(p_code, '')), '\s+', '', 'g');
  o public.orders;
  target text;
  who text;
  dname text;
  can_req boolean;
BEGIN
  SELECT upper(ur.role::text) INTO v_role FROM public.user_roles ur
  WHERE ur.user_id = auth.uid() AND coalesce(ur.approved, false)
    AND upper(ur.role::text) IN ('ADMIN', 'PROVEEDOR', 'DESPACHANTE', 'DELIVERY')
  ORDER BY CASE upper(ur.role::text) WHEN 'ADMIN' THEN 1 WHEN 'PROVEEDOR' THEN 2 WHEN 'DESPACHANTE' THEN 3 ELSE 4 END LIMIT 1;
  IF v_role IS NULL THEN RAISE EXCEPTION 'No tenés permiso para escanear pedidos'; END IF;
  IF code = '' THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_found', 'code', code); END IF;

  IF code ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT * INTO o FROM public.orders WHERE id = code::uuid FOR UPDATE;
  END IF;
  IF o.id IS NULL THEN SELECT * INTO o FROM public.orders WHERE order_number = code FOR UPDATE; END IF;
  IF o.id IS NULL THEN SELECT * INTO o FROM public.orders WHERE upper(order_number) = upper(code) LIMIT 1 FOR UPDATE; END IF;
  IF o.id IS NULL THEN SELECT * INTO o FROM public.orders WHERE source_ref = code LIMIT 1 FOR UPDATE; END IF;
  IF o.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_found', 'code', code); END IF;

  IF v_role = 'PROVEEDOR' AND lower(trim(coalesce(o.provider_email, ''))) <> me
     AND position(me IN lower(coalesce(o.provider_emails_list, ''))) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_yours', 'order_number', o.order_number);
  END IF;

  -- Un delivery puede pedir el traspaso si el pedido está abierto y lo tiene otro delivery.
  can_req := v_role = 'DELIVERY' AND coalesce(trim(o.assigned_delivery), '') <> ''
             AND lower(trim(o.assigned_delivery)) <> me AND NOT public.order_is_closed(o);

  IF o.qr_scanned_at IS NOT NULL THEN
    SELECT coalesce(nullif(trim(name), ''), o.qr_scanned_by) INTO who FROM public.profiles WHERE lower(email) = lower(o.qr_scanned_by) LIMIT 1;
    SELECT coalesce(nullif(trim(name), ''), o.assigned_delivery) INTO dname FROM public.profiles WHERE lower(email) = lower(o.assigned_delivery) LIMIT 1;
    RETURN jsonb_build_object('ok', false, 'reason', 'already', 'order_number', o.order_number,
      'scanned_at', o.qr_scanned_at, 'scanned_by', coalesce(who, o.qr_scanned_by),
      'delivery', coalesce(dname, o.assigned_delivery), 'id', o.id, 'can_request', can_req);
  END IF;

  IF upper(coalesce(o.status, '')) IN ('ENTREGADO', 'ENCOMIENDA ENTREGADA', 'CANCELADO', 'DEVUELTO A DEPÓSITO',
       'RECHAZADO', 'RECHAZADO EN EL LUGAR', 'CANCELÓ POR WHATSAPP', 'NO DESEA') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'closed', 'order_number', o.order_number, 'status', o.status);
  END IF;

  IF v_role = 'DELIVERY' THEN
    target := me;
    IF o.assigned_delivery IS NOT NULL AND lower(trim(o.assigned_delivery)) <> me THEN
      SELECT coalesce(nullif(trim(name), ''), o.assigned_delivery) INTO dname FROM public.profiles WHERE lower(email) = lower(o.assigned_delivery) LIMIT 1;
      RETURN jsonb_build_object('ok', false, 'reason', 'other_delivery', 'order_number', o.order_number,
        'delivery', coalesce(dname, o.assigned_delivery), 'id', o.id, 'can_request', can_req);
    END IF;
  ELSE
    target := lower(trim(coalesce(p_delivery, '')));
    IF target = '' THEN RAISE EXCEPTION 'Elegí el delivery'; END IF;
  END IF;

  UPDATE public.orders SET
    assigned_delivery = target,
    assigned_at = CASE WHEN lower(trim(coalesce(assigned_delivery, ''))) = target THEN coalesce(assigned_at, now()) ELSE now() END,
    status = 'EN RUTA',
    qr_scanned_at = now(),
    qr_scanned_by = me
  WHERE id = o.id;

  SELECT coalesce(nullif(trim(name), ''), target) INTO dname FROM public.profiles WHERE lower(email) = target LIMIT 1;
  RETURN jsonb_build_object('ok', true, 'id', o.id, 'order_number', o.order_number, 'customer_name', o.customer_name,
    'city', o.city, 'total_gs', o.total_gs, 'delivery', coalesce(dname, target));
END $function$;
