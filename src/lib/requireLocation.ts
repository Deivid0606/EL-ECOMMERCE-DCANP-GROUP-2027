import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';

const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent);

/** PC o notebook: no es celular ni tablet (el iPad nuevo se hace pasar por Mac, pero tiene pantalla táctil). */
export const isDesktopDevice = () => {
  const ua = navigator.userAgent || '';
  if (/android|iphone|ipad|ipod|mobile|tablet|silk|kindle|opera mini/i.test(ua)) return false;
  if (/macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1) return false;
  return true;
};

export const LOCATION_HELP = isIOS()
  ? 'Activala en Ajustes › Privacidad › Localización (encendida) y en Ajustes › Safari › Ubicación › Permitir. Después volvé a intentar.'
  : 'Tocá el 🔒 junto a la dirección de la página › Permisos › Ubicación › Permitir, y encendé el GPS del celular. Después volvé a intentar.';

/** Mensaje del servidor sin el código interno. */
export const cleanLocationError = (msg: string) => {
  if (!String(msg || '').includes('UBICACION_REQUERIDA')) return msg;
  lastSentAt = 0; // el servidor no la tiene: la próxima vez se pide de nuevo
  return `📍 Activá tu ubicación para reportar tus pedidos. ${LOCATION_HELP}`;
};

/**
 * El delivery sólo puede reportar con la ubicación prendida: toma la ubicación
 * actual y la envía. Si no se puede, avisa cómo activarla y devuelve false.
 */
// El servidor acepta una ubicación de hasta 15 minutos: si ya se envió hace
// menos de 10, se reporta al instante y se renueva en segundo plano.
const FRESH_MS = 10 * 60 * 1000;
const REFRESH_MS = 2 * 60 * 1000;
let lastSentAt = 0;
let refreshing = false;

export async function requireDeliveryLocation(): Promise<boolean> {
  const age = Date.now() - lastSentAt;
  if (age < FRESH_MS) {
    if (age > REFRESH_MS && !refreshing) {
      refreshing = true;
      void sendDeliveryLocation(false).finally(() => {
        refreshing = false;
      });
    }
    return true;
  }
  return sendDeliveryLocation(true);
}

async function sendDeliveryLocation(interactive: boolean): Promise<boolean> {
  // Desde una PC / notebook se reporta sin ubicación: se avisa al servidor que es una computadora.
  if (isDesktopDevice()) {
    const { error } = await (supabase as any).rpc('report_delivery_desktop', { p_user_agent: navigator.userAgent });
    if (!error) {
      lastSentAt = Date.now();
      return true;
    }
    if (interactive) toast.error(`No se pudo verificar tu equipo: ${error.message}`);
    return false;
  }
  if (!('geolocation' in navigator)) {
    if (interactive) toast.error('📍 Este celular no permite compartir la ubicación: no podés reportar pedidos desde acá.', { duration: 10000 });
    return false;
  }
  const loading = interactive ? toast.loading('📍 Verificando tu ubicación…') : undefined;
  const pos = await new Promise<GeolocationPosition | null>((resolve) =>
    navigator.geolocation.getCurrentPosition(resolve, () => resolve(null), {
      enableHighAccuracy: true,
      timeout: 15000,
      maximumAge: 60000,
    }),
  );
  if (loading !== undefined) toast.dismiss(loading);
  if (!pos) {
    if (interactive) toast.error(`📍 Tenés que prender la ubicación para reportar tus pedidos. ${LOCATION_HELP}`, { duration: 15000 });
    return false;
  }
  const { error } = await (supabase as any).rpc('report_delivery_location', {
    p_lat: pos.coords.latitude,
    p_lng: pos.coords.longitude,
    p_accuracy: pos.coords.accuracy,
  });
  if (error) {
    if (interactive) toast.error(`No se pudo enviar tu ubicación: ${error.message}`);
    return false;
  }
  lastSentAt = Date.now();
  return true;
}
