import { useState } from 'react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';

/**
 * ↩️ Estado 4 del pedido: «DEVUELTO A DEPÓSITO», lo marca el admin o el proveedor
 * sin cambiar el estado que puso el delivery. Lo ven vendedor, admin y proveedor.
 */

export const STATUS4_RETURNED = 'DEVUELTO A DEPÓSITO';

const fmt = (v?: string | null) =>
  v ? new Date(v).toLocaleString('es-PY', { timeZone: 'America/Asuncion', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';

export async function setStatus4(ids: string[], value: string | null) {
  const { data, error } = await (supabase as any).rpc('set_order_status4', { p_ids: ids, p_value: value });
  if (error) {
    toast.error(error.message);
    return 0;
  }
  const n = Number(data || 0);
  if (n) toast.success(value ? `↩️ ${n} pedido(s) marcados DEVUELTO A DEPÓSITO` : `Estado 4 quitado de ${n} pedido(s)`);
  else toast.error('No se cambió ningún pedido (sólo los de tus productos)');
  return n;
}

/** Insignia (para todos) y, para admin / proveedor, botón para marcar o quitar. */
export function Status4Badge({ order, canEdit = false, onChanged }: { order: any; canEdit?: boolean; onChanged?: () => void }) {
  const [busy, setBusy] = useState(false);
  const returned = String(order?.status4 || '').toUpperCase() === STATUS4_RETURNED;
  if (!returned && !canEdit) return null;
  if (returned) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <span className="inline-flex flex-col rounded-xl bg-gradient-to-r from-slate-600 to-slate-800 px-2.5 py-1 text-white shadow-md" title={order.status4_by ? `Marcado por ${order.status4_by}` : ''}>
          <span className="whitespace-nowrap text-[11px] font-black">↩️ Devuelto a depósito</span>
          {order.status4_at && <span className="whitespace-nowrap text-[10px] font-semibold text-white/80">📅 {fmt(order.status4_at)}</span>}
        </span>
        {canEdit && (
          <button
            type="button"
            disabled={busy}
            className="rounded-lg bg-white/10 px-1.5 py-0.5 text-[10px]"
            title="Quitar «Devuelto a depósito»"
            onClick={async () => {
              if (!window.confirm('¿Quitar «Devuelto a depósito» de este pedido?')) return;
              setBusy(true);
              if (await setStatus4([order.id], null)) onChanged?.();
              setBusy(false);
            }}
          >
            ✕
          </button>
        )}
      </span>
    );
  }
  return (
    <button
      type="button"
      disabled={busy}
      className="inline-flex whitespace-nowrap rounded-xl border border-slate-400/40 bg-slate-500/15 px-2.5 py-1 text-[11px] font-black text-slate-200 hover:bg-slate-500/25 disabled:opacity-50"
      title="Estado 4: el producto volvió al depósito (no cambia el estado del delivery)"
      onClick={async () => {
        setBusy(true);
        if (await setStatus4([order.id], STATUS4_RETURNED)) onChanged?.();
        setBusy(false);
      }}
    >
      ↩️ Devuelto a depósito
    </button>
  );
}

/**
 * 🤝 Estado 5: «CERRADO CON PROVEEDOR». El proveedor que gestiona pedidos de otro
 * proveedor marca que ya le pagó la plata. No cambia el RENDIDO ni el estado del delivery.
 */
export const STATUS5_CLOSED = 'CERRADO CON PROVEEDOR';

export async function setStatus5(ids: string[], value: string | null) {
  const { data, error } = await (supabase as any).rpc('set_order_status5', { p_ids: ids, p_value: value });
  if (error) {
    toast.error(error.message);
    return 0;
  }
  const n = Number(data || 0);
  if (n) toast.success(value ? `🤝 ${n} pedido(s) CERRADOS CON PROVEEDOR` : `Estado 5 quitado de ${n} pedido(s)`);
  else toast.error('No se cambió ningún pedido (sólo los que gestiona tu equipo)');
  return n;
}

/**
 * mode «badge»: sólo la insignia (con ✕ si puede editar). mode «button»: sólo el botón
 * «Cerrar con proveedor» (va junto a RENDIDO en cada pedido). Sin mode: las dos cosas.
 */
export function Status5Badge({ order, canEdit = false, onChanged, mode }: { order: any; canEdit?: boolean; onChanged?: () => void; mode?: 'badge' | 'button' }) {
  const [busy, setBusy] = useState(false);
  const closed = String(order?.status5 || '').toUpperCase() === STATUS5_CLOSED;
  if (closed && mode === 'button') return null;
  if (!closed && (!canEdit || mode === 'badge')) return null;
  if (closed) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <span className="inline-flex flex-col rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-600 px-2.5 py-1 text-white shadow-md" title={order.status5_by ? `Marcado por ${order.status5_by}` : ''}>
          <span className="whitespace-nowrap text-[11px] font-black">🤝 Cerrado con proveedor</span>
          {order.status5_at && <span className="whitespace-nowrap text-[10px] font-semibold text-white/80">💸 Pagado {fmt(order.status5_at)}</span>}
        </span>
        {canEdit && (
          <button
            type="button"
            disabled={busy}
            className="rounded-lg bg-white/10 px-1.5 py-0.5 text-[10px]"
            title="Quitar «Cerrado con proveedor»"
            onClick={async () => {
              if (!window.confirm('¿Quitar «Cerrado con proveedor» de este pedido?')) return;
              setBusy(true);
              if (await setStatus5([order.id], null)) onChanged?.();
              setBusy(false);
            }}
          >
            ✕
          </button>
        )}
      </span>
    );
  }
  return (
    <button
      type="button"
      disabled={busy}
      className="inline-flex whitespace-nowrap rounded-xl border border-violet-400/40 bg-violet-500/15 px-2.5 py-1 text-[11px] font-black text-violet-200 hover:bg-violet-500/25 disabled:opacity-50"
      title="Estado 5: ya le pagaste la plata al proveedor del producto (no cambia el RENDIDO)"
      onClick={async () => {
        if (!window.confirm('¿Marcar como CERRADO CON PROVEEDOR? (ya le pagaste al proveedor)')) return;
        setBusy(true);
        if (await setStatus5([order.id], STATUS5_CLOSED)) onChanged?.();
        setBusy(false);
      }}
    >
      🤝 Cerrar con proveedor
    </button>
  );
}
