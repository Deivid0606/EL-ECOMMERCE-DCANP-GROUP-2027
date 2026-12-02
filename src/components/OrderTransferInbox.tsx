import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';

/**
 * 🔁 Traspaso de pedidos entre deliverys.
 * - Al delivery que tiene el pedido le aparece la solicitud para Aceptar / Rechazar.
 * - Al que la pidió le aparece «Esperando…» con opción de cancelar.
 */

type Transfer = {
  id: string;
  order_id: string;
  incoming: boolean;
  from_name: string | null;
  to_name: string | null;
  order_number: string | null;
  customer_name: string | null;
  city: string | null;
  status: string | null;
  total_gs: number | null;
  created_at: string;
};

const nf = (n: number) => new Intl.NumberFormat('es-PY').format(Math.round(Number(n) || 0));

export async function requestOrderTransfer(orderId: string) {
  const { error } = await (supabase as any).rpc('request_order_transfer', { p_order_id: orderId });
  if (error) {
    toast.error(error.message);
    return false;
  }
  toast.success('🔁 Solicitud enviada. Cuando el otro delivery acepte, el pedido pasa a ser tuyo.');
  window.dispatchEvent(new Event('dcanp-transfers-changed'));
  return true;
}

export default function OrderTransferInbox() {
  const [items, setItems] = useState<Transfer[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await (supabase as any).rpc('my_order_transfers');
    if (!error) setItems((data || []) as Transfer[]);
  }, []);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 20000);
    const onChange = () => void load();
    const onVis = () => document.visibilityState === 'visible' && void load();
    window.addEventListener('dcanp-transfers-changed', onChange);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(t);
      window.removeEventListener('dcanp-transfers-changed', onChange);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [load]);

  const respond = async (t: Transfer, accept: boolean) => {
    if (t.incoming && accept && !window.confirm(`¿Pasarle el pedido ${t.order_number || ''} a ${t.to_name || 'otro delivery'}? Deja de ser tuyo.`)) return;
    setBusy(t.id);
    const { data, error } = await (supabase as any).rpc('respond_order_transfer', { p_id: t.id, p_accept: accept });
    setBusy(null);
    if (error) toast.error(error.message);
    else {
      const st = data?.status;
      toast.success(st === 'ACCEPTED' ? '✅ Pedido traspasado' : st === 'REJECTED' ? 'Solicitud rechazada' : 'Solicitud cancelada');
      if (st === 'ACCEPTED') window.dispatchEvent(new Event('dcanp-orders-changed'));
    }
    void load();
  };

  if (!items.length) return null;

  return (
    <div className="fixed inset-x-0 bottom-3 z-[1900] mx-auto flex w-[min(96vw,30rem)] flex-col gap-2 px-2">
      {items.map((t) => (
        <div
          key={t.id}
          className={`rounded-2xl border p-3 text-white shadow-2xl backdrop-blur ${
            t.incoming ? 'border-amber-400/50 bg-amber-950/95' : 'border-sky-400/40 bg-slate-950/95'
          }`}
        >
          <div className="text-[10px] font-black uppercase tracking-widest text-amber-200/90">
            {t.incoming ? '🔁 Te piden un pedido' : '⏳ Esperando que acepten tu solicitud'}
          </div>
          <div className="mt-1 text-sm font-bold">
            {t.incoming ? (
              <>
                <b>{t.to_name}</b> quiere llevar tu pedido <b>{t.order_number}</b>
              </>
            ) : (
              <>
                Le pediste a <b>{t.from_name}</b> el pedido <b>{t.order_number}</b>
              </>
            )}
          </div>
          <div className="text-xs text-white/70">
            {[t.customer_name, t.city, t.status, t.total_gs ? `Gs ${nf(t.total_gs)}` : ''].filter(Boolean).join(' · ')}
          </div>
          <div className="mt-2 flex gap-2">
            {t.incoming ? (
              <>
                <button
                  type="button"
                  disabled={busy === t.id}
                  className="flex-1 rounded-xl bg-emerald-500 px-3 py-2 text-sm font-black text-white disabled:opacity-50"
                  onClick={() => void respond(t, true)}
                >
                  ✅ Aceptar traspaso
                </button>
                <button
                  type="button"
                  disabled={busy === t.id}
                  className="rounded-xl bg-white/10 px-3 py-2 text-sm font-bold disabled:opacity-50"
                  onClick={() => void respond(t, false)}
                >
                  ✕ Rechazar
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={busy === t.id}
                className="rounded-xl bg-white/10 px-3 py-1.5 text-xs font-bold disabled:opacity-50"
                onClick={() => void respond(t, false)}
              >
                Cancelar solicitud
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
