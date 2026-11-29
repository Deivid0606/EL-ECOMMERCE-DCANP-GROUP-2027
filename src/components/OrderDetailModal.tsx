import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { supabase } from '@/integrations/supabase/client';
import { orderLocationText } from '@/lib/orderLocation';

/**
 * 👁️ Guía completa de un pedido: cliente, dirección, ubicación GPS (link que se toca),
 * productos, montos, vendedor y proveedor.
 */

const nf = (n: number) => new Intl.NumberFormat('es-PY').format(Math.round(Number(n) || 0));
const fmt = (v?: string | null) =>
  v ? new Date(v).toLocaleString('es-PY', { timeZone: 'America/Asuncion', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
const mapsLink = (lat: number, lng: number) => `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;

/** Convierte links y coordenadas «lat, lng» en enlaces que se pueden tocar. */
export function Linkify({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const re = /(https?:\/\/[^\s|]+)|(-?\d{1,2}\.\d{3,})\s*,\s*(-?\d{1,3}\.\d{3,})/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const href = m[1] || mapsLink(Number(m[2]), Number(m[3]));
    parts.push(
      <a key={m.index} href={href} target="_blank" rel="noreferrer" className="break-all font-bold text-sky-400 underline">
        {m[1] ? '📍 ' + m[1] : `📍 ${m[2]}, ${m[3]}`}
      </a>,
    );
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

const items = (o: any): any[] => {
  try {
    const raw = typeof o?.items_json === 'string' ? JSON.parse(o.items_json || '[]') : o?.items_json || [];
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
};

const waPhone = (raw: string) => {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.startsWith('595')) return d;
  if (d.startsWith('0')) return `595${d.slice(1)}`;
  if (d.startsWith('9') && d.length >= 9) return `595${d}`;
  return d;
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 border-b border-white/5 py-1.5 text-sm">
      <span className="w-28 shrink-0 text-xs font-bold uppercase text-slate-400">{label}</span>
      <span className="min-w-0 flex-1 break-words">{children}</span>
    </div>
  );
}

export default function OrderDetailModal({ order, onClose, deliveryName, deliveryFee }: { order: any; onClose: () => void; deliveryName?: string; deliveryFee?: number }) {
  const [dest, setDest] = useState<{ lat: number; lng: number } | null>(null);
  const phone = String(order?.customer_phone || order?.phone || '').trim();
  const loc = orderLocationText(order);

  // Ubicación que se cargó en el seguimiento (si hay).
  useEffect(() => {
    let alive = true;
    void (async () => {
      const { data } = await (supabase as any).rpc('get_order_destination', { p_order_id: order.id });
      if (alive && data?.lat) setDest({ lat: Number(data.lat), lng: Number(data.lng) });
    })();
    return () => {
      alive = false;
    };
  }, [order.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const list = items(order);

  return createPortal(
    <div className="fixed inset-0 z-[2000] flex items-end justify-center bg-black/70 p-3 backdrop-blur-sm sm:items-center" onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-3xl border border-white/10 bg-slate-950 p-5 text-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <div className="text-[10px] font-black uppercase tracking-widest text-sky-300">Guía del pedido</div>
            <h3 className="text-xl font-black">{order.order_number || String(order.id).slice(0, 8)}</h3>
            <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] font-bold">
              <span className="rounded-full bg-white/10 px-2 py-0.5">{order.status || 'PENDIENTE'}</span>
              {order.status2 && order.status2 !== '--' && <span className="rounded-full bg-white/10 px-2 py-0.5">{order.status2}</span>}
              {order.shipping_type === 'ENCOMIENDA' && <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-amber-200">📮 Encomienda</span>}
            </div>
          </div>
          <button className="nav-btn !px-3" onClick={onClose}>
            ✕
          </button>
        </div>

        {(dest || loc) && (
          <a
            href={dest ? mapsLink(dest.lat, dest.lng) : /^https?:/i.test(loc || '') ? (loc as string) : mapsLink(Number(String(loc).split(',')[0]), Number(String(loc).split(',')[1]))}
            target="_blank"
            rel="noreferrer"
            className="mb-3 flex items-center gap-3 rounded-2xl bg-gradient-to-r from-blue-600 to-sky-500 p-3 font-black text-white shadow-lg"
          >
            <span className="text-2xl">📍</span>
            <span className="min-w-0 flex-1">
              Abrir ubicación del cliente (GPS)
              <span className="block truncate text-[11px] font-semibold text-white/80">{dest ? `${dest.lat.toFixed(5)}, ${dest.lng.toFixed(5)}` : loc}</span>
            </span>
            <span>↗</span>
          </a>
        )}

        <div className="rounded-2xl bg-slate-900/70 p-3">
          <Row label="Cliente">{order.customer_name || '—'}</Row>
          <Row label="Celular">
            {phone ? (
              <span className="flex flex-wrap items-center gap-2">
                <a href={`tel:${phone.replace(/[^\d+]/g, '')}`} className="font-bold text-sky-400 underline">
                  📞 {phone}
                </a>
                <a href={`https://wa.me/${waPhone(phone)}`} target="_blank" rel="noreferrer" className="font-bold text-green-400 underline">
                  💬 WhatsApp
                </a>
              </span>
            ) : (
              '—'
            )}
          </Row>
          <Row label="Departamento">{order.departamento || '—'}</Row>
          <Row label="Ciudad">{order.city || '—'}</Row>
          <Row label="Dirección">{order.street ? <Linkify text={String(order.street)} /> : '—'}</Row>
          {order.district && (
            <Row label="Barrio / Ref.">
              <Linkify text={String(order.district)} />
            </Row>
          )}
          {order.obs && (
            <Row label="Observación">
              <Linkify text={String(order.obs)} />
            </Row>
          )}
        </div>

        <div className="mt-3 rounded-2xl bg-slate-900/70 p-3">
          <div className="mb-1 text-xs font-black uppercase text-slate-400">🛍️ Productos</div>
          {list.length ? (
            list.map((it, i) => (
              <div key={i} className="flex justify-between gap-2 border-b border-white/5 py-1 text-sm">
                <span className="min-w-0 break-words">
                  {it.title || it.name || it.sku || 'Producto'} <b>×{Number(it.qty ?? it.quantity ?? 1)}</b>
                </span>
                {it.sku && <span className="shrink-0 text-[11px] text-slate-500">{it.sku}</span>}
              </div>
            ))
          ) : (
            <div className="text-sm text-slate-500">Sin detalle de productos</div>
          )}
          <div className="mt-2 flex justify-between text-base font-black">
            <span>Total a cobrar</span>
            <span className="text-amber-200">Gs {nf(Number(order.total_gs || 0))}</span>
          </div>
          {Number(deliveryFee || 0) > 0 && (
            <div className="flex justify-between text-sm font-bold text-emerald-300">
              <span>Tu ganancia (delivery)</span>
              <span>Gs {nf(Number(deliveryFee))}</span>
            </div>
          )}
        </div>

        <div className="mt-3 rounded-2xl bg-slate-900/70 p-3">
          <Row label="Delivery">{deliveryName || order.assigned_delivery || '—'}</Row>
          <Row label="Vendedor">{order.created_by || '—'}</Row>
          <Row label="Proveedor">{order.provider_emails_list || order.provider_email || '—'}</Row>
          <Row label="Creado">{fmt(order.created_at)}</Row>
          <Row label="Asignado">{fmt(order.assigned_at)}</Row>
          {order.rescheduled_for && <Row label="Reagendado">{String(order.rescheduled_for)}</Row>}
        </div>
      </div>
    </div>,
    document.body,
  );
}
