/**
 * 🔄 Actualización automática: si se publicó una versión nueva de la app, el celular
 * la carga solo (al volver a la app o, si está abierta, enseguida si no hay nada a medio
 * escribir). Así nadie queda usando mensajes o pantallas viejas.
 */
declare const __BUILD_ID__: string;

const CHECK_MS = 60_000;

async function latestVersion(): Promise<string | null> {
  try {
    const r = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) return null;
    const j = await r.json();
    return j?.v ? String(j.v) : null;
  } catch {
    return null;
  }
}

/** ¿Hay algo a medio hacer en pantalla? (un formulario o ventana abierta) */
const busyOnScreen = () => {
  const el = document.activeElement as HTMLElement | null;
  if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return true;
  return Boolean(document.querySelector('[role="dialog"], .fixed.inset-0'));
};

export function installAutoUpdate() {
  if (typeof __BUILD_ID__ === 'undefined' || import.meta.env.DEV) return;
  let pending = false;
  const reload = () => {
    try {
      sessionStorage.setItem('dcanp-updated', '1');
    } catch {
      // ignorar
    }
    window.location.reload();
  };
  const check = async () => {
    const v = await latestVersion();
    if (!v || v === __BUILD_ID__) return;
    pending = true;
    if (document.visibilityState === 'hidden' || !busyOnScreen()) reload();
  };
  window.setInterval(() => {
    if (pending) {
      if (!busyOnScreen()) reload();
    } else void check();
  }, CHECK_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (pending) reload();
    else void check();
  });
  window.addEventListener('focus', () => void check());
  void check();
}
