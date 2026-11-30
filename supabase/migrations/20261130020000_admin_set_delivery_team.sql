-- 👥 Admin y proveedores eligen a qué equipo (líder) pertenece cada delivery.
CREATE OR REPLACE FUNCTION public.delivery_team_overview()
RETURNS TABLE (user_id uuid, email text, name text, owner_user_id uuid, owner_name text, members integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
BEGIN
  IF NOT (public.has_role(auth.uid(), 'ADMIN') OR public.has_role(auth.uid(), 'PROVEEDOR')) THEN
    RAISE EXCEPTION 'Sin permiso';
  END IF;
  RETURN QUERY
  SELECT p.user_id, lower(p.email), coalesce(nullif(trim(p.name), ''), p.email),
    t.owner_user_id,
    (SELECT coalesce(nullif(trim(op.name), ''), op.email) FROM public.profiles op WHERE op.user_id = t.owner_user_id),
    (SELECT count(*)::int FROM public.delivery_team_members m WHERE m.owner_user_id = p.user_id AND m.status = 'ACCEPTED' AND m.removed_at IS NULL)
  FROM public.user_roles r
  JOIN public.profiles p ON p.user_id = r.user_id
  LEFT JOIN LATERAL (
    SELECT dt.owner_user_id FROM public.delivery_team_members dt
    WHERE dt.member_user_id = p.user_id AND dt.status = 'ACCEPTED' AND dt.removed_at IS NULL
    ORDER BY dt.accepted_at DESC NULLS LAST LIMIT 1
  ) t ON true
  WHERE r.role = 'DELIVERY' AND coalesce(r.approved, false) AND nullif(trim(p.email), '') IS NOT NULL
  ORDER BY 3;
END $function$;
REVOKE ALL ON FUNCTION public.delivery_team_overview() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.delivery_team_overview() TO authenticated;

-- p_owner NULL = el delivery queda sin equipo (trabaja solo).
CREATE OR REPLACE FUNCTION public.set_delivery_team(p_member uuid, p_owner uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
BEGIN
  IF NOT (public.has_role(auth.uid(), 'ADMIN') OR public.has_role(auth.uid(), 'PROVEEDOR')) THEN
    RAISE EXCEPTION 'Sólo el admin o un proveedor pueden armar los equipos';
  END IF;
  IF p_member IS NULL THEN RAISE EXCEPTION 'Elegí el delivery'; END IF;
  IF p_owner = p_member THEN RAISE EXCEPTION 'Un delivery no puede ser de su propio equipo'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_member AND role = 'DELIVERY' AND coalesce(approved, false)) THEN
    RAISE EXCEPTION 'El delivery elegido no está aprobado';
  END IF;
  IF p_owner IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_owner AND role = 'DELIVERY' AND coalesce(approved, false)) THEN
      RAISE EXCEPTION 'El líder elegido no es un delivery aprobado';
    END IF;
    -- No se arman equipos cruzados (A en el equipo de B y B en el de A).
    IF EXISTS (SELECT 1 FROM public.delivery_team_members WHERE owner_user_id = p_member AND member_user_id = p_owner AND status = 'ACCEPTED' AND removed_at IS NULL) THEN
      RAISE EXCEPTION 'Ese líder es miembro del equipo de este delivery: primero sacalo de ahí';
    END IF;
  END IF;
  -- Sale de cualquier otro equipo.
  UPDATE public.delivery_team_members
  SET status = 'REMOVED', removed_at = now(), updated_at = now()
  WHERE member_user_id = p_member AND owner_user_id IS DISTINCT FROM p_owner AND status IN ('PENDING', 'ACCEPTED');
  IF p_owner IS NOT NULL THEN
    INSERT INTO public.delivery_team_members (owner_user_id, member_user_id, status, invited_at, accepted_at, rejected_at, removed_at, updated_at)
    VALUES (p_owner, p_member, 'ACCEPTED', now(), now(), NULL, NULL, now())
    ON CONFLICT (owner_user_id, member_user_id) DO UPDATE SET
      status = 'ACCEPTED', accepted_at = coalesce(CASE WHEN delivery_team_members.status = 'ACCEPTED' THEN delivery_team_members.accepted_at END, now()),
      rejected_at = NULL, removed_at = NULL, updated_at = now();
  END IF;
END $function$;
REVOKE ALL ON FUNCTION public.set_delivery_team(uuid, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.set_delivery_team(uuid, uuid) TO authenticated;
