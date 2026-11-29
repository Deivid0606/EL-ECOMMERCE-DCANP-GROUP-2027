-- 💲 Precio especial de un producto para un vendedor (descuento por volumen), sin que lo
-- vean los demás. Lo carga el admin o el proveedor del producto. Al cargar un pedido de
-- ese vendedor, el servidor usa ese precio como costo y su comisión sube.
CREATE TABLE IF NOT EXISTS public.product_seller_prices (
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  seller_email text NOT NULL,
  price_gs numeric NOT NULL CHECK (price_gs >= 0),
  created_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id, seller_email)
);
CREATE INDEX IF NOT EXISTS product_seller_prices_seller_idx ON public.product_seller_prices (seller_email);
ALTER TABLE public.product_seller_prices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "seller prices visible" ON public.product_seller_prices;
-- Lo ve sólo: el vendedor de ese precio, el admin y el proveedor del producto.
CREATE POLICY "seller prices visible" ON public.product_seller_prices FOR SELECT TO authenticated
USING (
  seller_email = (SELECT public.current_profile_email())
  OR public.has_role((SELECT auth.uid()), 'ADMIN')
  OR EXISTS (SELECT 1 FROM public.products p WHERE p.id = product_id AND lower(coalesce(p.provider_email, '')) = (SELECT public.current_profile_email()))
);

-- Costo del producto para un vendedor (su precio especial o el de lista).
CREATE OR REPLACE FUNCTION public.seller_cost(p_product_id uuid, p_seller text)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
  SELECT coalesce(
    (SELECT sp.price_gs FROM public.product_seller_prices sp WHERE sp.product_id = p_product_id AND sp.seller_email = lower(trim(coalesce(p_seller, '')))),
    (SELECT p.provider_price_gs FROM public.products p WHERE p.id = p_product_id),
    0);
$function$;

-- Cargar / cambiar / borrar (p_price NULL) un precio especial.
CREATE OR REPLACE FUNCTION public.set_seller_price(p_product_id uuid, p_seller text, p_price numeric)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
DECLARE
  me text := public.current_profile_email();
  prov text;
  seller text := lower(trim(coalesce(p_seller, '')));
BEGIN
  SELECT lower(coalesce(provider_email, '')) INTO prov FROM public.products WHERE id = p_product_id;
  IF prov IS NULL THEN RAISE EXCEPTION 'Producto no encontrado'; END IF;
  IF NOT (public.has_role(auth.uid(), 'ADMIN') OR (public.has_role(auth.uid(), 'PROVEEDOR') AND prov = me)) THEN
    RAISE EXCEPTION 'Sólo el admin o el proveedor del producto pueden poner precios especiales';
  END IF;
  IF seller = '' THEN RAISE EXCEPTION 'Elegí el vendedor'; END IF;
  IF p_price IS NULL THEN
    DELETE FROM public.product_seller_prices WHERE product_id = p_product_id AND seller_email = seller;
    RETURN;
  END IF;
  IF p_price < 0 THEN RAISE EXCEPTION 'Precio inválido'; END IF;
  INSERT INTO public.product_seller_prices (product_id, seller_email, price_gs, created_by, updated_at)
  VALUES (p_product_id, seller, p_price, me, now())
  ON CONFLICT (product_id, seller_email) DO UPDATE SET price_gs = EXCLUDED.price_gs, created_by = me, updated_at = now();
END $function$;
REVOKE ALL ON FUNCTION public.set_seller_price(uuid, text, numeric) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.set_seller_price(uuid, text, numeric) TO authenticated;

-- Todo pedido nuevo (formulario, Shopify, Mi Tienda, bot, importaciones): cada producto con
-- precio especial para el vendedor pasa a costar eso y la comisión sube la diferencia.
CREATE OR REPLACE FUNCTION public.orders_apply_seller_prices()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
DECLARE
  seller text := lower(trim(coalesce(NEW.created_by, '')));
  it jsonb;
  out jsonb := '[]'::jsonb;
  pid uuid;
  special numeric;
  base numeric;
  qty numeric;
  diff numeric := 0;
  changed boolean := false;
BEGIN
  IF seller = '' OR NEW.items_json IS NULL OR jsonb_typeof(NEW.items_json) <> 'array' THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.product_seller_prices WHERE seller_email = seller) THEN RETURN NEW; END IF;
  FOR it IN SELECT * FROM jsonb_array_elements(NEW.items_json) LOOP
    pid := NULL;
    BEGIN
      pid := public.order_item_product(it);
    EXCEPTION WHEN OTHERS THEN pid := NULL;
    END;
    special := NULL;
    IF pid IS NOT NULL THEN
      SELECT sp.price_gs INTO special FROM public.product_seller_prices sp WHERE sp.product_id = pid AND sp.seller_email = seller;
    END IF;
    IF special IS NOT NULL THEN
      qty := coalesce(nullif(it->>'qty', '')::numeric, nullif(it->>'quantity', '')::numeric, 1);
      base := coalesce(nullif(it->>'provider_price_gs', '')::numeric, (SELECT p.provider_price_gs FROM public.products p WHERE p.id = pid), 0);
      IF base <> special THEN
        diff := diff + (base - special) * qty;
        it := jsonb_set(it, '{provider_price_gs}', to_jsonb(special), true);
        it := jsonb_set(it, '{seller_special_price}', 'true'::jsonb, true);
        changed := true;
      END IF;
    END IF;
    out := out || jsonb_build_array(it);
  END LOOP;
  IF changed THEN
    NEW.items_json := out;
    NEW.commission_gs := coalesce(NEW.commission_gs, 0) + diff;
  END IF;
  RETURN NEW;
END $function$;
DROP TRIGGER IF EXISTS orders_apply_seller_prices ON public.orders;
CREATE TRIGGER orders_apply_seller_prices BEFORE INSERT ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.orders_apply_seller_prices();

-- Editar productos de un pedido también respeta el precio especial del vendedor.
CREATE OR REPLACE FUNCTION public.normalize_order_items(p_items jsonb, p_seller text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
DECLARE it jsonb; p public.products; out jsonb := '[]'::jsonb; q integer; sale numeric;
BEGIN
  IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN RAISE EXCEPTION 'El pedido necesita al menos un producto'; END IF;
  FOR it IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    q := coalesce(nullif(it->>'qty', '')::numeric, 0)::integer;
    sale := round(coalesce(nullif(it->>'sale_gs', '')::numeric, 0));
    IF q <= 0 THEN RAISE EXCEPTION 'La cantidad de "%" tiene que ser mayor a 0', coalesce(it->>'title', it->>'sku'); END IF;
    IF sale < 0 THEN RAISE EXCEPTION 'El precio de "%" no puede ser negativo', coalesce(it->>'title', it->>'sku'); END IF;
    SELECT * INTO p FROM public.products WHERE id = public.order_item_product(it);
    IF NOT FOUND THEN RAISE EXCEPTION 'No existe el producto con SKU "%"', coalesce(it->>'sku', '?'); END IF;
    out := out || jsonb_build_array(jsonb_build_object(
      'sku', p.sku, 'title', p.title, 'qty', q, 'sale_gs', sale,
      'provider_price_gs', public.seller_cost(p.id, p_seller), 'provider_email', coalesce(p.provider_email, '')));
  END LOOP;
  RETURN out;
END; $function$;
REVOKE ALL ON FUNCTION public.normalize_order_items(jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.seller_cost(uuid, text) FROM PUBLIC, anon, authenticated;

DO $m$
DECLARE def text;
BEGIN
  def := pg_get_functiondef('public.edit_order_items'::regproc);
  IF position('normalize_order_items(p_items, o.created_by)' IN def) = 0 THEN
    IF position('normalize_order_items(p_items)' IN def) = 0 THEN RAISE EXCEPTION 'patrón no encontrado'; END IF;
    EXECUTE replace(def, 'normalize_order_items(p_items)', 'normalize_order_items(p_items, o.created_by)');
  END IF;
END $m$;
