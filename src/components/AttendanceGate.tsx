import { useEffect, useState, type ReactNode } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { pyToday } from '@/lib/pyTime';

/**
 * 🕒 El delivery tiene que marcar su entrada del día en Asistencia antes de ver o
 * trabajar sus pedidos. Si no la marcó, muestra un aviso con el botón para ir.
 */

export function useAttendanceToday(enabled: boolean) {
  const { profile } = useAuth();
  const email = String(profile?.email || '').trim().toLowerCase();
  const [state, setState] = useState<'loading' | 'ok' | 'missing' | 'absent'>('loading');

  useEffect(() => {
    if (!enabled || !email) return;
    let alive = true;
    const check = async () => {
      const { data, error } = await (supabase as any)
        .from('delivery_attendance')
        .select('status, started_at')
        .ilike('delivery_email', email)
        .eq('day', pyToday());
      if (!alive) return;
      // Si no se pudo consultar, no se bloquea (que el delivery pueda trabajar igual).
      if (error) return setState('ok');
      const rows = (data || []) as { status: string; started_at: string | null }[];
      if (rows.some((r) => r.started_at && r.status !== 'NO_ASISTE')) setState('ok');
      else if (rows.some((r) => r.status === 'NO_ASISTE')) setState('absent');
      else setState('missing');
    };
    void check();
    const onVisible = () => document.visibilityState === 'visible' && void check();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('dcanp-attendance-changed', check);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('dcanp-attendance-changed', check);
    };
  }, [enabled, email]);

  return enabled ? state : 'ok';
}

export const goToAttendance = () => window.dispatchEvent(new CustomEvent('dcanp-go', { detail: 'attendance' }));

export default function AttendanceGate({ children, enabled }: { children: ReactNode; enabled: boolean }) {
  const state = useAttendanceToday(enabled);
  if (state === 'ok') return <>{children}</>;
  if (state === 'loading') return <div className="py-16 text-center text-sm text-muted-foreground">Verificando tu asistencia…</div>;
  return (
    <div className="mx-auto my-8 max-w-md rounded-3xl border border-amber-500/40 bg-slate-950/80 p-6 text-center text-white shadow-2xl">
      <div className="text-5xl">🕒</div>
      <h3 className="mt-2 text-xl font-black">{state === 'absent' ? 'Marcaste que hoy no asistís' : 'Primero marcá tu entrada'}</h3>
      <p className="mt-2 text-sm text-slate-300">
        {state === 'absent'
          ? 'Para trabajar tus pedidos, quitá el «No asistiré hoy» y marcá tu entrada en Asistencia.'
          : 'Para ver y trabajar tus pedidos es obligatorio iniciar tu jornada en Asistencia.'}
      </p>
      <button type="button" className="mt-5 w-full rounded-2xl bg-gradient-to-r from-emerald-500 to-green-600 py-3 text-base font-black" onClick={goToAttendance}>
        🕒 Ir a Asistencia y marcar entrada
      </button>
    </div>
  );
}
