import { useCallback, useEffect, useState } from 'react';
import PhotoPicker from '@/components/PhotoPicker';
import { useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useRescheduleDialog } from '@/components/RescheduleDialog';
import { cleanLocationError, requireDeliveryLocation } from '@/lib/requireLocation';

/**
 * ⚡ Reporte rápido de un pedido: el link que va al pie del mensaje al cliente
 * (#/r/<id>). Lo abre el delivery (o admin / proveedor) y con un toque marca
 * ENTREGADO, NO CONTESTA, REAGENDADO o CANCELADO.
 */

const nf = (n: number) => new Intl.NumberFormat('es-PY').format(Math.round(Number(n) || 0));
const NEEDS_PROOF = ['NO CONTESTA', 'CANCELADO', 'CANCELÓ POR WHATSAPP'];
const lc = (s: any) => String(s || '').trim().toLowerCase();

export default function QuickReportView() {
  const { id = '' } = useParams();
  const { profile } = useAuth();
  const [order, setOrder] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [file, setFile] = useState<File | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    // El link lleva el número de pedido (VENTA103900); los links viejos, el id.
    const ref = decodeURIComponent(id).trim();
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref);
    const { data } = await supabase
      .from('orders')
      .select('id, order_number, customer_name, phone, city, street, status, status4, total_gs, assigned_delivery, rescheduled_for, assigned_at')
      .eq(isUuid ? 'id' : 'order_number', ref)
      .order('assigned_at', { ascending: false, nullsFirst: false })
      .limit(1);
    setOrder((data && data[0]) || null);
    setLoading(false);
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  const reschedule = useRescheduleDialog(() => void load());
  const role = String(profile?.role || '').toUpperCase();
  const mine = order && lc(order.assigned_delivery) === lc(profile?.email);
  const canReport = order && (mine || role === 'ADMIN' || role === 'PROVEEDOR');

  const apply = async (status: string, message: string | null, attachment: string | null) => {
    if (role === 'DELIVERY' && !(await requireDeliveryLocation())) return false;
    setBusy(true);
    // ⚡ Se ve al instante; si el servidor lo rechaza, vuelve a como estaba.
    const prevStatus = order.status;
    setOrder((o: any) => (o && o.id === order.id ? { ...o, status } : o));
    const { error } = await (supabase as any).rpc('bulk_update_order_status', {
      p_order_ids: [order.id],
      p_status: status,
      p_message: message,
      p_attachment_url: attachment,
    });
    setBusy(false);
    if (error) {
      setOrder((o: any) => (o && o.id === order.id && o.status === status ? { ...o, status: prevStatus } : o));
      toast.error(cleanLocationError(error.message), { duration: 12000 });
      return false;
    }
    toast.success(`${order.order_number}: ${status}`);
    void load();
    return true;
  };

  const choose = async (status: string) => {
    if (status === 'REAGENDADO') {
      if (role === 'DELIVERY' && !(await requireDeliveryLocation())) return;
      reschedule.ask([order.id]);
      return;
    }
    if (NEEDS_PROOF.includes(status)) {
      setReport(status);
      setMsg('');
      setFile(null);
      return;
    }
    if (!window.confirm(`¿Marcar ${order.order_number} como ${status}?`)) return;
    await apply(status, null, null);
  };

  const submit = async () => {
    if (!report) return;
    if (!msg.trim()) return toast.error('Escribí qué pasó');
    if (!file) return toast.error('Adjuntá la captura');
    setBusy(true);
    const path = `order_attachments/${order.id}_${Date.now()}.${file.name.split('.').pop() || 'jpg'}`;
    const { error } = await supabase.storage.from('order_attachments').upload(path, file);
    setBusy(false);
    if (error) return toast.error('Error al subir la captura: ' + error.message);
    const url = supabase.storage.from('order_attachments').getPublicUrl(path).data.publicUrl;
    if (await apply(report, msg.trim(), url)) setReport(null);
  };

  const goHome = () => {
    window.location.hash = '#/';
  };

  return (
    <div className="mx-auto min-h-screen max-w-md bg-slate-950 p-4 text-white">
      <div className="rounded-3xl border border-cyan-500/25 bg-gradient-to-br from-cyan-500/15 via-slate-900/60 to-violet-500/10 p-5">
        <div className="text-[10px] font-black uppercase tracking-[0.25em] text-cyan-300/80">Reporte rápido</div>
        {loading ? (
          <div className="mt-2 text-sm text-slate-400">Cargando pedido…</div>
        ) : !order ? (
          <div className="mt-2 text-sm">❌ No se encontró el pedido o no tenés acceso.</div>
        ) : (
          <>
            <h2 className="text-2xl font-black">{order.order_number}</h2>
            <div className="text-sm text-slate-300">{[order.customer_name, order.city].filter(Boolean).join(' · ')}</div>
            {order.street && <div className="text-xs text-slate-400">{order.street}</div>}
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
              <span className="rounded-full bg-white/10 px-2 py-0.5 font-bold">{order.status4 || order.status || 'PENDIENTE'}</span>
              <span className="font-black text-amber-200">Gs {nf(order.total_gs)}</span>
            </div>
          </>
        )}
      </div>

      {order && !canReport && (
        <div className="mt-4 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm">
          ⛔ Este pedido no está asignado a tu usuario. Sólo el delivery del pedido puede reportarlo.
        </div>
      )}

      {order && canReport && (
        <div className="mt-4 grid gap-3">
          <button
            type="button"
            disabled={busy}
            className="rounded-3xl bg-gradient-to-r from-emerald-500 to-green-600 px-5 py-5 text-xl font-black shadow-xl disabled:opacity-50"
            onClick={() => void choose('ENTREGADO')}
          >
            ✅ ENTREGADO
          </button>
          <div className="grid grid-cols-2 gap-3">
            {[
              ['NO CONTESTA', '📵', 'from-amber-500 to-orange-600'],
              ['REAGENDADO', '📅', 'from-sky-500 to-blue-600'],
              ['CANCELADO', '✖️', 'from-rose-500 to-red-600'],
              ['CANCELÓ POR WHATSAPP', '💬', 'from-fuchsia-500 to-purple-600'],
            ].map(([st, icon, grad]) => (
              <button
                key={st}
                type="button"
                disabled={busy}
                className={`rounded-2xl bg-gradient-to-r ${grad} px-3 py-4 text-sm font-black shadow-lg disabled:opacity-50`}
                onClick={() => void choose(st)}
              >
                {icon} {st}
              </button>
            ))}
          </div>
        </div>
      )}

      <button type="button" className="nav-btn mt-5 w-full" onClick={goHome}>
        ← Ir a la app
      </button>

      {report && (
        <div className="fixed inset-0 z-[2000] flex items-end justify-center bg-black/60 p-3 backdrop-blur-sm sm:items-center" onClick={() => !busy && setReport(null)}>
          <div className="w-full max-w-sm rounded-3xl border border-white/10 bg-slate-950 p-5 text-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-black">{report}</h3>
            <p className="text-xs text-slate-400">
              {order?.order_number} · {order?.customer_name}
            </p>
            <label className="app-label mt-3">¿Qué pasó? *</label>
            <textarea className="app-input" rows={3} value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="Ej: llamé 3 veces y no atiende" />
            <label className="app-label mt-3">Captura (llamadas o chat) *</label>
            <PhotoPicker file={file} onFile={setFile} />
            <div className="mt-4 flex gap-2">
              <button className="nav-btn flex-1" disabled={busy} onClick={() => setReport(null)}>
                Cancelar
              </button>
              <button className="nav-btn active flex-1" disabled={busy} onClick={() => void submit()}>
                {busy ? 'Enviando…' : 'Guardar'}
              </button>
            </div>
          </div>
        </div>
      )}
      {reschedule.modal}
    </div>
  );
}
