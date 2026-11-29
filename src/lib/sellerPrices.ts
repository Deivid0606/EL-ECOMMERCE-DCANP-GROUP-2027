import { supabase } from '@/integrations/supabase/client';

/**
 * 💲 Precios especiales del vendedor logueado: reemplaza el costo de lista de cada
 * producto por el suyo (sólo él ve los suyos; el servidor igual lo aplica al cargar).
 */
export async function applyMySellerPrices<T extends { id: string; provider_price_gs?: number | null }>(products: T[], email?: string | null): Promise<T[]> {
  const me = String(email || '').trim().toLowerCase();
  if (!me || !products.length) return products;
  const { data, error } = await (supabase as any).from('product_seller_prices').select('product_id, price_gs').eq('seller_email', me);
  if (error || !data?.length) return products;
  const map = new Map<string, number>((data as any[]).map((r) => [String(r.product_id), Number(r.price_gs)]));
  return products.map((p) =>
    map.has(p.id) ? ({ ...p, list_price_gs: p.provider_price_gs, provider_price_gs: map.get(p.id), special_price: true } as T) : p,
  );
}
