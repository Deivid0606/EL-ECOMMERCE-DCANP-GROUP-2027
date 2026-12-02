import { useEffect, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { ANDROID_APP_URL, isAndroidBrowser, isNativeApp, openAppSettings, startBackgroundLocation } from '@/lib/nativeApp';

const CHECK_MS = 30_000;
const SEND_EVERY_MS = 10_000;

type GeoPermission = 'granted' | 'prompt' | 'denied' | 'unknown';
const GEO_OK_KEY = 'dcanp-geo-ok';
const SNOOZE_KEY = 'dcanp-geo-snooze';

const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent);

/**
 * Delivery: durante su jornada (pedidos del día sin terminar, hasta "Finalicé
 * mi día") comparte su ubicación para el mapa en vivo y los links de los
 * clientes. Al abrir la app pide el permiso una vez; el navegador lo recuerda.
 * Funciona con la app abierta (el navegador no permite enviar ubicación con la
 * app cerrada).
 */
export default function LiveLocationSharer({ askOnOpen = false }: { askOnOpen?: boolean }) {
  const [active, setActive] = useState(0);
  const [permission, setPermission] = useState<GeoPermission>('unknown');
  const [askOpen, setAskOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [mini, setMini] = useState(() => {
    try {
      // Minimizado por defecto: sólo se abre si el usuario lo pide.
      return localStorage.getItem('dcanp-geo-mini2') !== '0';
    } catch {
      return true;
    }
  });
  const setMiniSaved = (v: boolean) => {
    setMini(v);
    try {
      localStorage.setItem('dcanp-geo-mini2', v ? '1' : '0');
    } catch {
      // ignorar
    }
  };
  const [error, setError] = useState('');
  // Pantalla encendida por defecto mientras reparte (el navegador corta el GPS con la pantalla apagada).
  const [keepAwake, setKeepAwakeState] = useState(() => {
    try {
      return localStorage.getItem('dcanp-geo-awake') !== '0';
    } catch {
      return true;
    }
  });
  const setKeepAwake = (v: boolean) => {
    setKeepAwakeState(v);
    try {
      localStorage.setItem('dcanp-geo-awake', v ? '1' : '0');
    } catch {
      // ignorar
    }
  };
  const [restart, setRestart] = useState(0);
  const watchId = useRef<number | null>(null);
  const lastSent = useRef(0);
  const wakeLock = useRef<any>(null);

  // Permiso de ubicación: se consulta al abrir la app y se sigue si cambia.
  useEffect(() => {
    if (!askOnOpen || !('geolocation' in navigator)) return;
    let status: PermissionStatus | null = null;
    const apply = (state: GeoPermission) => {
      setPermission(state);
      let snoozed = false;
      try {
        snoozed = sessionStorage.getItem(SNOOZE_KEY) === '1';
      } catch {
        // Sin almacenamiento: se pregunta igual.
      }
      setAskOpen(state === 'denied' || (state === 'prompt' && !snoozed));
    };
    let remembered = false;
    try {
      remembered = localStorage.getItem(GEO_OK_KEY) === '1';
    } catch {
      // ignorar
    }
    // Ya dio el permiso una vez (o es la app): se toma la ubicación en silencio y no se vuelve a preguntar.
    // Sólo se muestra el cartel si el celular dice que el permiso está BLOQUEADO.
    const silentCheck = () =>
      navigator.geolocation.getCurrentPosition(
        () => {
          setPermission('granted');
          setAskOpen(false);
          try {
            localStorage.setItem(GEO_OK_KEY, '1');
          } catch {
            // ignorar
          }
        },
        (err) => {
          if (err.code === err.PERMISSION_DENIED) apply('denied');
          else setPermission('granted'); // GPS lento o sin señal: no es falta de permiso.
        },
        { enableHighAccuracy: false, timeout: 20_000, maximumAge: 300_000 },
      );
    const perms = (navigator as any).permissions;
    if (remembered || isNativeApp()) {
      silentCheck();
      if (perms?.query) {
        perms
          .query({ name: 'geolocation' })
          .then((st: PermissionStatus) => {
            status = st;
            if (st.state === 'denied') apply('denied');
            st.onchange = () => (st.state === 'denied' ? apply('denied') : st.state === 'granted' && setPermission('granted'));
          })
          .catch(() => undefined);
      }
    } else if (perms?.query) {
      perms
        .query({ name: 'geolocation' })
        .then((st: PermissionStatus) => {
          status = st;
          if (st.state === 'granted') {
            try {
              localStorage.setItem(GEO_OK_KEY, '1');
            } catch {
              // ignorar
            }
          }
          apply(st.state as GeoPermission);
          st.onchange = () => apply(st.state as GeoPermission);
        })
        .catch(() => apply('prompt'));
    } else {
      // Navegadores sin consulta de permisos (iPhone viejo): si ya aceptó antes, se pide en silencio.
      let ok = false;
      try {
        ok = localStorage.getItem(GEO_OK_KEY) === '1';
      } catch {
        // ignorar
      }
      if (ok) navigator.geolocation.getCurrentPosition(() => setPermission('granted'), () => apply('prompt'));
      else apply('prompt');
    }
    return () => {
      if (status) status.onchange = null;
    };
  }, [askOnOpen]);

  const requestPermission = () => {
    setAsking(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        setAsking(false);
        setPermission('granted');
        setAskOpen(false);
        try {
          localStorage.setItem(GEO_OK_KEY, '1');
        } catch {
          // ignorar
        }
        // Primera ubicación al instante (si tiene jornada activa).
        const { data } = await (supabase as any).rpc('report_delivery_location', {
          p_lat: pos.coords.latitude,
          p_lng: pos.coords.longitude,
          p_accuracy: pos.coords.accuracy,
        });
        if (typeof data === 'number') setActive(data);
      },
      (err) => {
        setAsking(false);
        if (err.code === err.PERMISSION_DENIED) setPermission('denied');
      },
      { enableHighAccuracy: true, timeout: 30_000 },
    );
  };

  const snooze = () => {
    setAskOpen(false);
    try {
      sessionStorage.setItem(SNOOZE_KEY, '1');
    } catch {
      // ignorar
    }
  };

  // ¿Tiene jornada activa o links activos?
  useEffect(() => {
    let alive = true;
    const check = async () => {
      const { data } = await (supabase as any).rpc('my_active_tracking_count');
      if (alive) setActive(Number(data || 0));
    };
    void check();
    const timer = window.setInterval(check, CHECK_MS);
    // Al volver a la app (desbloquear el celular, cambiar de pestaña) se revisa al instante.
    const onVisible = () => document.visibilityState === 'visible' && void check();
    window.addEventListener('dcanp-tracking-created', check);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', check);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener('dcanp-tracking-created', check);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', check);
    };
  }, []);

  // Compartir ubicación sólo con links activos.
  const hasActive = active > 0;
  const native = isNativeApp();

  // 📱 App de Android: ubicación en segundo plano (pantalla apagada, otras apps).
  const [permsTick, setPermsTick] = useState(0);
  useEffect(() => {
    const on = () => setPermsTick((n) => n + 1);
    window.addEventListener('dcanp-perms-updated', on);
    return () => window.removeEventListener('dcanp-perms-updated', on);
  }, []);
  useEffect(() => {
    if (!hasActive || !native) return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    startBackgroundLocation(
      async (p) => {
        setError('');
        if (Date.now() - lastSent.current < SEND_EVERY_MS) return;
        lastSent.current = Date.now();
        const { data } = await (supabase as any).rpc('report_delivery_location', { p_lat: p.lat, p_lng: p.lng, p_accuracy: p.accuracy, p_source: 'app' });
        if (typeof data === 'number') setActive(data);
      },
      (code) => {
        if (code === 'NOT_AUTHORIZED') {
          setError('Permití la ubicación «Todo el tiempo» para la app (tocá acá)');
          setPermission('denied');
        } else setError('Sin señal de GPS');
      },
    )
      .then((fn) => {
        if (cancelled) fn();
        else stop = fn;
      })
      .catch(() => setError('No se pudo iniciar la ubicación en segundo plano'));
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [hasActive, native, permsTick]);

  useEffect(() => {
    if (!hasActive || native || !('geolocation' in navigator)) return;
    const send = async (pos: GeolocationPosition, force = false) => {
      setError('');
      if (!force && Date.now() - lastSent.current < SEND_EVERY_MS) return;
      lastSent.current = Date.now();
      const { data } = await (supabase as any).rpc('report_delivery_location', {
        p_lat: pos.coords.latitude,
        p_lng: pos.coords.longitude,
        p_accuracy: pos.coords.accuracy,
      });
      if (typeof data === 'number') setActive(data);
    };
    const now = () =>
      navigator.geolocation.getCurrentPosition((pos) => void send(pos, true), () => undefined, {
        enableHighAccuracy: true,
        maximumAge: 10_000,
        timeout: 20_000,
      });
    // Al volver a la app (celular desbloqueado, otra app cerrada) el GPS del navegador
    // suele quedar dormido: se reinicia y se manda la ubicación al instante.
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      now();
      setRestart((n) => n + 1);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    window.addEventListener('online', onVisible);
    // Si el seguimiento se trabó (sin envíos hace más de 45 s con la app abierta), se pide de nuevo.
    const heartbeat = window.setInterval(() => {
      if (document.visibilityState === 'visible' && Date.now() - lastSent.current > 45_000) now();
    }, 20_000);
    watchId.current = navigator.geolocation.watchPosition(
      (pos) => void send(pos),
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setError('Permití la ubicación para aparecer en el mapa');
          setPermission('denied');
          if (askOnOpen) setAskOpen(true);
        } else setError('Sin señal de GPS');
      },
      { enableHighAccuracy: true, maximumAge: 5_000, timeout: 30_000 },
    );
    return () => {
      if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
      watchId.current = null;
      window.clearInterval(heartbeat);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('online', onVisible);
    };
  }, [hasActive, askOnOpen, restart, native]);

  // Pantalla encendida mientras comparte (si el navegador lo permite).
  useEffect(() => {
    const nav = navigator as any;
    if (!hasActive || !keepAwake || !nav.wakeLock) return;
    let released = false;
    const request = async () => {
      try {
        wakeLock.current = await nav.wakeLock.request('screen');
      } catch {
        // El navegador no lo permitió ahora: se vuelve a intentar al volver a la app.
      }
    };
    void request();
    const onVisible = () => document.visibilityState === 'visible' && !released && void request();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      released = true;
      document.removeEventListener('visibilitychange', onVisible);
      void wakeLock.current?.release?.();
    };
  }, [hasActive, keepAwake]);

  const askCard = askOpen ? (
    <div className="fixed inset-0 z-[1000] flex items-end justify-center bg-black/60 p-3 backdrop-blur-sm sm:items-center">
      <div className="w-full max-w-sm rounded-3xl border border-border bg-background p-5 shadow-2xl">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-500 to-sky-500 text-3xl">📍</div>
        {permission === 'denied' ? (
          <>
            <h3 className="mt-3 text-center text-lg font-black">La ubicación está bloqueada</h3>
            <p className="mt-1 text-center text-sm text-muted-foreground">
              Sin ubicación no aparecés en el mapa ni los clientes ven tu 🛵. Activala una vez y queda guardada:
            </p>
            <ul className="mt-3 space-y-1.5 rounded-xl bg-secondary/50 p-3 text-xs">
              {isIOS() ? (
                <>
                  <li>
                    1. <b>Ajustes</b> del iPhone › <b>Privacidad</b> › <b>Localización</b>: activada.
                  </li>
                  <li>
                    2. <b>Ajustes</b> › <b>Safari</b> (o la app que uses) › <b>Ubicación</b> › <b>Permitir</b>.
                  </li>
                  <li>3. Volvé a abrir la app DCANP.</li>
                </>
              ) : (
                <>
                  <li>
                    1. Tocá el <b>🔒 candado</b> o los <b>⋮ tres puntos</b> junto a la dirección de la página.
                  </li>
                  <li>
                    2. <b>Permisos</b> / <b>Configuración del sitio</b> › <b>Ubicación</b> › <b>Permitir</b>.
                  </li>
                  <li>
                    3. En el celular, la ubicación (GPS) también tiene que estar encendida.
                  </li>
                </>
              )}
            </ul>
            <div className="mt-4 flex gap-2">
              <button type="button" className="nav-btn flex-1" onClick={snooze}>
                Después
              </button>
              <button type="button" className="nav-btn active flex-1" onClick={() => window.location.reload()}>
                Ya la activé
              </button>
            </div>
          </>
        ) : (
          <>
            <h3 className="mt-3 text-center text-lg font-black">Activá tu ubicación</h3>
            <p className="mt-1 text-center text-sm text-muted-foreground">
              Se usa sólo durante tu jornada (mientras tengas pedidos del día y hasta que toques <b>Finalicé mi día</b>) para el mapa en vivo y
              para que tus clientes vean la 🛵 llegando.
            </p>
            <p className="mt-2 text-center text-[11px] text-muted-foreground">
              Cuando el navegador pregunte, elegí <b>Permitir</b>{isIOS() ? '' : ' (o "Permitir siempre en este sitio")'}: queda guardado y no te
              vuelve a preguntar.
            </p>
            <div className="mt-4 flex gap-2">
              <button type="button" className="nav-btn flex-1" onClick={snooze}>
                Ahora no
              </button>
              <button type="button" className="nav-btn active flex-1" disabled={asking} onClick={requestPermission}>
                {asking ? 'Esperando…' : '📍 Activar ubicación'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  ) : null;

  if (!active) return askCard;

  return (
    <>
    {askCard}
    {mini && !error ? (
      <button
        type="button"
        title="Compartiendo tu ubicación (tocá para ver)"
        aria-label="Compartiendo tu ubicación"
        className="fixed bottom-1.5 left-1.5 z-40 flex h-5 w-5 items-center justify-center rounded-full bg-background/70 opacity-50 transition-opacity hover:opacity-100"
        onClick={() => setMiniSaved(false)}
      >
        <span className="h-2 w-2 rounded-full bg-emerald-400" />
      </button>
    ) : (
    <div className="fixed bottom-3 left-3 z-50 max-w-[calc(100vw-24px)] rounded-2xl border border-emerald-500/40 bg-background/95 px-3 py-2 text-xs shadow-xl backdrop-blur">
      <button type="button" className="float-right ml-2 text-muted-foreground" onClick={() => setMiniSaved(true)} title="Minimizar">
        ▾
      </button>
      <div className="flex items-center gap-2 font-bold">
        <span className="relative flex h-2.5 w-2.5">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
          <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-400" />
        </span>
        🛵 Compartiendo tu ubicación · {active} entrega{active === 1 ? '' : 's'} pendiente{active === 1 ? '' : 's'}
      </div>
      <div className="mt-0.5 text-[11px] text-muted-foreground">
        {error ? (
          native ? (
            <button type="button" className="text-left underline" onClick={() => void openAppSettings()}>
              {error}
            </button>
          ) : (
            error
          )
        ) : native ? (
          'Sigue aunque bloquees el celular o uses otras apps. Se apaga sola al tocar "Finalicé mi día".'
        ) : (
          'Se apaga solo al tocar "Finalicé mi día". Mantené la app abierta mientras repartís.'
        )}
      </div>
      {isAndroidBrowser() && (
        <a href={ANDROID_APP_URL} className="mt-1 block text-[11px] font-bold text-emerald-400 underline">
          📱 Instalá la app DCANP Delivery para seguir en el mapa con la pantalla apagada
        </a>
      )}
      {'wakeLock' in navigator && (
        <label className="mt-1 flex items-center gap-1.5 text-[11px]">
          <input type="checkbox" checked={keepAwake} onChange={(e) => setKeepAwake(e.target.checked)} />
          Mantener la pantalla encendida
        </label>
      )}
    </div>
    )}
    </>
  );
}
