-- 💲 Lista de vendedores aprobados para cargar precios especiales (admin y proveedores).
CREATE OR REPLACE FUNCTION public.seller_options()
RETURNS TABLE (email text, name text) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
BEGIN
  IF NOT (public.has_role(auth.uid(), 'ADMIN') OR public.has_role(auth.uid(), 'PROVEEDOR')) THEN
    RAISE EXCEPTION 'Sin permiso';
  END IF;
  RETURN QUERY
  SELECT DISTINCT lower(p.email), coalesce(nullif(trim(p.name), ''), p.email)
  FROM public.user_roles r JOIN public.profiles p ON p.user_id = r.user_id
  WHERE r.role = 'VENDEDOR' AND coalesce(r.approved, false) AND nullif(trim(p.email), '') IS NOT NULL
  ORDER BY 2;
END $function$;
REVOKE ALL ON FUNCTION public.seller_options() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.seller_options() TO authenticated;
