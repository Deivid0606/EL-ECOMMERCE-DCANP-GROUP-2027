import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';

/**
 * 👥 Equipos de deliverys (admin y proveedores): elegir a qué equipo (líder)
 * pertenece cada delivery, o dejarlo sin equipo.
 */

type Row = { user_id: string; email: string; name: string; owner_user_id: string | null; owner_name: string | null; members: number };

export default function DeliveryTeamsPanel() {
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [onlyTeams, setOnlyTeams] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await (supabase as any).rpc('delivery_team_overview');
    if (error) toast.error(error.message);
    setRows((data || []) as Row[]);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const leaders = useMemo(() => rows.filter((r) => r.members > 0), [rows]);
  const nameOf = (id: string | null) => rows.find((r) => r.user_id === id)?.name || '';

  const change = async (r: Row, owner: string) => {
    const next = owner || null;
    if (next === r.owner_user_id) return;
    const msg = next ? `¿Pasar a ${r.name} al equipo de ${nameOf(next)}?` : `¿Sacar a ${r.name} de su equipo (queda trabajando solo)?`;
    if (!window.confirm(msg)) return;
    setBusy(r.user_id);
    const { error } = await (supabase as any).rpc('set_delivery_team', { p_member: r.user_id, p_owner: next });
    setBusy(null);
    if (error) return toast.error(error.message);
    toast.success(next ? `${r.name} ahora es del equipo de ${nameOf(next)}` : `${r.name} quedó sin equipo`);
    void load();
  };

  const shown = rows.filter((r) => {
    if (onlyTeams && !r.owner_user_id && r.members === 0) return false;
    const t = q.trim().toLowerCase();
    return !t || r.name.toLowerCase().includes(t) || r.email.includes(t) || (r.owner_name || '').toLowerCase().includes(t);
  });

  return (
    <section className="mt-4 rounded-2xl border border-violet-500/25 bg-slate-950/60 p-4">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="text-lg font-black">👥 Equipos de deliverys</h3>
          <p className="text-xs text-muted-foreground">
            Elegí de qué equipo es cada delivery. Sus pedidos aparecen en los Cierres de equipo del líder. {leaders.length} equipo(s) armado(s).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input className="app-input !w-56" placeholder="🔎 Buscar delivery o equipo" value={q} onChange={(e) => setQ(e.target.value)} />
          <label className="flex items-center gap-1 text-xs font-bold">
            <input type="checkbox" checked={onlyTeams} onChange={(e) => setOnlyTeams(e.target.checked)} /> Sólo con equipo
          </label>
        </div>
      </div>

      {loading ? (
        <div className="py-8 text-center text-sm text-muted-foreground">Cargando deliverys…</div>
      ) : (
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
          {shown.map((r) => (
            <div key={r.user_id} className="flex items-center gap-2 rounded-xl border border-white/10 bg-slate-900/70 p-2.5">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-black">
                  {r.name}
                  {r.members > 0 && <span className="ml-1 rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-200">👑 Líder · {r.members}</span>}
                </div>
                <div className="truncate text-[10px] text-slate-500">{r.email}</div>
              </div>
              <select
                className="app-input !w-44 !py-1 text-xs"
                value={r.owner_user_id || ''}
                disabled={busy === r.user_id}
                onChange={(e) => void change(r, e.target.value)}
                title="Equipo al que pertenece"
              >
                <option value="">— Sin equipo</option>
                {rows
                  .filter((o) => o.user_id !== r.user_id && o.owner_user_id !== r.user_id)
                  .map((o) => (
                    <option key={o.user_id} value={o.user_id}>
                      Equipo de {o.name}
                    </option>
                  ))}
              </select>
            </div>
          ))}
          {!shown.length && <div className="col-span-full py-6 text-center text-sm text-muted-foreground">No hay deliverys con ese filtro.</div>}
        </div>
      )}
    </section>
  );
}
