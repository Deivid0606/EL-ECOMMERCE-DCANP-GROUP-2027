-- 📦 Al asignar un pedido a un delivery, el retiro queda REALIZADO solo (con fecha y hora).
-- Si se le quita el delivery, vuelve a quedar sin retiro.
CREATE OR REPLACE FUNCTION public.orders_pickup_on_assign()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'public' AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF nullif(trim(coalesce(NEW.assigned_delivery, '')), '') IS NOT NULL
       AND upper(trim(coalesce(NEW.estado_retiro, ''))) IN ('', 'PENDIENTE') THEN
      NEW.estado_retiro := 'REALIZADO';
      NEW.retiro_realizado_at := coalesce(NEW.assigned_at, now());
    END IF;
    RETURN NEW;
  END IF;
  IF lower(trim(coalesce(NEW.assigned_delivery, ''))) IS DISTINCT FROM lower(trim(coalesce(OLD.assigned_delivery, ''))) THEN
    IF nullif(trim(coalesce(NEW.assigned_delivery, '')), '') IS NOT NULL THEN
      IF upper(trim(coalesce(NEW.estado_retiro, ''))) IN ('', 'PENDIENTE') OR NEW.retiro_realizado_at IS NULL THEN
        NEW.estado_retiro := 'REALIZADO';
        NEW.retiro_realizado_at := now();
      END IF;
    ELSIF upper(trim(coalesce(NEW.estado_retiro, ''))) = 'REALIZADO' THEN
      NEW.estado_retiro := NULL;
      NEW.retiro_realizado_at := NULL;
    END IF;
  END IF;
  RETURN NEW;
END $function$;
DROP TRIGGER IF EXISTS orders_pickup_on_assign ON public.orders;
CREATE TRIGGER orders_pickup_on_assign BEFORE INSERT OR UPDATE OF assigned_delivery ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.orders_pickup_on_assign();

-- La hora de retiro que se cargue a mano (o la de asignación) se respeta.
CREATE OR REPLACE FUNCTION public.track_order_pickup_timestamp()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF upper(trim(coalesce(NEW.estado_retiro, ''))) = 'REALIZADO' THEN
      NEW.retiro_realizado_at := coalesce(NEW.retiro_realizado_at, now());
    END IF;
  ELSIF NEW.estado_retiro IS DISTINCT FROM OLD.estado_retiro THEN
    IF upper(trim(coalesce(NEW.estado_retiro, ''))) = 'REALIZADO' THEN
      NEW.retiro_realizado_at := CASE WHEN NEW.retiro_realizado_at IS DISTINCT FROM OLD.retiro_realizado_at AND NEW.retiro_realizado_at IS NOT NULL
                                      THEN NEW.retiro_realizado_at ELSE now() END;
    ELSE
      NEW.retiro_realizado_at := NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- Pedidos ya asignados y abiertos de los últimos 30 días: retiro REALIZADO con la hora de asignación.
UPDATE public.orders
SET estado_retiro = 'REALIZADO', retiro_realizado_at = coalesce(assigned_at, now())
WHERE nullif(trim(coalesce(assigned_delivery, '')), '') IS NOT NULL
  AND upper(trim(coalesce(estado_retiro, ''))) IN ('', 'PENDIENTE')
  AND assigned_at > now() - interval '30 days'
  AND upper(coalesce(status, 'PENDIENTE')) IN ('PENDIENTE', 'EN RUTA', 'NO CONTESTA', 'REAGENDADO');
