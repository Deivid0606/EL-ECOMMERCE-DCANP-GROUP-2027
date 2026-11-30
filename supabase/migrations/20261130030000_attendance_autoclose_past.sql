-- 🕒 Asistencia: si quedó abierta una jornada de un día anterior, se cierra sola
-- (8 h después de la entrada, como máximo a las 23:59 de ese día) y el delivery
-- puede marcar la de hoy sin trabarse.
CREATE OR REPLACE FUNCTION public.attendance_action(p_action text, p_note text DEFAULT NULL::text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
DECLARE me text; today date := public.py_day(now()); open_row public.delivery_attendance; closed integer := 0;
BEGIN
  IF NOT public.has_role(auth.uid(), 'DELIVERY') THEN RAISE EXCEPTION 'Sólo un delivery marca asistencia'; END IF;
  SELECT lower(email) INTO me FROM public.profiles WHERE user_id = auth.uid();
  IF me IS NULL THEN RAISE EXCEPTION 'Usuario no identificado'; END IF;

  -- Jornadas de días anteriores que quedaron abiertas: se terminan solas.
  UPDATE public.delivery_attendance
  SET status = 'FINALIZADO',
      ended_at = least(started_at + interval '8 hours', ((day + 1)::timestamp - interval '1 minute') AT TIME ZONE 'America/Asuncion'),
      note = concat_ws(' · ', nullif(note, ''), 'Salida cargada automáticamente')
  WHERE lower(delivery_email) = me AND status = 'TRABAJANDO' AND ended_at IS NULL AND day < today;
  GET DIAGNOSTICS closed = ROW_COUNT;

  SELECT * INTO open_row FROM public.delivery_attendance
  WHERE lower(delivery_email) = me AND status = 'TRABAJANDO' AND ended_at IS NULL
  ORDER BY started_at DESC LIMIT 1 FOR UPDATE;

  IF p_action = 'start' THEN
    IF FOUND THEN RAISE EXCEPTION 'Ya marcaste tu entrada: el cronómetro está corriendo'; END IF;
    DELETE FROM public.delivery_attendance WHERE lower(delivery_email) = me AND day = today AND status = 'NO_ASISTE';
    INSERT INTO public.delivery_attendance(delivery_email, day, status, started_at) VALUES (me, today, 'TRABAJANDO', now());
  ELSIF p_action = 'stop' THEN
    IF NOT FOUND THEN RAISE EXCEPTION 'No tenés una jornada iniciada'; END IF;
    UPDATE public.delivery_attendance SET status = 'FINALIZADO', ended_at = now() WHERE id = open_row.id;
  ELSIF p_action = 'absent' THEN
    IF FOUND THEN RAISE EXCEPTION 'Tenés la jornada iniciada: primero marcá la salida'; END IF;
    IF EXISTS (SELECT 1 FROM public.delivery_attendance WHERE lower(delivery_email) = me AND day = today AND status <> 'NO_ASISTE') THEN
      RAISE EXCEPTION 'Hoy ya marcaste asistencia';
    END IF;
    DELETE FROM public.delivery_attendance WHERE lower(delivery_email) = me AND day = today AND status = 'NO_ASISTE';
    INSERT INTO public.delivery_attendance(delivery_email, day, status, note) VALUES (me, today, 'NO_ASISTE', nullif(trim(p_note), ''));
  ELSIF p_action = 'undo_absent' THEN
    DELETE FROM public.delivery_attendance WHERE lower(delivery_email) = me AND day = today AND status = 'NO_ASISTE';
  ELSE
    RAISE EXCEPTION 'Acción no válida';
  END IF;
  RETURN jsonb_build_object('ok', true, 'closed_past', closed);
END; $function$;
REVOKE ALL ON FUNCTION public.attendance_action(text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.attendance_action(text, text) TO authenticated;

-- Las que ya están abiertas de días anteriores se cierran ahora.
UPDATE public.delivery_attendance
SET status = 'FINALIZADO',
    ended_at = least(started_at + interval '8 hours', ((day + 1)::timestamp - interval '1 minute') AT TIME ZONE 'America/Asuncion'),
    note = concat_ws(' · ', nullif(note, ''), 'Salida cargada automáticamente')
WHERE status = 'TRABAJANDO' AND ended_at IS NULL AND day < public.py_day(now());
