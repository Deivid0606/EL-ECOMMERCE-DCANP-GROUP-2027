// 🤖 MCP de DCANP: conecta Claude (u otra IA compatible con MCP) a la cuenta de un usuario.
//
// URL: https://<proyecto>.supabase.co/functions/v1/dcanp-mcp?key=dcanp_xxx
// La clave se crea en la app (Perfil › Conectar con Claude). Cada consulta corre en la base
// con el MISMO usuario y permisos (RLS) que tiene en la app: un vendedor ve sus pedidos, un
// proveedor los de sus productos y el admin todo.
//
// Transporte: MCP «Streamable HTTP» sin sesión (cada POST es un JSON-RPC y se responde JSON).
import postgres from 'npm:postgres@3.4.4';

const PROTOCOL = '2025-06-18';
const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
const STORE = 'https://mitienda.el-ecommercedcanpgroup.com';
const APP = 'https://www.el-ecommercedcanpgroup.com';
const CANCELLED = ['CANCELADO', 'CANCELÓ POR WHATSAPP', 'RECHAZADO', 'RECHAZADO EN EL LUGAR', 'NO DESEA', 'REPETIDO'];
const DELIVERED = ['ENTREGADO', 'ENCOMIENDA ENTREGADA'];
const OPEN = ['PENDIENTE', 'EN RUTA', 'NO CONTESTA', 'REAGENDADO'];

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id, accept',
  'Access-Control-Allow-Methods': 'POST, GET, DELETE, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

type User = { id: string; email: string; name: string; role: string };
type Tx = postgres.TransactionSql;

class UserError extends Error {}

const num = (v: unknown) => Number(v ?? 0) || 0;
const nf = (n: number) => new Intl.NumberFormat('es-PY').format(Math.round(n));
const lc = (v: unknown) => String(v ?? '').trim().toLowerCase();
const fold = (v: unknown) => lc(v).normalize('NFD').replace(/[̀-ͯ]/g, '');
const isDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const slugify = (v: string) =>
  v.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

async function range(tx: Tx, a: Record<string, unknown>) {
  const [{ today }] = await tx`select (now() at time zone 'America/Asuncion')::date::text as today`;
  const desde = isDate(a.desde) ? String(a.desde) : String(today);
  const hasta = isDate(a.hasta) ? String(a.hasta) : isDate(a.desde) ? String(a.desde) : String(today);
  if (desde > hasta) throw new UserError('«desde» no puede ser posterior a «hasta».');
  return { desde, hasta };
}

// ───────────────────────────── Herramientas ─────────────────────────────

const TOOLS = [
  {
    name: 'mi_cuenta',
    description: 'Muestra con qué usuario y rol está conectado el MCP (qué datos puede ver y hacer).',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'resumen_ventas',
    description:
      'Resumen de ventas de DCANP en un rango de fechas (hora de Paraguay): cantidad de ventas, facturación (sin cancelados), pedidos por estado, entregados, rendidos y pendientes. Sin fechas = hoy. Sólo incluye los pedidos que el usuario puede ver.',
    inputSchema: {
      type: 'object',
      properties: {
        desde: { type: 'string', description: 'Fecha inicial AAAA-MM-DD (por defecto hoy)' },
        hasta: { type: 'string', description: 'Fecha final AAAA-MM-DD (por defecto igual a desde)' },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'entregas_por_delivery',
    description:
      'Rendimiento de cada delivery en un rango de fechas: entregados (por fecha real de entrega), cancelados/devueltos, pendientes abiertos ahora, monto entregado y efectividad. Sin fechas = hoy.',
    inputSchema: {
      type: 'object',
      properties: {
        desde: { type: 'string', description: 'AAAA-MM-DD' },
        hasta: { type: 'string', description: 'AAAA-MM-DD' },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'listar_pedidos',
    description:
      'Lista pedidos (más nuevos primero) filtrando por fecha de creación, estado o texto (número de pedido, cliente, teléfono o ciudad).',
    inputSchema: {
      type: 'object',
      properties: {
        desde: { type: 'string', description: 'AAAA-MM-DD (por defecto hoy)' },
        hasta: { type: 'string', description: 'AAAA-MM-DD' },
        estado: { type: 'string', description: 'Ej: PENDIENTE, EN RUTA, ENTREGADO, CANCELADO, NO CONTESTA, REAGENDADO, DEVUELTO A DEPÓSITO' },
        buscar: { type: 'string', description: 'Número de pedido, nombre, teléfono o ciudad' },
        limite: { type: 'number', description: 'Máximo de pedidos (1-100, por defecto 20)' },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'ver_pedido',
    description: 'Detalle completo de un pedido por su número (ej. VENTA103900 o A1796...): cliente, dirección, productos, estados, delivery e historial.',
    inputSchema: { type: 'object', properties: { numero: { type: 'string' } }, required: ['numero'] },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'listar_productos',
    description: 'Productos que el usuario puede vender, con SKU, precio sugerido, costo del vendedor (incluye precio especial) y stock.',
    inputSchema: {
      type: 'object',
      properties: {
        buscar: { type: 'string', description: 'Nombre o SKU' },
        limite: { type: 'number', description: '1-100 (por defecto 30)' },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'ciudades_delivery',
    description: 'Ciudades habilitadas para cargar pedidos y el costo de delivery de cada una. Usar el nombre exacto en cargar_pedido.',
    inputSchema: { type: 'object', properties: { buscar: { type: 'string', description: 'Parte del nombre de la ciudad o departamento' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'cargar_pedido',
    description:
      'Carga un pedido nuevo con las mismas reglas que el formulario de la app (productos habilitados, stock, ciudad con cobertura, costo de delivery y comisión). Antes de llamar, confirmá los datos con el usuario. precio_total_gs es el precio TOTAL de la línea (ej. 2 unidades por 129.000 → 129000).',
    inputSchema: {
      type: 'object',
      properties: {
        cliente: { type: 'string', description: 'Nombre y apellido del cliente' },
        telefono: { type: 'string', description: 'Celular, ej. 0981123456' },
        ciudad: { type: 'string', description: 'Ciudad exacta de ciudades_delivery' },
        departamento: { type: 'string' },
        direccion: { type: 'string', description: 'Calle y número o esquina' },
        referencia: { type: 'string', description: 'Barrio / referencia (opcional)' },
        observacion: { type: 'string', description: 'Observación (opcional). Puede incluir link de Google Maps.' },
        email: { type: 'string' },
        productos: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              sku: { type: 'string' },
              cantidad: { type: 'number' },
              precio_total_gs: { type: 'number', description: 'Precio total de la línea en Gs' },
            },
            required: ['sku', 'cantidad', 'precio_total_gs'],
          },
        },
      },
      required: ['cliente', 'telefono', 'ciudad', 'direccion', 'productos'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'listar_landings',
    description: 'Lista las páginas (landings) de Mi Tienda del usuario con su link y cuántos pedidos recibieron.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'crear_landing',
    description:
      'Crea una landing de Mi Tienda para un producto (diseño por defecto del editor; se puede retocar después en la app). Por defecto queda como BORRADOR; con publicar=true queda publicada en mitienda.el-ecommercedcanpgroup.com.',
    inputSchema: {
      type: 'object',
      properties: {
        sku: { type: 'string', description: 'SKU del producto' },
        nombre: { type: 'string', description: 'Nombre interno de la página' },
        slug: { type: 'string', description: 'Parte final del link (por defecto, el nombre del producto)' },
        titulo: { type: 'string', description: 'Título grande (headline)' },
        descripcion: { type: 'string', description: 'Texto de venta debajo del título' },
        beneficios: { type: 'array', items: { type: 'string' }, description: 'Hasta 6 beneficios cortos' },
        precio_gs: { type: 'number', description: 'Precio de venta (por defecto el sugerido)' },
        precio_tachado_gs: { type: 'number', description: 'Precio "antes" tachado (opcional)' },
        whatsapp: { type: 'string', description: 'Número para botón de WhatsApp (opcional)' },
        publicar: { type: 'boolean', description: 'true = publicar ya; false = borrador (por defecto)' },
      },
      required: ['sku'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
];

// Momento real de entrega: último ENTREGADO del historial (si no hay, delivered_at / updated_at).
const deliveredAt = (tx: Tx) => tx`
  select coalesce(
    (select max(h.created_at) from public.order_status_history h
      where h.order_id = o.id and upper(h.new_status) = any(${DELIVERED})),
    o.delivered_at, o.updated_at) as ts`;

const statusSql = (tx: Tx) => tx`coalesce(o.status4, upper(coalesce(o.status, 'PENDIENTE')))`;

async function resumenVentas(tx: Tx, a: Record<string, unknown>) {
  const { desde, hasta } = await range(tx, a);
  const [t] = await tx`
    select count(*)::int as ventas,
      count(*) filter (where not (upper(coalesce(o.status,'')) = any(${CANCELLED})))::int as validas,
      coalesce(sum(o.total_gs) filter (where not (upper(coalesce(o.status,'')) = any(${CANCELLED}))), 0)::bigint as facturacion,
      coalesce(sum(o.total_gs), 0)::bigint as bruto
    from public.orders o
    where (o.created_at at time zone 'America/Asuncion')::date between ${desde}::date and ${hasta}::date`;
  const porEstado = await tx`
    select ${statusSql(tx)} as estado, count(*)::int as pedidos, coalesce(sum(o.total_gs),0)::bigint as monto
    from public.orders o
    where (o.created_at at time zone 'America/Asuncion')::date between ${desde}::date and ${hasta}::date
    group by 1 order by 2 desc`;
  const [e] = await tx`
    select count(*)::int as entregados, coalesce(sum(o.total_gs),0)::bigint as monto,
      count(*) filter (where coalesce(o.delivery_settled,false))::int as rendidos,
      coalesce(sum(o.total_gs) filter (where coalesce(o.delivery_settled,false)),0)::bigint as monto_rendido
    from public.orders o
    cross join lateral (${deliveredAt(tx)}) d
    where upper(coalesce(o.status,'')) = any(${DELIVERED}) and o.status4 is null
      and o.updated_at >= ${desde}::date - 2
      and (d.ts at time zone 'America/Asuncion')::date between ${desde}::date and ${hasta}::date`;
  const [p] = await tx`
    select count(*)::int as abiertos, coalesce(sum(o.total_gs),0)::bigint as monto
    from public.orders o
    where upper(coalesce(o.status,'PENDIENTE')) = any(${OPEN}) and o.status4 is null
      and (o.created_at at time zone 'America/Asuncion')::date between ${desde}::date and ${hasta}::date`;
  return {
    periodo: desde === hasta ? desde : `${desde} al ${hasta}`,
    ventas: t.ventas,
    ventas_sin_cancelados: t.validas,
    facturacion_gs: num(t.facturacion),
    facturacion_bruta_gs: num(t.bruto),
    entregados_en_el_periodo: { pedidos: e.entregados, monto_gs: num(e.monto), rendidos: e.rendidos, monto_rendido_gs: num(e.monto_rendido) },
    abiertos_de_estas_ventas: { pedidos: p.abiertos, monto_gs: num(p.monto) },
    por_estado: porEstado.map((r) => ({ estado: r.estado, pedidos: r.pedidos, monto_gs: num(r.monto) })),
    texto: `Ventas ${desde === hasta ? 'del ' + desde : desde + ' al ' + hasta}: ${t.ventas} pedidos · facturación Gs ${nf(num(t.facturacion))} · entregados ${e.entregados} (Gs ${nf(num(e.monto))})`,
  };
}

async function entregasPorDelivery(tx: Tx, a: Record<string, unknown>) {
  const { desde, hasta } = await range(tx, a);
  const [{ today }] = await tx`select (now() at time zone 'America/Asuncion')::date::text as today`;
  const incluyeHoy = hasta >= String(today);
  // Entregados por fecha real de entrega, cancelados/devueltos por fecha del cambio y
  // pendientes = lo que el delivery tiene abierto ahora (sólo si el rango incluye hoy).
  const rows = await tx`
    with base as (
      select lower(o.assigned_delivery) as delivery, o.total_gs,
        case
          when o.status4 is not null then 'X'
          when upper(coalesce(o.status,'')) = any(${DELIVERED}) then 'E'
          when upper(coalesce(o.status,'')) = any(${CANCELLED}) then 'X'
          when upper(coalesce(o.status,'PENDIENTE')) = any(${OPEN}) then 'P'
          else 'O' end as k,
        case
          when o.status4 is not null then coalesce(o.status4_at, o.updated_at)
          when upper(coalesce(o.status,'')) = any(${DELIVERED}) then (${deliveredAt(tx)})
          else o.updated_at end as ts
      from public.orders o
      where o.assigned_delivery is not null
        and (o.updated_at >= ${desde}::date - 2 or upper(coalesce(o.status,'PENDIENTE')) = any(${OPEN}))
    ), f as (
      select * from base
      where (k = 'P' and ${incluyeHoy})
         or (k <> 'P' and (ts at time zone 'America/Asuncion')::date between ${desde}::date and ${hasta}::date)
    )
    select f.delivery, max(coalesce(nullif(trim(p.name), ''), f.delivery)) as nombre,
      count(*) filter (where k = 'E')::int as entregados,
      count(*) filter (where k = 'X')::int as cancelados_o_devueltos,
      count(*) filter (where k = 'P')::int as pendientes,
      coalesce(sum(total_gs) filter (where k = 'E'),0)::bigint as monto_entregado
    from f left join public.profiles p on lower(p.email) = f.delivery
    group by 1 order by 3 desc, 5 desc`;
  return {
    periodo: desde === hasta ? desde : `${desde} al ${hasta}`,
    nota: 'Efectividad = entregados / (entregados + cancelados o devueltos) del período.',
    deliverys: rows.map((r) => {
      const cerrados = r.entregados + r.cancelados_o_devueltos;
      return {
        delivery: r.nombre,
        email: r.delivery,
        entregados: r.entregados,
        cancelados_o_devueltos: r.cancelados_o_devueltos,
        pendientes_ahora: incluyeHoy ? r.pendientes : null,
        monto_entregado_gs: num(r.monto_entregado),
        efectividad: cerrados ? `${Math.round((r.entregados / cerrados) * 100)}%` : '—',
      };
    }),
  };
}

async function listarPedidos(tx: Tx, a: Record<string, unknown>) {
  const hasDates = isDate(a.desde) || isDate(a.hasta) || !a.buscar;
  const { desde, hasta } = await range(tx, a);
  const limit = Math.min(100, Math.max(1, Math.round(num(a.limite) || 20)));
  const estado = String(a.estado || '').trim().toUpperCase();
  const q = String(a.buscar || '').trim();
  const like = `%${q}%`;
  const rows = await tx`
    select o.order_number, o.customer_name, o.phone, o.city, o.total_gs, o.status, o.status2, o.status4, o.status5,
      o.assigned_delivery, o.created_by, o.created_at, o.delivered_at, o.delivery_settled
    from public.orders o
    where (${!hasDates} or (o.created_at at time zone 'America/Asuncion')::date between ${desde}::date and ${hasta}::date)
      and (${estado === ''} or upper(coalesce(o.status,'PENDIENTE')) = ${estado} or upper(coalesce(o.status4,'')) = ${estado})
      and (${q === ''} or o.order_number ilike ${like} or o.customer_name ilike ${like} or o.phone ilike ${like} or o.city ilike ${like})
    order by o.created_at desc
    limit ${limit}`;
  return {
    filtros: { desde: hasDates ? desde : null, hasta: hasDates ? hasta : null, estado: estado || null, buscar: q || null },
    cantidad: rows.length,
    pedidos: rows.map((r) => ({
      numero: r.order_number,
      cliente: r.customer_name,
      telefono: r.phone,
      ciudad: r.city,
      total_gs: num(r.total_gs),
      estado: r.status4 || r.status || 'PENDIENTE',
      estado_delivery: r.status,
      estado2: r.status2,
      cerrado_con_proveedor: Boolean(r.status5),
      rendido: Boolean(r.delivery_settled),
      delivery: r.assigned_delivery,
      vendedor: r.created_by,
      creado: r.created_at,
      entregado: r.delivered_at,
    })),
  };
}

async function verPedido(tx: Tx, a: Record<string, unknown>) {
  const n = String(a.numero || '').trim();
  if (!n) throw new UserError('Falta el número de pedido.');
  const isUuid = /^[0-9a-f-]{36}$/i.test(n);
  const [o] = isUuid
    ? await tx`select * from public.orders where id = ${n}::uuid`
    : await tx`select * from public.orders where order_number = ${n} or upper(order_number) = ${n.toUpperCase()} order by created_at desc limit 1`;
  if (!o) throw new UserError(`No encontré el pedido ${n} (o no tenés acceso).`);
  let items: unknown = o.items_json;
  try {
    if (typeof items === 'string') items = JSON.parse(items);
  } catch {
    items = [];
  }
  const hist = await tx
    .savepoint((sp) => sp`
      select created_at, new_status, changed_by_email, message from public.order_status_history
      where order_id = ${o.id} order by created_at desc limit 10`)
    .catch(() => []);
  return {
    numero: o.order_number,
    cliente: o.customer_name,
    telefono: o.phone,
    departamento: o.departamento,
    ciudad: o.city,
    direccion: o.street,
    referencia: o.district,
    observacion: o.obs,
    productos: (Array.isArray(items) ? items : []).map((it: any) => ({ sku: it.sku, producto: it.title || it.name, cantidad: it.qty ?? it.quantity, precio_total_gs: it.sale_gs })),
    total_gs: num(o.total_gs),
    delivery_gs: num(o.delivery_gs),
    comision_gs: num(o.commission_gs),
    estado: o.status,
    estado2: o.status2,
    estado4: o.status4,
    estado5: o.status5,
    reagendado_para: o.rescheduled_for,
    tipo_envio: o.shipping_type,
    delivery: o.assigned_delivery,
    asignado: o.assigned_at,
    entregado: o.delivered_at,
    rendido: Boolean(o.delivery_settled),
    vendedor: o.created_by,
    proveedor: o.provider_emails_list || o.provider_email,
    creado: o.created_at,
    reporte_rapido: `${APP}/#/r/${encodeURIComponent(o.order_number || o.id)}`,
    historial: (hist as any[]).map((h) => ({ fecha: h.created_at, estado: h.new_status, por: h.changed_by_email, mensaje: h.message })),
  };
}

// Mismas reglas que el formulario «Cargar pedido» de la app.
function canAccess(p: any, u: User) {
  if (p.is_hidden) return false;
  if (u.role === 'ADMIN') return true;
  if (u.role === 'PROVEEDOR') return lc(p.provider_email) === u.email;
  const priv = Boolean(p.is_private_stock ?? p.is_private);
  if (!priv) return true;
  return String(p.private_to_emails || '').toLowerCase().split(/[,;\s]+/).filter(Boolean).includes(u.email);
}

async function sellerPrices(tx: Tx, u: User) {
  const rows = await tx
    .savepoint((sp) => sp`select product_id::text as id, price_gs from public.product_seller_prices where lower(seller_email) = ${u.email}`)
    .catch(() => []);
  return new Map((rows as any[]).map((r) => [r.id, num(r.price_gs)]));
}

async function listarProductos(tx: Tx, u: User, a: Record<string, unknown>) {
  const q = String(a.buscar || '').trim();
  const like = `%${q}%`;
  const limit = Math.min(100, Math.max(1, Math.round(num(a.limite) || 30)));
  const rows = await tx`
    select id::text, sku, title, suggested_price_gs, provider_price_gs, stock, provider_email, is_private, is_private_stock, private_to_emails, is_hidden
    from public.products
    where (${q === ''} or title ilike ${like} or sku ilike ${like})
    order by title limit 400`;
  const special = await sellerPrices(tx, u);
  const list = (rows as any[]).filter((p) => canAccess(p, u)).slice(0, limit);
  return {
    cantidad: list.length,
    productos: list.map((p) => ({
      sku: p.sku,
      producto: p.title,
      precio_sugerido_gs: num(p.suggested_price_gs),
      tu_costo_gs: special.get(p.id) ?? num(p.provider_price_gs),
      precio_especial: special.has(p.id),
      stock: num(p.stock),
      privado: Boolean(p.is_private_stock ?? p.is_private),
    })),
  };
}

async function ciudades(tx: Tx, a: Record<string, unknown>) {
  const q = fold(a.buscar);
  const rows = await tx`select city, departamento, price_gs from public.client_prices where coalesce(active, true) order by departamento nulls last, city`;
  const list = (rows as any[]).filter((r) => !q || fold(r.city).includes(q) || fold(r.departamento).includes(q));
  return { cantidad: list.length, ciudades: list.slice(0, 300).map((r) => ({ ciudad: r.city, departamento: r.departamento, costo_delivery_gs: num(r.price_gs) })) };
}

async function cargarPedido(tx: Tx, u: User, a: Record<string, unknown>) {
  if (!['ADMIN', 'VENDEDOR', 'PROVEEDOR'].includes(u.role)) throw new UserError('Tu rol no puede cargar pedidos.');
  const cliente = String(a.cliente || '').trim();
  const telefono = String(a.telefono || '').trim();
  const direccion = String(a.direccion || '').trim();
  if (!cliente || !telefono || !direccion) throw new UserError('Faltan datos: cliente, teléfono y dirección son obligatorios.');
  if (String(telefono).replace(/\D/g, '').length < 9) throw new UserError('El teléfono parece incompleto.');
  const lines = Array.isArray(a.productos) ? (a.productos as any[]) : [];
  if (!lines.length) throw new UserError('Agregá al menos un producto.');

  // Ciudad con cobertura (nombre exacto de la lista de precios).
  const cities = await tx`select city, departamento, price_gs from public.client_prices where coalesce(active, true)`;
  const city = (cities as any[]).find((c) => fold(c.city) === fold(a.ciudad));
  if (!city) {
    const sug = (cities as any[]).filter((c) => fold(c.city).includes(fold(a.ciudad).slice(0, 4))).slice(0, 8).map((c) => c.city);
    throw new UserError(`La ciudad «${a.ciudad}» no está habilitada.${sug.length ? ' ¿Quisiste decir: ' + sug.join(', ') + '?' : ' Usá ciudades_delivery para ver las disponibles.'}`);
  }
  if (/pago\s*anticipado/i.test(city.city)) throw new UserError('Esa ciudad es por encomienda con pago anticipado: cargá el pedido desde la app (pide el comprobante).');

  const skus = [...new Set(lines.map((l) => String(l.sku || '').trim()).filter(Boolean))];
  const prods = await tx`
    select id::text, sku, title, provider_price_gs, stock, provider_email, is_private, is_private_stock, private_to_emails, is_hidden
    from public.products where sku = any(${skus})`;
  const bySku = new Map((prods as any[]).map((p) => [p.sku, p]));
  const special = await sellerPrices(tx, u);
  const need = new Map<string, number>();
  const items = lines.map((l) => {
    const sku = String(l.sku || '').trim();
    const p = bySku.get(sku);
    if (!p || !canAccess(p, u)) throw new UserError(`El producto ${sku} no existe o no lo podés vender.`);
    const qty = Math.round(num(l.cantidad));
    const sale = Math.round(num(l.precio_total_gs));
    if (qty < 1) throw new UserError(`Cantidad inválida para ${sku}.`);
    if (sale < 1) throw new UserError(`Falta el precio total de ${sku}.`);
    need.set(sku, (need.get(sku) || 0) + qty);
    const cost = special.get(p.id) ?? num(p.provider_price_gs);
    return { sku, title: p.title || sku, sale_gs: sale, qty, provider_price_gs: cost, provider_email: p.provider_email || '' };
  });
  for (const [sku, q] of need) {
    const p = bySku.get(sku);
    if (num(p.stock) < q) throw new UserError(`Sin stock: ${p.title} (stock ${num(p.stock)}, pedido ${q}).`);
  }

  const total = items.reduce((s, i) => s + i.sale_gs, 0);
  const prov = items.reduce((s, i) => s + i.provider_price_gs * i.qty, 0);
  const delivery = num(city.price_gs);
  const providers = [...new Set(items.map((i) => i.provider_email).filter(Boolean))];
  const number = `A${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const [row] = await tx`
    insert into public.orders ${tx({
      order_number: number,
      created_by: u.email,
      customer_name: cliente,
      phone: telefono,
      city: city.city,
      departamento: String(a.departamento || city.departamento || ''),
      street: direccion,
      district: String(a.referencia || ''),
      email: String(a.email || ''),
      obs: String(a.observacion || ''),
      items_json: tx.json(items as any) as any,
      total_gs: total,
      delivery_gs: delivery,
      commission_gs: total - (prov + delivery),
      provider_emails_list: providers.join(','),
      shipping_type: 'DELIVERY',
    })}
    returning id::text, order_number, commission_gs`;
  await tx
    .savepoint((sp) => sp`
      insert into public.news (order_id, actor_email, role_scope, message)
      values (${row.order_number}, ${u.email}, ${u.role}, ${`Nuevo pedido ${row.order_number} - ${cliente} - ${city.departamento || city.city} - Gs ${nf(total)} (MCP)`})`)
    .catch(() => undefined);
  return {
    ok: true,
    numero: row.order_number,
    cliente,
    ciudad: city.city,
    total_gs: total,
    costo_delivery_gs: delivery,
    tu_comision_gs: num(row.commission_gs),
    productos: items.map((i) => `${i.title} x${i.qty} (Gs ${nf(i.sale_gs)})`),
    texto: `✅ Pedido ${row.order_number} cargado: ${cliente}, ${city.city}, Gs ${nf(total)}.`,
  };
}

async function listarLandings(tx: Tx, u: User) {
  const rows = await tx`
    select lp.id::text, lp.name, lp.slug, lp.status, lp.created_at,
      (select count(*)::int from public.landing_page_orders x where x.landing_page_id = lp.id) as pedidos
    from public.landing_pages lp
    where lower(lp.owner_email) = ${u.email}
    order by lp.created_at desc limit 100`;
  return {
    cantidad: rows.length,
    landings: (rows as any[]).map((r) => ({
      nombre: r.name,
      estado: r.status === 'published' ? 'publicada' : 'borrador',
      link: r.status === 'published' ? `${STORE}/${encodeURIComponent(r.slug)}` : `${APP}/#/preview/${r.id}`,
      pedidos_recibidos: r.pedidos,
      creada: r.created_at,
    })),
  };
}

function defaultConfig() {
  return {
    version: 2,
    selectedProductIds: [] as string[],
    productSnapshots: [] as unknown[],
    imageFit: 'contain',
    announcement: '🛍 ENVIOS GRATIS Y PAGAS AL RECIBIR',
    primaryColor: '#743c98',
    accentColor: '#111111',
    buttonColor: '#ff1717',
    buttonText: '👉 CLICK AQUI Y PAGA EN CASA 👈',
    buttonSubtext: 'PAGAS EN TU CASA AL RECIBIR !!!',
    buyButtonEnabled: true,
    whatsappEnabled: false,
    whatsappNumber: '',
    whatsappCaption: '',
    whatsappButtonText: 'PEDIR POR WHATSAPP',
    mainButtonTextColor: '#ffffff',
    mainButtonBorderColor: '#000000',
    mainButtonBorderWidth: 5,
    mainButtonBorderRadius: 40,
    mainButtonFontSize: 14,
    mainButtonPaddingY: 10,
    mainButtonEffect: 'shake',
    mainButtonEffectEverySeconds: 5,
    quantityOffers: [],
    checkoutSections: [],
    coverageMode: 'all',
    autoImportOrders: false,
    hiddenDepartments: [],
    hiddenCities: [],
    reviewsText: '(xxxx Reviews)',
    rating: 4.8,
    heroHeadline: '⚡ Una sola herramienta para hacer tu día más fácil.',
    heroDescription: 'Una solución práctica, rápida y pensada para quienes buscan resultados sin complicaciones.',
    checkoutTitle: 'PAGAS EN TU CASA AL RECIBIR ✅',
    shippingText: 'Envío gratis · Periodo de entrega de 2 a 4 días 🚚',
    expressText: 'Entrega express 24 horas ⚡ válido según cobertura',
    deliveryOptions: [],
    sections: { timeline: true, description: true, benefits: true, gallery: true, warranty: true, relatedProducts: true, faq: true },
    benefits: ['Fácil de usar', 'Entrega a todo Paraguay', 'Pagás al recibir', 'Compra rápida y segura'],
    faq: [
      { question: '¿Cómo realizo mi pedido?', answer: 'Presioná el botón de comprar, completá tus datos y confirmá el pedido.' },
      { question: '¿Cómo se realiza el pago?', answer: 'En zonas habilitadas podés pagar al recibir. La modalidad final se informa al confirmar el pedido.' },
    ],
    contentBlocks: [],
    linkDomainVersion: 'store-v1',
  };
}

async function crearLanding(tx: Tx, u: User, a: Record<string, unknown>) {
  if (!['ADMIN', 'VENDEDOR', 'PROVEEDOR'].includes(u.role)) throw new UserError('Tu rol no puede crear landings.');
  const sku = String(a.sku || '').trim();
  const [p] = await tx`
    select id::text, sku, title, suggested_price_gs, provider_price_gs, image_url, image_url_2, image_url_3, description, warranty_info,
      warehouse_city, provider_email, is_private, is_private_stock, private_to_emails, is_hidden
    from public.products where sku = ${sku} limit 1`;
  if (!p || !canAccess(p, u)) throw new UserError(`El producto ${sku} no existe o no lo podés vender.`);
  const price = Math.round(num(a.precio_gs) || num(p.suggested_price_gs) || num(p.provider_price_gs));
  const images = [p.image_url, p.image_url_2, p.image_url_3].filter(Boolean).map(String);
  const config = defaultConfig();
  config.selectedProductIds = [p.id];
  config.productSnapshots = [
    {
      id: p.id,
      title: p.title,
      sku: p.sku || '',
      price,
      compareAtPrice: Math.round(num(a.precio_tachado_gs)) || (price > 0 ? Math.round(price * 1.8) : 0),
      images,
      media: images.map((url, i) => ({ id: `m${Date.now()}${i}`, type: 'image', url, alt: p.title })),
      description: p.description || '',
      warranty: p.warranty_info || '',
      warehouseCity: p.warehouse_city || '',
    },
  ];
  if (a.titulo) config.heroHeadline = String(a.titulo).slice(0, 160);
  if (a.descripcion) config.heroDescription = String(a.descripcion).slice(0, 600);
  if (Array.isArray(a.beneficios) && a.beneficios.length) config.benefits = (a.beneficios as unknown[]).map(String).filter(Boolean).slice(0, 6);
  const wa = String(a.whatsapp || '').replace(/[^\d+]/g, '');
  if (wa) Object.assign(config, { whatsappEnabled: true, whatsappNumber: wa.slice(0, 25) });

  const name = String(a.nombre || p.title).trim().slice(0, 120);
  const base = slugify(String(a.slug || p.title)) || `producto-${Date.now()}`;
  const publish = a.publicar === true;
  let slug = base;
  for (let i = 2; i < 30; i++) {
    const [taken] = await tx`select 1 from public.landing_pages where slug = ${slug} limit 1`;
    if (!taken) break;
    slug = `${base}-${i}`;
  }
  const [row] = await tx`
    insert into public.landing_pages ${tx({
      owner_email: u.email,
      name,
      slug,
      status: publish ? 'published' : 'draft',
      config: tx.json(config as any) as any,
      published_at: publish ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    })}
    returning id::text, slug, status`;
  const link = row.status === 'published' ? `${STORE}/${encodeURIComponent(row.slug)}` : `${APP}/#/preview/${row.id}`;
  return {
    ok: true,
    nombre: name,
    estado: row.status === 'published' ? 'publicada' : 'borrador',
    link,
    producto: p.title,
    precio_gs: price,
    texto: `✅ Landing «${name}» ${row.status === 'published' ? 'publicada' : 'creada como borrador'}: ${link}. Se puede editar en la app › Mi Tienda.`,
  };
}

async function runTool(tx: Tx, u: User, name: string, a: Record<string, unknown>) {
  switch (name) {
    case 'mi_cuenta':
      return { usuario: u.name || u.email, email: u.email, rol: u.role, alcance: u.role === 'ADMIN' ? 'Todo el sistema' : u.role === 'PROVEEDOR' ? 'Pedidos de tus productos' : 'Tus pedidos' };
    case 'resumen_ventas':
      return resumenVentas(tx, a);
    case 'entregas_por_delivery':
      return entregasPorDelivery(tx, a);
    case 'listar_pedidos':
      return listarPedidos(tx, a);
    case 'ver_pedido':
      return verPedido(tx, a);
    case 'listar_productos':
      return listarProductos(tx, u, a);
    case 'ciudades_delivery':
      return ciudades(tx, a);
    case 'cargar_pedido':
      return cargarPedido(tx, u, a);
    case 'listar_landings':
      return listarLandings(tx, u);
    case 'crear_landing':
      return crearLanding(tx, u, a);
    default:
      throw new UserError(`Herramienta desconocida: ${name}`);
  }
}

// ───────────────────────────── Servidor ─────────────────────────────

const DB_URL = Deno.env.get('SUPABASE_DB_URL') || '';

async function authenticate(sql: postgres.Sql, key: string): Promise<User | null> {
  if (!/^dcanp_[0-9a-f]{48}$/.test(key)) return null;
  const rows = await sql`
    update public.mcp_api_keys k set last_used_at = now()
    where k.key_hash = encode(extensions.digest(${key}, 'sha256'), 'hex') and k.revoked_at is null
    returning k.user_id::text as id`;
  if (!rows.length) return null;
  const [u] = await sql`
    select p.user_id::text as id, lower(p.email) as email, coalesce(p.name, '') as name, upper(ur.role::text) as role
    from public.profiles p join public.user_roles ur on ur.user_id = p.user_id and coalesce(ur.approved, false)
    where p.user_id = ${rows[0].id}::uuid
    order by case upper(ur.role::text) when 'ADMIN' then 1 when 'PROVEEDOR' then 2 when 'VENDEDOR' then 3 else 4 end
    limit 1`;
  return u ? (u as unknown as User) : null;
}

async function handleRpc(msg: any, user: User, sql: postgres.Sql) {
  const id = msg?.id;
  const method = String(msg?.method || '');
  if (id === undefined || id === null) return null; // notificación: no lleva respuesta
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });

  if (method === 'initialize') {
    const asked = String(msg?.params?.protocolVersion || '');
    return ok({
      protocolVersion: SUPPORTED.includes(asked) ? asked : PROTOCOL,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'dcanp-group', title: 'DCANP Group', version: '1.0.0' },
      instructions:
        `Conectado como ${user.name || user.email} (${user.role}). Sistema de pedidos contra entrega de DCANP Group (Paraguay, montos en guaraníes, fechas en hora de Paraguay). ` +
        'Antes de cargar un pedido o crear/publicar una landing, mostrá los datos al usuario y pedí confirmación. Para cargar pedidos usá listar_productos (SKU) y ciudades_delivery (ciudad exacta).',
    });
  }
  if (method === 'ping') return ok({});
  if (method === 'tools/list') return ok({ tools: TOOLS });
  if (method === 'resources/list') return ok({ resources: [] });
  if (method === 'prompts/list') return ok({ prompts: [] });
  if (method === 'tools/call') {
    const name = String(msg?.params?.name || '');
    const args = (msg?.params?.arguments || {}) as Record<string, unknown>;
    try {
      const result = await sql.begin(async (tx) => {
        const claims = JSON.stringify({ sub: user.id, role: 'authenticated', email: user.email });
        await tx`select set_config('request.jwt.claims', ${claims}, true), set_config('request.jwt.claim.sub', ${user.id}, true)`;
        await tx.unsafe('set local role authenticated');
        await tx.unsafe("set local statement_timeout = '25s'");
        return runTool(tx, user, name, args);
      });
      const text = typeof (result as any)?.texto === 'string' ? `${(result as any).texto}\n\n${JSON.stringify(result, null, 2)}` : JSON.stringify(result, null, 2);
      return ok({ content: [{ type: 'text', text }], structuredContent: result, isError: false });
    } catch (e) {
      const message = e instanceof UserError ? e.message : `No se pudo completar: ${(e as Error)?.message || e}`;
      if (!(e instanceof UserError)) console.error('tool error', name, e);
      return ok({ content: [{ type: 'text', text: `⚠️ ${message}` }], isError: true });
    }
  }
  return fail(-32601, `Método no soportado: ${method}`);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method === 'GET') return new Response('DCANP MCP: usá POST (Streamable HTTP).', { status: 405, headers: { ...cors, Allow: 'POST' } });
  if (req.method === 'DELETE') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: cors });

  const url = new URL(req.url);
  const auth = req.headers.get('authorization') || '';
  const key = (url.searchParams.get('key') || (auth.match(/^Bearer\s+(dcanp_\S+)$/i)?.[1] ?? '')).trim();

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON inválido' } }, 400);
  }

  const sql = postgres(DB_URL, { prepare: false, max: 1, idle_timeout: 5, connect_timeout: 10 });
  try {
    const user = await authenticate(sql, key);
    if (!user) {
      const ids = (Array.isArray(body) ? body : [body]).map((m) => m?.id).filter((x) => x !== undefined && x !== null);
      return json(
        ids.length <= 1
          ? { jsonrpc: '2.0', id: ids[0] ?? null, error: { code: -32001, message: 'Clave inválida o revocada. Creá una nueva en la app › Perfil › Conectar con Claude.' } }
          : ids.map((id) => ({ jsonrpc: '2.0', id, error: { code: -32001, message: 'Clave inválida o revocada.' } })),
        401,
      );
    }
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((m) => handleRpc(m, user, sql)))).filter(Boolean);
      return out.length ? json(out) : new Response(null, { status: 202, headers: cors });
    }
    const out = await handleRpc(body, user, sql);
    return out ? json(out) : new Response(null, { status: 202, headers: cors });
  } catch (e) {
    console.error('mcp error', e);
    return json({ jsonrpc: '2.0', id: body?.id ?? null, error: { code: -32603, message: 'Error interno del servidor' } }, 500);
  } finally {
    await sql.end({ timeout: 2 }).catch(() => undefined);
  }
});
