import { useEffect, useMemo, useRef, useState } from 'react';
import { PARAGUAY_LOCATIONS } from '@/lib/paraguayLocations';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';

/**
 * 🌦️ Clima por ciudad (Open-Meteo: gratis, sin clave).
 * Buscás la ciudad con la lupa y ves el tiempo actual y las próximas horas.
 * Se actualiza solo cada 10 minutos.
 */

type Place = { name: string; department: string; lat: number; lon: number };
type Weather = {
  current: { temperature_2m: number; apparent_temperature: number; relative_humidity_2m: number; precipitation: number; weather_code: number; wind_speed_10m: number; is_day: number; time: string };
  hourly: { time: string[]; temperature_2m: number[]; precipitation_probability: number[]; weather_code: number[] };
  daily: { time: string[]; temperature_2m_max: number[]; temperature_2m_min: number[]; precipitation_probability_max: number[]; weather_code: number[] };
};

const STORAGE_KEY = 'dcanp-weather-cities';
const REFRESH_MS = 10 * 60 * 1000;

const plain = (v: string) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

const CODES: Record<number, [string, string]> = {
  0: ['☀️', 'Despejado'], 1: ['🌤️', 'Mayormente despejado'], 2: ['⛅', 'Parcialmente nublado'], 3: ['☁️', 'Nublado'],
  45: ['🌫️', 'Niebla'], 48: ['🌫️', 'Niebla'],
  51: ['🌦️', 'Llovizna leve'], 53: ['🌦️', 'Llovizna'], 55: ['🌧️', 'Llovizna fuerte'],
  61: ['🌧️', 'Lluvia leve'], 63: ['🌧️', 'Lluvia'], 65: ['🌧️', 'Lluvia fuerte'],
  66: ['🌧️', 'Lluvia helada'], 67: ['🌧️', 'Lluvia helada fuerte'],
  80: ['🌦️', 'Chaparrones'], 81: ['🌧️', 'Chaparrones fuertes'], 82: ['⛈️', 'Chaparrones muy fuertes'],
  95: ['⛈️', 'Tormenta'], 96: ['⛈️', 'Tormenta con granizo'], 99: ['⛈️', 'Tormenta fuerte con granizo'],
};
const describe = (code: number, isDay = 1): [string, string] => {
  const c = CODES[code] || ['🌡️', 'Sin dato'];
  if (!isDay && code <= 1) return ['🌙', c[1]];
  return c;
};
const isBad = (code: number) => code >= 63 && code !== 71 && code !== 73;

const allCities = PARAGUAY_LOCATIONS.flatMap((d) => d.cities.map((c) => ({ city: c, department: d.department })));

async function geocode(city: string, department: string): Promise<Place | null> {
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=10&language=es&countryCode=PY`;
  const res = await fetch(url);
  if (!res.ok) return null;
  const json = await res.json();
  const list: any[] = json?.results || [];
  if (!list.length) return null;
  const dep = plain(department).replace(/^departamento\s+de\s+/, '');
  const best = list.find((r) => dep && plain(r.admin1 || '').includes(dep)) || list[0];
  return { name: city, department, lat: best.latitude, lon: best.longitude };
}

async function fetchWeather(p: Place): Promise<Weather> {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${p.lat}&longitude=${p.lon}` +
    '&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,is_day' +
    '&hourly=temperature_2m,precipitation_probability,weather_code' +
    '&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code' +
    '&timezone=America%2FAsuncion&forecast_days=3';
  const res = await fetch(url);
  if (!res.ok) throw new Error('No se pudo obtener el clima');
  return res.json();
}

function cleanPlaces(v: unknown): Place[] {
  return Array.isArray(v)
    ? (v.filter((p) => p && typeof p.lat === 'number' && typeof p.lon === 'number') as Place[]).slice(0, 12)
    : [];
}

const storageKey = (userId?: string) => (userId ? `${STORAGE_KEY}:${userId}` : STORAGE_KEY);

function loadSaved(userId?: string): Place[] {
  try {
    const own = localStorage.getItem(storageKey(userId));
    return cleanPlaces(JSON.parse(own ?? localStorage.getItem(STORAGE_KEY) ?? '[]'));
  } catch {
    return [];
  }
}

function WeatherCard({ place, tick, onRemove }: { place: Place; tick: number; onRemove: () => void }) {
  const [data, setData] = useState<Weather | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    fetchWeather(place)
      .then((w) => alive && (setData(w), setError('')))
      .catch(() => alive && setError('No se pudo cargar el clima. Reintentando en unos minutos…'));
    return () => {
      alive = false;
    };
  }, [place, tick]);

  const next = useMemo(() => {
    if (!data) return [];
    const now = data.current.time.slice(0, 13);
    const start = Math.max(0, data.hourly.time.findIndex((t) => t.slice(0, 13) >= now));
    return data.hourly.time.slice(start, start + 12).map((t, i) => ({
      hour: t.slice(11, 16),
      temp: data.hourly.temperature_2m[start + i],
      rain: data.hourly.precipitation_probability[start + i],
      code: data.hourly.weather_code[start + i],
    }));
  }, [data]);

  const c = data?.current;
  const [icon, label] = c ? describe(c.weather_code, c.is_day) : ['⏳', 'Cargando…'];
  const alert = c && (isBad(c.weather_code) || next.slice(0, 4).some((h) => isBad(h.code) || h.rain >= 70));

  return (
    <div className={`min-w-0 overflow-hidden rounded-2xl border bg-card p-3 sm:p-4 ${alert ? 'border-red-500/60' : 'border-border'}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-lg font-black">{place.name}</div>
          <div className="truncate text-xs text-muted-foreground">{place.department}</div>
        </div>
        <button
          className="-mr-1 -mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={onRemove}
          title="Quitar ciudad"
          aria-label={`Quitar ${place.name}`}
        >
          ✕
        </button>
      </div>

      {error && <div className="mt-3 text-xs text-red-500">{error}</div>}

      {c && (
        <>
          <div className="mt-2 flex items-center gap-3 sm:gap-4">
            <div className="text-4xl leading-none sm:text-5xl">{icon}</div>
            <div className="min-w-0">
              <div className="text-3xl font-black sm:text-4xl">{Math.round(c.temperature_2m)}°</div>
              <div className="truncate text-sm font-semibold">{label}</div>
            </div>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-1.5 text-xs sm:grid-cols-4 sm:gap-2">
            {[
              ['🌡️', 'Sensación', `${Math.round(c.apparent_temperature)}°`],
              ['💧', 'Humedad', `${c.relative_humidity_2m}%`],
              ['🌬️', 'Viento', `${Math.round(c.wind_speed_10m)} km/h`],
              ['☔', 'Lluvia ahora', `${c.precipitation} mm`],
            ].map(([ic, name, value]) => (
              <div key={name} className="min-w-0 rounded-lg bg-muted/50 px-2 py-1.5">
                <div className="truncate text-[11px] text-muted-foreground">
                  {ic} {name}
                </div>
                <div className="text-sm font-bold">{value}</div>
              </div>
            ))}
          </div>

          {alert && (
            <div className="mt-3 rounded-lg bg-red-500/10 p-2 text-xs font-bold text-red-500">
              ⚠️ Lluvia o tormenta ahora o en las próximas horas: las entregas pueden atrasarse.
            </div>
          )}

          <div className="mt-3 text-xs font-bold">Próximas horas</div>
          <div className="-mx-3 mt-1 flex snap-x scroll-px-3 gap-1.5 overflow-x-auto overscroll-x-contain px-3 pb-1 sm:-mx-4 sm:scroll-px-4 sm:px-4 [scrollbar-width:thin]">
            {next.map((h, i) => (
              <div
                key={h.hour}
                className={`w-[52px] shrink-0 snap-start rounded-lg p-1.5 text-center text-xs ${
                  isBad(h.code) || h.rain >= 70 ? 'bg-sky-500/15' : 'bg-muted/50'
                }`}
              >
                <div className="text-muted-foreground">{i === 0 ? 'Ahora' : h.hour}</div>
                <div className="text-lg leading-6">{describe(h.code)[0]}</div>
                <div className="font-bold">{Math.round(h.temp)}°</div>
                <div className="text-[10px] text-sky-500">☔{h.rain ?? 0}%</div>
              </div>
            ))}
          </div>

          {data && (
            <div className="mt-3 grid grid-cols-3 gap-1.5 text-xs sm:gap-2">
              {data.daily.time.map((d, i) => (
                <div key={d} className="min-w-0 rounded-lg bg-muted/50 p-1.5 text-center sm:p-2">
                  <div className="truncate font-bold capitalize">
                    {i === 0 ? 'Hoy' : i === 1 ? 'Mañana' : new Date(`${d}T12:00:00`).toLocaleDateString('es-PY', { weekday: 'long' })}
                  </div>
                  <div className="text-lg">{describe(data.daily.weather_code[i])[0]}</div>
                  <div>
                    <b>{Math.round(data.daily.temperature_2m_max[i])}°</b> / {Math.round(data.daily.temperature_2m_min[i])}°
                  </div>
                  <div className="text-[10px] text-sky-500">☔ {data.daily.precipitation_probability_max[i] ?? 0}%</div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default function WeatherView() {
  const [query, setQuery] = useState('');
  const { user } = useAuth();
  const userId = user?.id;
  const [places, setPlaces] = useState<Place[]>(() => loadSaved(userId));
  const [loading, setLoading] = useState('');
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const [updatedAt, setUpdatedAt] = useState(new Date());
  // Lista ya sincronizada con la cuenta (evita pisar la nube antes de leerla).
  const syncedFor = useRef<string | null>(null);

  // Al entrar: lee las ciudades guardadas en la cuenta del usuario.
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    syncedFor.current = null;
    (async () => {
      const local = loadSaved(userId);
      try {
        const { data, error: err } = await (supabase as any)
          .from('user_weather_cities')
          .select('cities')
          .eq('user_id', userId)
          .maybeSingle();
        if (cancelled) return;
        if (err) throw err;
        if (data) {
          setPlaces(cleanPlaces(data.cities));
        } else {
          setPlaces(local);
          if (local.length) {
            await (supabase as any)
              .from('user_weather_cities')
              .upsert({ user_id: userId, cities: local, updated_at: new Date().toISOString() });
          }
        }
      } catch {
        if (!cancelled) setPlaces(local);
      }
      if (!cancelled) syncedFor.current = userId;
    })();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  // Cada cambio se guarda en el dispositivo y en la cuenta.
  useEffect(() => {
    try {
      localStorage.setItem(storageKey(userId), JSON.stringify(places));
    } catch {
      /* sin almacenamiento */
    }
    if (!userId || syncedFor.current !== userId) return;
    const t = window.setTimeout(() => {
      (supabase as any)
        .from('user_weather_cities')
        .upsert({ user_id: userId, cities: places, updated_at: new Date().toISOString() })
        .then(() => undefined, () => undefined);
    }, 400);
    return () => window.clearTimeout(t);
  }, [places, userId]);

  useEffect(() => {
    const id = window.setInterval(() => {
      setTick((t) => t + 1);
      setUpdatedAt(new Date());
    }, REFRESH_MS);
    return () => window.clearInterval(id);
  }, []);

  const suggestions = useMemo(() => {
    const q = plain(query);
    if (q.length < 2) return [];
    return allCities.filter((c) => plain(c.city).includes(q) || plain(c.department).includes(q)).slice(0, 12);
  }, [query]);

  const add = async (city: string, department: string) => {
    setError('');
    if (places.some((p) => plain(p.name) === plain(city) && p.department === department)) {
      setQuery('');
      return;
    }
    setLoading(city);
    try {
      const p = await geocode(city, department);
      if (!p) {
        setError(`No encontré «${city}» en el mapa del clima.`);
        return;
      }
      setPlaces((prev) => [p, ...prev].slice(0, 12));
      setQuery('');
    } catch {
      setError('No se pudo buscar la ciudad. Revisá tu conexión.');
    } finally {
      setLoading('');
    }
  };

  return (
    <div className="mx-auto w-full max-w-5xl overflow-x-hidden p-3 sm:p-5">
      <div className="rounded-2xl bg-gradient-to-r from-sky-600 to-indigo-700 p-4 text-white sm:p-5">
        <div className="text-xl font-black sm:text-2xl">🌦️ Clima por ciudad</div>
        <div className="text-xs opacity-90 sm:text-sm">
          Buscá la ciudad con la lupa para ver cómo está el tiempo ahora y en las próximas horas. Se actualiza solo cada 10 minutos.
        </div>
      </div>

      <div className="relative mt-3 sm:mt-4">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2">🔍</span>
        <input
          className="app-input h-12 w-full pl-10 pr-10 text-base"
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          placeholder="Buscar ciudad…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && suggestions[0]) void add(suggestions[0].city, suggestions[0].department);
          }}
        />
        {suggestions.length > 0 && (
          <div className="absolute z-20 mt-1 max-h-[60vh] w-full overflow-auto rounded-xl border border-border bg-popover shadow-lg">
            {suggestions.map((s) => (
              <button
                key={`${s.department}-${s.city}`}
                className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm hover:bg-muted active:bg-muted"
                onClick={() => void add(s.city, s.department)}
                disabled={!!loading}
              >
                <span className="min-w-0 truncate font-semibold">{s.city}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{loading === s.city ? 'Buscando…' : s.department}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {error && <div className="mt-2 text-sm text-red-500">{error}</div>}

      <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
        <span>Actualizado: {updatedAt.toLocaleTimeString('es-PY', { hour: '2-digit', minute: '2-digit' })}</span>
        {places.length > 0 && (
          <button
            className="rounded-full px-2 py-1 underline active:bg-muted"
            onClick={() => {
              setTick((t) => t + 1);
              setUpdatedAt(new Date());
            }}
          >
            🔄 Actualizar ahora
          </button>
        )}
      </div>

      {places.length === 0 ? (
        <div className="mt-8 text-center text-muted-foreground">
          <div className="text-5xl">🔍</div>
          <div className="mt-2 font-semibold">Buscá una ciudad para ver el clima</div>
          <div className="text-xs">Las ciudades que agregues quedan guardadas en tu cuenta y las ves desde cualquier dispositivo.</div>
        </div>
      ) : (
        <div className="mt-3 grid grid-cols-1 gap-3 sm:mt-4 sm:gap-4 lg:grid-cols-2">
          {places.map((p) => (
            <WeatherCard
              key={`${p.department}-${p.name}`}
              place={p}
              tick={tick}
              onRemove={() => setPlaces((prev) => prev.filter((x) => x !== p))}
            />
          ))}
        </div>
      )}

      <div className="mt-6 text-center text-[10px] text-muted-foreground">Datos del clima: Open-Meteo</div>
    </div>
  );
}
