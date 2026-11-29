import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';

/**
 * 💲 Precios especiales de un producto por vendedor (admin o proveedor del producto).
 * Sólo los ve ese vendedor; los demás siguen viendo el precio de lista.
 */

const sb = supabase as any;
const nf = (n: number) => new Intl.NumberFormat('es-PY').format(Math.round(Number(n) || 0));
const lc = (v: unknown) => String(v ?? '').trim().toLowerCase();

export default function SellerPricesModal({
  product,
  onClose,
}: {
  product: { id: string; title: string; sku?: string | null; provider_price_gs?: number | null };
  onClose: () => void;
}) {
  const [rows, setRows] = useState<{ seller_email: string; price_gs: number; updated_at: string }[]>([]);
  const [sellers, setSellers] = useState<{ email: string; name: string }[]>([]);
  const [seller, setSeller] = useState('');
  const [q, setQ] = useState('');
  const [price, setPrice] = useState('');
  const [busy, setBusy] = useState(false);
  const base = Number(product.provider_price_gs || 0);

  const load = async () => {
    const { data, error } = await sb.from('product_seller_prices').select('seller_email, price_gs, updated_at').eq('product_id', product.id).order('updated_at', { ascending: false });
    if (error) toast.error(error.message);
    setRows(data || []);
  };

  useEffect(() => {
    void load();
    void (async () => {
      const { data: roles } = await supabase.from('user_roles').select('user_id').eq('role', 'VENDEDOR' as any).eq('approved', true);
      const ids = (roles || []).map((r: any) => r.user_id);
      if (!ids.length) return;
      const { data } = await supabase.from('profiles').select('email, name').in('user_id', ids);
      setSellers(
        (data || [])
          .filter((p: any) => p.email)
          .map((p: any) => ({ email: lc(p.email), name: p.name || p.email }))
          .sort((a, b) => a.name.localeCompare(b.name, 'es')),
      );
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product.id]);

  const nameOf = (email: string) => sellers.find((s) => s.email === lc(email))?.name || email;

  const save = async (email: string, value: number | null) => {
    setBusy(true);
    const { error } = await sb.rpc('set_seller_price', { p_product_id: product.id, p_seller: email, p_price: value });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success(value === null ? 'Precio especial quitado' : `Precio especial guardado: Gs ${nf(value)}`);
    setSeller('');
    setPrice('');
    void load();
  };

  const filtered = sellers.filter((s) => !q || lc(s.name).includes(lc(q)) || s.email.includes(lc(q)));
  const priceNum = Number(price.replace(/\D/g, ''));

  return createPortal(
    <div className="fixed inset-0 z-[2000] flex items-end justify-center bg-black/70 p-3 backdrop-blur-sm sm:items-center" onClick={onClose}>
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-3xl border border-white/10 bg-slate-950 p-5 text-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-black">💲 Precios especiales</h3>
            <p className="text-xs text-slate-400">
              {product.title} {product.sku ? `· ${product.sku}` : ''} · Precio de lista <b className="text-white">Gs {nf(base)}</b>
            </p>
          </div>
          <button className="nav-btn !px-3" onClick={onClose}>
            ✕
          </button>
        </div>
        <p className="mt-2 rounded-xl bg-violet-500/10 p-2 text-[11px] text-violet-200">
          Sólo el vendedor elegido ve su precio. En sus pedidos ese es el costo y su comisión sube la diferencia. Los demás no se enteran.
        </p>

        <div className="mt-4 space-y-2 rounded-2xl border border-white/10 bg-slate-900/70 p-3">
          <div className="text-xs font-black uppercase text-slate-400">Agregar / cambiar</div>
          <input className="app-input" placeholder="🔎 Buscar vendedor" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="app-input" value={seller} onChange={(e) => setSeller(e.target.value)}>
            <option value="">Elegí el vendedor…</option>
            {filtered.map((s) => (
              <option key={s.email} value={s.email}>
                {s.name} · {s.email}
              </option>
            ))}
          </select>
          <div className="flex gap-2">
            <input className="app-input flex-1" inputMode="numeric" placeholder="Su precio (Gs)" value={price} onChange={(e) => setPrice(e.target.value)} />
            <button className="nav-btn active" disabled={busy || !seller || !priceNum} onClick={() => void save(seller, priceNum)}>
              Guardar
            </button>
          </div>
          {seller && priceNum > 0 && base > 0 && (
            <div className={`text-xs font-bold ${priceNum < base ? 'text-emerald-300' : 'text-amber-300'}`}>
              {priceNum < base ? `Descuento de Gs ${nf(base - priceNum)} por unidad` : `Ojo: es igual o más caro que el de lista`}
            </div>
          )}
        </div>

        <div className="mt-4">
          <div className="mb-2 text-xs font-black uppercase text-slate-400">Vendedores con precio especial ({rows.length})</div>
          {rows.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/10 py-6 text-center text-sm text-slate-500">Nadie tiene precio especial en este producto.</div>
          ) : (
            <div className="space-y-1.5">
              {rows.map((r) => (
                <div key={r.seller_email} className="flex items-center gap-2 rounded-xl bg-slate-900/70 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-black">{nameOf(r.seller_email)}</div>
                    <div className="truncate text-[10px] text-slate-500">{r.seller_email}</div>
                  </div>
                  <div className="text-right">
                    <div className="font-black text-emerald-300">Gs {nf(r.price_gs)}</div>
                    {base > Number(r.price_gs) && <div className="text-[10px] text-slate-400">-{nf(base - Number(r.price_gs))}</div>}
                  </div>
                  <button
                    className="rounded-lg bg-white/10 px-2 py-1 text-xs"
                    onClick={() => {
                      setSeller(lc(r.seller_email));
                      setPrice(String(r.price_gs));
                    }}
                  >
                    ✏️
                  </button>
                  <button
                    className="rounded-lg bg-rose-500/20 px-2 py-1 text-xs text-rose-300"
                    disabled={busy}
                    onClick={() => confirm(`¿Quitar el precio especial de ${nameOf(r.seller_email)}?`) && void save(r.seller_email, null)}
                  >
                    🗑️
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
