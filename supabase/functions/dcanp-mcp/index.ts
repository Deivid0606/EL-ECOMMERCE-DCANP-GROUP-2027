// 🤖 MCP de DCANP: conecta Claude, ChatGPT (u otra IA compatible con MCP) a la cuenta de un usuario.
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
  'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
};
const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json', ...extra } });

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
    name: 'search',
    description: 'Busca pedidos (por número, cliente, teléfono o ciudad) y productos (por nombre o SKU). Devuelve ids para usar con fetch.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Texto a buscar' } }, required: ['query'] },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'fetch',
    description: 'Trae el detalle completo de un resultado de search (id tipo pedido:VENTA123 o producto:SKU).',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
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
    name: 'preparar_landing',
    description:
      'PASO 1 para crear una landing: devuelve los datos reales del producto (título, precio, descripción, garantía, URLs de fotos) y las instrucciones de diseño y copywriting. Con eso VOS (la IA) escribís todos los textos y diseñás los banners, y después llamás crear_landing con todo. No necesita ninguna clave.',
    inputSchema: { type: 'object', properties: { sku: { type: 'string', description: 'SKU del producto (de listar_productos)' } }, required: ['sku'] },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'crear_landing',
    description:
      'PASO 2: crea y PUBLICA al instante la landing de Mi Tienda con el contenido que escribiste siguiendo preparar_landing (textos, preguntas, secciones y banners HTML). Por defecto queda publicada en mitienda.el-ecommercedcanpgroup.com; con publicar=false queda como borrador. Devuelve el link listo para compartir.',
    inputSchema: {
      type: 'object',
      properties: {
        sku: { type: 'string', description: 'SKU del producto' },
        nombre: { type: 'string', description: 'Nombre corto de la página (2 a 5 palabras)' },
        slug: { type: 'string', description: 'Parte final del link (opcional)' },
        anuncio: { type: 'string', description: 'Barra superior, corta, con 1 emoji' },
        titulo: { type: 'string', description: 'Título principal con gancho, 1 emoji al inicio' },
        descripcion: { type: 'string', description: '1 o 2 oraciones debajo del título' },
        descripcion_producto: { type: 'string', description: 'Descripción vendedora del producto (3 a 5 oraciones)' },
        beneficios: { type: 'array', items: { type: 'string' }, description: '4 a 6 beneficios cortos' },
        preguntas: {
          type: 'array',
          description: '3 preguntas frecuentes que respondan objeciones',
          items: { type: 'object', properties: { pregunta: { type: 'string' }, respuesta: { type: 'string' } }, required: ['pregunta', 'respuesta'] },
        },
        boton: { type: 'string', description: 'Texto del botón de compra en MAYÚSCULAS con 👉 👈' },
        boton_subtexto: { type: 'string', description: 'Línea chica debajo del botón' },
        titulo_formulario: { type: 'string', description: 'Título del formulario de pedido' },
        banners: {
          type: 'array',
          description: '4 banners cuadrados en HTML (ver reglas de preparar_landing), en orden: problema, solución, detalles, deseo/acción',
          items: {
            type: 'object',
            properties: {
              html: { type: 'string', description: 'Un <div> raíz con estilos inline; sólo <img> con URLs de fotos del producto o fotos_extra' },
              texto: { type: 'string', description: 'Texto opcional debajo del banner' },
            },
            required: ['html'],
          },
        },
        secciones: {
          type: 'array',
          description: '0 a 4 secciones de texto (problema, solución, cómo se usa, por qué elegirlo)',
          items: { type: 'object', properties: { emoji: { type: 'string' }, titulo: { type: 'string' }, texto: { type: 'string' } }, required: ['titulo', 'texto'] },
        },
        html_pagina: {
          type: 'string',
          description:
            'MODO PÁGINA COMPLETA (recomendado): un documento HTML completo con <style> en el <head>, siguiendo instrucciones_pagina_html de preparar_landing. Imágenes como foto1.png, foto2.png… (se reemplazan por fotos_extra y luego las fotos del producto, en ese orden). Botones <a class="btn" href="#pedido">. Formulario con name nombre/telefono/ciudad/cantidad/direccion/casa/observaciones. Sin <script>.',
        },
        fotos_extra: { type: 'array', items: { type: 'string' }, description: 'URLs https de imágenes adicionales (opcional). En modo html_pagina van primero: foto1.png = fotos_extra[0], etc.' },
        precio_gs: { type: 'number', description: 'Precio de venta (por defecto el sugerido)' },
        precio_tachado_gs: { type: 'number', description: 'Precio "antes" tachado (opcional)' },
        whatsapp: { type: 'string', description: 'Número para botón de WhatsApp (opcional)' },
        color: { type: 'string', description: 'Color principal #RRGGBB (opcional)' },
        publicar: { type: 'boolean', description: 'true (por defecto) = publicada al instante; false = borrador' },
      },
      required: ['sku'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'ventas_por_producto',
    description: 'Unidades y monto vendidos por producto en un rango de fechas (sin cancelados). Para proveedores sólo cuenta sus productos. Sin fechas = hoy.',
    inputSchema: { type: 'object', properties: { desde: { type: 'string', description: 'AAAA-MM-DD' }, hasta: { type: 'string', description: 'AAAA-MM-DD' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'mi_dia',
    description: 'Resumen del día del delivery: pedidos abiertos en su ruta, entregados y cancelados hoy, y plata por rendir.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'mis_pedidos',
    description: 'Pedidos asignados al delivery (por defecto los abiertos: PENDIENTE, EN RUTA, NO CONTESTA, REAGENDADO). Filtra por estado o ciudad.',
    inputSchema: {
      type: 'object',
      properties: {
        estado: { type: 'string', description: 'Opcional: PENDIENTE, EN RUTA, NO CONTESTA, REAGENDADO, ENTREGADO…' },
        ciudad: { type: 'string', description: 'Opcional: parte del nombre de la ciudad' },
        limite: { type: 'number', description: '1-100 (por defecto 50)' },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'ciudades_para_retirar',
    description: 'Ciudades con pedidos pendientes de retirar (todavía no escaneados/tomados), con cantidad, monto y números de pedido.',
    inputSchema: { type: 'object', properties: { ciudad: { type: 'string', description: 'Opcional: filtrar por ciudad' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'ver_guia',
    description:
      'Devuelve la guía de envío (cliente, teléfono, dirección, productos, total y link de reporte) buscando por número/ID de pedido o por número de celular del cliente. Si el usuario manda una FOTO de la guía, leé el número de pedido (o el celular) de la imagen y usalo acá.',
    inputSchema: {
      type: 'object',
      properties: {
        numero: { type: 'string', description: 'Número o ID del pedido (ej. VENTA103900)' },
        telefono: { type: 'string', description: 'Celular del cliente (ej. 0981123456)' },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tomar_pedido',
    description:
      'Equivale a escanear el QR de la guía: el delivery toma el pedido y queda asignado a su ruta. Si ya lo tiene otro delivery, con solicitar=true le pide el traspaso. Si el usuario manda una foto de la guía, leé el número de la imagen.',
    inputSchema: {
      type: 'object',
      properties: {
        numero: { type: 'string', description: 'Número o ID del pedido' },
        solicitar: { type: 'boolean', description: 'Si lo tiene otro delivery, solicitarle el traspaso' },
      },
      required: ['numero'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'cambiar_estado',
    description:
      'Cambia el estado de un pedido (ENTREGADO, EN RUTA, REAGENDADO, NO CONTESTA, CANCELADO, CANCELÓ POR WHATSAPP, RECHAZADO, RECHAZADO EN EL LUGAR, ENCOMIENDA ENTREGADA). El pedido se identifica por número/ID o por celular del cliente; si el usuario manda una FOTO de la guía, leé el número de la imagen. REAGENDADO pide fecha. Para NO CONTESTA y cancelados el delivery necesita captura: si no hay link de foto, se devuelve el link de reporte rápido para subirla. Confirmá con el usuario antes de cambiar.',
    inputSchema: {
      type: 'object',
      properties: {
        numero: { type: 'string', description: 'Número o ID del pedido' },
        telefono: { type: 'string', description: 'Celular del cliente (si no hay número de pedido)' },
        estado: { type: 'string', description: 'Nuevo estado' },
        comentario: { type: 'string', description: 'Comentario / motivo' },
        reagendar_para: { type: 'string', description: 'AAAA-MM-DD (sólo para REAGENDADO)' },
        foto_url: { type: 'string', description: 'Link https de la captura (opcional)' },
      },
      required: ['estado'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
];

// Herramientas que ve cada rol (cada usuario tiene su propio MCP según su rol).
const ROLE_TOOLS: Record<string, string[]> = {
  ADMIN: ['mi_cuenta', 'search', 'fetch', 'resumen_ventas', 'ventas_por_producto', 'entregas_por_delivery', 'listar_pedidos', 'ver_pedido', 'ver_guia',
    'cambiar_estado', 'tomar_pedido', 'ciudades_para_retirar', 'listar_productos', 'ciudades_delivery', 'cargar_pedido', 'listar_landings', 'preparar_landing', 'crear_landing'],
  PROVEEDOR: ['mi_cuenta', 'search', 'fetch', 'resumen_ventas', 'ventas_por_producto', 'entregas_por_delivery', 'listar_pedidos', 'ver_pedido', 'ver_guia',
    'cambiar_estado', 'tomar_pedido', 'ciudades_para_retirar', 'listar_productos', 'ciudades_delivery', 'cargar_pedido', 'listar_landings', 'preparar_landing', 'crear_landing'],
  VENDEDOR: ['mi_cuenta', 'search', 'fetch', 'resumen_ventas', 'ventas_por_producto', 'listar_pedidos', 'ver_pedido', 'listar_productos', 'ciudades_delivery',
    'cargar_pedido', 'listar_landings', 'preparar_landing', 'crear_landing'],
  DELIVERY: ['mi_cuenta', 'search', 'fetch', 'mi_dia', 'mis_pedidos', 'ciudades_para_retirar', 'ver_guia', 'tomar_pedido', 'cambiar_estado'],
  DESPACHANTE: ['mi_cuenta', 'search', 'fetch', 'resumen_ventas', 'listar_pedidos', 'ver_pedido', 'ver_guia', 'entregas_por_delivery'],
};
const toolsFor = (role: string) => {
  const allowed = new Set(ROLE_TOOLS[role] || ROLE_TOOLS.VENDEDOR);
  return TOOLS.filter((t) => allowed.has(t.name)).map((t) =>
    role === 'PROVEEDOR' && t.name === 'listar_productos'
      ? { ...t, description: 'Tus productos con SKU, precio sugerido, costo y stock actual.' }
      : t,
  );
};
const ROLE_HINT: Record<string, string> = {
  DELIVERY:
    'Sos el asistente de un DELIVERY. Ayudalo con su ruta: mi_dia, mis_pedidos, ciudades_para_retirar, ver_guia (por número o celular), tomar_pedido y cambiar_estado. Si manda la foto de una guía, leé el número de pedido o el celular de la imagen.',
  PROVEEDOR: 'Sos el asistente de un PROVEEDOR: ventas y stock de sus productos, pedidos, deliverys, guías, cambio de estados, carga de pedidos y landings.',
  VENDEDOR: 'Sos el asistente de un VENDEDOR: sus ventas, pedidos, productos disponibles, carga de pedidos y landings.',
  ADMIN: 'Sos el asistente del ADMIN: acceso a todo el sistema.',
  DESPACHANTE: 'Sos el asistente de un DESPACHANTE: consulta de pedidos, guías y entregas.',
};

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

// Reglas que sigue la IA (Claude / ChatGPT) para escribir la landing (mismo método que el editor).
const LANDING_GUIDE = `Sos experto en marketing digital, copywriting persuasivo y landing pages de alta conversión para e-commerce en Paraguay con pago contra entrega.
1) Primero analizá el producto: qué es, problema que resuelve, dolores, público, objeciones, ángulo de venta y promesa.
2) Escribí siguiendo ATENCIÓN → IDENTIFICACIÓN CON EL PROBLEMA → SOLUCIÓN → BENEFICIOS → CONFIANZA → DESEO → ACCIÓN, en español de Paraguay con voseo ("comprá", "pagás", "recibilo"), textos cortos para celular y emojis con moderación.
Reglas: no inventes características, materiales, funciones, certificaciones, testimonios, garantías, descuentos, envío gratis, tiempos de entrega ni stock limitado que no estén en los datos o en lo que pidió el usuario (pago contra entrega y entrega a domicilio sí). Nada de promesas imposibles. NUNCA pongas precios dentro de los banners.
BANNERS (4, cuadrados, HTML): cada uno es UN <div> raíz con estilos INLINE (style="..."), sin <script>, <style>, eventos, fuentes ni recursos externos, salvo <img> con las URLs EXACTAS de las fotos del producto (o fotos_extra).
- Raíz: width:100%; aspect-ratio:1/1; max-width:100%; overflow:hidden; box-sizing:border-box; position:relative; font-family:system-ui,Arial,sans-serif. Tamaños en % o clamp() (se tiene que ver perfecto en un celular de 360px).
- Banner 1 (problema y dolor): gancho que conecte con la frustración del cliente y el producto como solución.
- Banner 2 (solución y beneficios): producto grande protagonista con halo o rayos (SVG inline) y 3 beneficios con íconos/emojis.
- Banner 3 (funciones y detalles): acercamiento a un detalle (la misma foto con transform:scale(1.6–2.2) y object-position, dentro de un círculo o recuadro) + funciones reales.
- Banner 4 (deseo y acción): beneficio final, "Pagás al recibir" y llamada a la acción corta ("PEDILO AHORA" con flecha). Sin precio.
- Si la foto tiene fondo blanco, poné el producto sobre fondo CLARO con mix-blend-mode:multiply en el <img> y una sombra ovalada con filter:blur debajo.
- Paleta de 2–3 colores que combinen con el producto, alto contraste, títulos en MAYÚSCULAS con font-weight:900, bordes redondeados, sombras y degradés. Podés dibujar SVG inline (formas, ondas, chispas, íconos), sin texto dentro del SVG.
Además: anuncio (1 emoji), titulo (1 emoji al inicio), descripcion (1–2 oraciones), descripcion_producto (3–5 oraciones), 4–6 beneficios, 3 preguntas, boton (MAYÚSCULAS con 👉 👈), boton_subtexto, titulo_formulario y 0–2 secciones.
Mostrale al usuario un resumen corto (título y beneficios) y pedí confirmación antes de llamar crear_landing.`;

// Modo página completa: HTML de una sola pieza que la tienda conecta sola (colores, botones, formulario).
const PAGE_GUIDE = `Escribí UN documento HTML completo (<!DOCTYPE html>…</html>) para vender el producto, como experto en respuesta directa para Paraguay (pago contra entrega). Reglas OBLIGATORIAS para que la tienda lo conecte:
ESTILO: todo el CSS en un único <style> dentro del <head>; sin frameworks, fuentes externas, @import, iframes ni <script>. Elegí 2 colores de marca que combinen con el producto: color principal OSCURO como fondo de <header>, .hero, .dark, .offer, .order y <footer>; color de ACCIÓN (puede ser degradado) SOLO en la clase .btn con texto blanco. La tienda copia estos colores al resto de la página. Mobile first con @media(max-width:700px) pasando todo a una columna; sin anchos fijos ni position:fixed.
IMÁGENES: usá src="foto1.png" (portada publicitaria), "foto2.png" (producto en uso), "foto3.png" (detalle) y "foto4.png" (foto original), cada una UNA sola vez y en ese orden de aparición, con alt descriptivo. La tienda las reemplaza por las fotos reales en orden.
BOTONES: todos son <a class="btn" href="#pedido">TEXTO</a> ("🛒 COMPRAR AHORA", "QUIERO EL MÍO", "PEDIR AHORA"). Sin wa.me ni enlaces externos. Abren el checkout de la tienda.
SECCIONES en orden: 1) <header> con nombre de la tienda + botón "HACER PEDIDO"; 2) .hero en dos columnas: <h1> con gancho y una palabra en <span>, subtítulo, 3 beneficios con emoji, precio grande en .price (y precio anterior tachado si hay), botón y foto1.png; 3) 3 beneficios en tarjetas con emoji; 4) problema → solución en dos columnas con foto2.png, texto persuasivo, lista de 5 puntos y botón; 5) .dark con 3 características en tarjetas; 6) detalle con foto3.png y foto4.png lado a lado; 7) cómo se usa en 3 pasos; 8) .offer con precio y botón "PEDIR AHORA"; 9) confianza: "Pagás al recibir", "Envío a todo el país", "Atención por WhatsApp"; 10) 6 preguntas frecuentes con <details><summary>; 11) <section class="order" id="pedido"> con título, precio y ESTE formulario (podés darle estilo con la clase .form, pero sin cambiar los name):
<form class="form"><div><label>Nombre y apellido *</label><input name="nombre" required placeholder="Tu nombre"></div><div><label>WhatsApp *</label><input name="telefono" required type="tel" placeholder="09XX XXX XXX"></div><div><label>Ciudad *</label><input name="ciudad" required placeholder="Tu ciudad"></div><div><label>Cantidad</label><select name="cantidad"><option value="1">1 unidad</option><option value="2">2 unidades</option><option value="3">3 unidades</option></select></div><div class="full"><label>Dirección *</label><input name="direccion" required placeholder="Barrio, calle y referencias"></div><div><label>Número de casa</label><input name="casa" placeholder="Número de casa"></div><div><label>Observaciones</label><input name="observaciones" placeholder="Referencia adicional"></div><button class="btn" type="submit">CONFIRMAR PEDIDO</button></form>
(La tienda convierte "ciudad" en la lista de ciudades con cobertura y muestra el total a pagar.) 12) <footer> con © del año y el nombre de la tienda.
TEXTOS: español de Paraguay con voseo, cercano y vendedor, frases cortas, emojis con moderación. No inventes datos técnicos, garantías, cifras, testimonios ni envío gratis que no estén en los datos; usá el precio exacto.
Antes de crear, mostrale al usuario un resumen (título, colores y secciones) y pedí confirmación.`;

const IMAGE_GUIDE = `Si podés generar imágenes, creá 3 variaciones cuadradas (1:1) a partir de la foto del producto. El producto debe verse EXACTAMENTE igual (modelo, color, forma, logo y detalles; no lo cambies):
1) PORTADA (foto1): producto grande al centro, fondo llamativo con los colores de marca, 3 íconos con beneficios y sello "¡PEDÍ EL TUYO AHORA!"; textos cortos en español, bien escritos.
2) EN USO (foto2): una persona usando el producto en una situación cotidiana de Paraguay, luz natural, emoción positiva, sin textos.
3) DETALLE (foto3): primer plano del producto mostrando partes y calidad, con 2–3 flechas/etiquetas cortas.
Si tenés URLs https públicas de esas imágenes, pasalas en fotos_extra en ese orden. Si no, decile al usuario que las descargue y las cargue en la app › Mi Tienda › la landing › fotos del producto, en orden (portada, en uso, detalle, original).`;

async function productForLanding(tx: Tx, u: User, sku: string) {
  const [p] = await tx`
    select id::text, sku, title, suggested_price_gs, provider_price_gs, image_url, image_url_2, image_url_3, description, warranty_info,
      warehouse_city, provider_email, is_private, is_private_stock, private_to_emails, is_hidden
    from public.products where sku = ${sku} limit 1`;
  if (!p || !canAccess(p, u)) throw new UserError(`El producto ${sku} no existe o no lo podés vender. Usá listar_productos para ver el SKU exacto.`);
  return p as any;
}

async function prepararLanding(tx: Tx, u: User, a: Record<string, unknown>) {
  if (!['ADMIN', 'VENDEDOR', 'PROVEEDOR'].includes(u.role)) throw new UserError('Tu rol no puede crear landings.');
  const p = await productForLanding(tx, u, String(a.sku || '').trim());
  const price = Math.round(num(p.suggested_price_gs) || num(p.provider_price_gs));
  return {
    producto: {
      sku: p.sku,
      titulo: String(p.title || '').trim(),
      precio_sugerido_gs: price,
      descripcion_del_proveedor: p.description || '',
      garantia: p.warranty_info || '',
      fotos: [p.image_url, p.image_url_2, p.image_url_3].filter(Boolean),
    },
    instrucciones: LANDING_GUIDE,
    instrucciones_pagina_html: PAGE_GUIDE,
    prompts_imagenes: IMAGE_GUIDE,
    siguiente_paso: 'RECOMENDADO (modo página completa): seguí instrucciones_pagina_html, escribí la página HTML y llamá crear_landing con sku, nombre, anuncio, titulo, boton, preguntas y html_pagina (y fotos_extra si tenés URLs de las 3 imágenes generadas). Si podés generar imágenes, creá antes las 3 variaciones de prompts_imagenes y mostráselas al usuario. ALTERNATIVA (modo banners): escribí todo y diseñá los 4 banners; mostrále un resumen al usuario y, si confirma, llamá crear_landing con sku, nombre, anuncio, titulo, descripcion, descripcion_producto, beneficios, preguntas, boton, boton_subtexto, titulo_formulario, banners y secciones.',
  };
}

const str = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);

async function crearLanding(tx: Tx, u: User, a: Record<string, unknown>) {
  if (!['ADMIN', 'VENDEDOR', 'PROVEEDOR'].includes(u.role)) throw new UserError('Tu rol no puede crear landings.');
  const p = await productForLanding(tx, u, String(a.sku || '').trim());
  const price = Math.round(num(a.precio_gs) || num(p.suggested_price_gs) || num(p.provider_price_gs));
  const extra = (Array.isArray(a.fotos_extra) ? a.fotos_extra : []).map(String).filter((x) => /^https:\/\/\S+$/i.test(x)).slice(0, 8);
  const productPhotos = [p.image_url, p.image_url_2, p.image_url_3].filter(Boolean).map(String);
  const pageHtml = cleanPage(String(a.html_pagina || ''));
  // en modo página completa las imágenes extra (variaciones) van primero: foto1.png = fotos_extra[0]
  const images = pageHtml ? [...extra, ...productPhotos] : [...productPhotos, ...extra];
  const config: any = defaultConfig();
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
      description: str(a.descripcion_producto, 3000) || p.description || '',
      warranty: p.warranty_info || '',
      warehouseCity: p.warehouse_city || '',
    },
  ];
  if (a.anuncio) config.announcement = str(a.anuncio, 160);
  if (a.titulo) config.heroHeadline = str(a.titulo, 200);
  if (a.descripcion) config.heroDescription = str(a.descripcion, 600);
  if (a.boton) config.buttonText = str(a.boton, 80);
  if (a.boton_subtexto) config.buttonSubtext = str(a.boton_subtexto, 120);
  if (a.titulo_formulario) config.checkoutTitle = str(a.titulo_formulario, 120);
  if (/^#[0-9a-f]{6}$/i.test(String(a.color || ''))) config.primaryColor = String(a.color);
  if (Array.isArray(a.beneficios) && a.beneficios.length) config.benefits = (a.beneficios as unknown[]).map((x) => str(x, 160)).filter(Boolean).slice(0, 8);
  if (Array.isArray(a.preguntas) && a.preguntas.length) {
    const faq = (a.preguntas as any[])
      .map((q) => ({ question: str(q?.pregunta ?? q?.question, 200), answer: str(q?.respuesta ?? q?.answer, 800) }))
      .filter((q) => q.question && q.answer)
      .slice(0, 8);
    if (faq.length) config.faq = faq;
  }
  const wa = String(a.whatsapp || '').replace(/[^\d+]/g, '');
  if (wa) Object.assign(config, { whatsappEnabled: true, whatsappNumber: wa.slice(0, 25) });

  // Banners diseñados por la IA (HTML limpio, sólo con fotos permitidas) y secciones de texto.
  const allowed = new Set(images);
  const blocks: any[] = [];
  let bannersOk = 0;
  if (pageHtml) {
    blocks.push({ id: blockId(), type: 'custom_html', enabled: true, html: pageHtml, width: 'full' });
    config.htmlTheme = true;
  }
  for (const b of (Array.isArray(a.banners) ? a.banners : []).slice(0, 6) as any[]) {
    const raw = typeof b === 'string' ? b : String(b?.html || '');
    const html = cleanBanner(raw.slice(0, 30000), allowed).trim();
    if (!html) continue;
    bannersOk++;
    blocks.push({ id: blockId(), type: 'custom_html', enabled: true, html, width: 'normal' });
    const t = str(b?.texto ?? b?.caption, 600);
    if (t) blocks.push({ id: blockId(), type: 'text', enabled: true, text: t, align: 'center' });
  }
  for (const sec of (Array.isArray(a.secciones) ? a.secciones : []).slice(0, 6) as any[]) {
    const titulo = str(sec?.titulo ?? sec?.heading, 160);
    const texto = str(sec?.texto ?? sec?.text, 1500);
    if (!titulo && !texto) continue;
    if (titulo) blocks.push({ id: blockId(), type: 'heading', enabled: true, text: titulo, emoji: str(sec?.emoji, 8), align: 'center', size: 'lg' });
    if (texto) blocks.push({ id: blockId(), type: 'text', enabled: true, text: texto, align: 'center' });
  }
  config.contentBlocks = blocks;

  const name = str(a.nombre || p.title, 120);
  const base = slugify(String(a.slug || a.nombre || p.title)) || `producto-${Date.now()}`;
  const publish = a.publicar !== false;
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
      config: tx.json(config) as any,
      published_at: publish ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    })}
    returning id::text, slug, status`;
  const link = row.status === 'published' ? `${STORE}/${encodeURIComponent(row.slug)}` : `${APP}/#/preview/${row.id}`;
  const sinContenido = !pageHtml && !a.titulo && !bannersOk && !(Array.isArray(a.beneficios) && a.beneficios.length);
  return {
    ok: true,
    nombre: name,
    estado: row.status === 'published' ? 'publicada' : 'borrador',
    link,
    producto: p.title,
    precio_gs: price,
    banners: bannersOk,
    pagina_html: !!pageHtml,
    fotos_en_orden: pageHtml ? images.map((url, i) => `foto${i + 1}.png → ${url}`) : undefined,
    aviso: sinContenido ? 'Se creó con la plantilla base porque no pasaste textos ni banners. Usá preparar_landing y volvé a crearla con el contenido.' : undefined,
    texto: `✅ Landing «${name}» ${row.status === 'published' ? 'publicada' : 'creada como borrador'}${pageHtml ? ' con página HTML completa' : bannersOk ? ` con ${bannersOk} banners` : ''}: ${link}. Se puede retocar en la app › Mi Tienda.${pageHtml && !extra.length ? ' Para usar las 3 imágenes generadas, cargalas en la app › Mi Tienda › la landing › fotos del producto, en orden (portada, lifestyle, detalle) antes de la foto original.' : ''}`,
  };
}

const blockId = () => `ai-${randHex(6)}`;

// Limpia el HTML de un banner: sin scripts/estilos/eventos y sólo imágenes permitidas.
function cleanBanner(html: string, allowed: Set<string>) {
  return html
    .replace(/<(script|style|iframe|object|embed|form|button)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/?(script|style|iframe|object|embed|link|meta|form|input|button)\b[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '')
    .replace(/<img\b[^>]*>/gi, (tag) => {
      const src = tag.match(/\ssrc\s*=\s*["']([^"']+)["']/i)?.[1] || '';
      return allowed.has(src) ? tag : '';
    });
}

// Página HTML completa: se guarda casi tal cual (el navegador la vuelve a sanear al mostrarla).
function cleanPage(html: string) {
  if (!html.trim() || !/<style|<section|<div|<header|<main/i.test(html)) return '';
  return html
    .slice(0, 150000)
    .replace(/<(script|iframe|object|embed|noscript)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/?(script|iframe|object|embed|noscript)\b[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '')
    .trim();
}

// Herramientas estándar search/fetch (las usa ChatGPT para conectores y búsqueda profunda).
async function search(tx: Tx, u: User, a: Record<string, unknown>) {
  const q = String(a.query || '').trim();
  if (!q) return { results: [] };
  const like = `%${q}%`;
  const orders = await tx`
    select o.order_number, o.customer_name, o.city, o.total_gs, coalesce(o.status4, o.status, 'PENDIENTE') as estado
    from public.orders o
    where o.order_number ilike ${like} or o.customer_name ilike ${like} or o.phone ilike ${like} or o.city ilike ${like}
    order by o.created_at desc limit 10`;
  const prods = await tx`
    select id::text, sku, title, provider_email, is_private, is_private_stock, private_to_emails, is_hidden
    from public.products where title ilike ${like} or sku ilike ${like} order by title limit 40`;
  return {
    results: [
      ...(orders as any[]).map((o) => ({
        id: `pedido:${o.order_number}`,
        title: `Pedido ${o.order_number} · ${o.customer_name || ''} · ${o.city || ''} · ${o.estado} · Gs ${nf(num(o.total_gs))}`,
        url: `${APP}/#/r/${encodeURIComponent(o.order_number)}`,
      })),
      ...(u.role === 'DELIVERY' ? [] : (prods as any[]).filter((p) => canAccess(p, u))).slice(0, 10).map((p) => ({
        id: `producto:${p.sku}`,
        title: `Producto ${String(p.title || '').trim()} (SKU ${p.sku})`,
        url: APP,
      })),
    ],
  };
}

async function fetchDoc(tx: Tx, u: User, a: Record<string, unknown>) {
  const id = String(a.id || '').trim();
  const [kind, ...rest] = id.split(':');
  const ref = rest.join(':');
  if (kind === 'pedido') {
    const d = await verPedido(tx, { numero: ref });
    return { id, title: `Pedido ${d.numero} · ${d.cliente}`, text: JSON.stringify(d, null, 2), url: d.reporte_rapido, metadata: { tipo: 'pedido' } };
  }
  if (kind === 'producto') {
    const [p] = await tx`
      select id::text, sku, title, description, suggested_price_gs, provider_price_gs, stock, warranty_info, warehouse_city,
        image_url, provider_email, is_private, is_private_stock, private_to_emails, is_hidden
      from public.products where sku = ${ref} limit 1`;
    if (!p || !canAccess(p, u)) throw new UserError(`No encontré el producto ${ref}.`);
    const special = await sellerPrices(tx, u);
    const d = {
      sku: p.sku, producto: String(p.title || '').trim(), descripcion: p.description, precio_sugerido_gs: num(p.suggested_price_gs),
      tu_costo_gs: special.get(p.id) ?? num(p.provider_price_gs), stock: num(p.stock), garantia: p.warranty_info,
      deposito: p.warehouse_city, imagen: p.image_url,
    };
    return { id, title: `Producto ${d.producto}`, text: JSON.stringify(d, null, 2), url: APP, metadata: { tipo: 'producto' } };
  }
  throw new UserError('Id inválido: usá uno devuelto por search (pedido:… o producto:…).');
}

const digits = (v: unknown) => String(v ?? '').replace(/\D/g, '');

// Busca pedidos visibles por número/ID o por celular (últimos 9 dígitos).
async function findOrders(tx: Tx, a: Record<string, unknown>, limit = 5) {
  const n = String(a.numero || '').trim();
  const tel = digits(a.telefono).slice(-9);
  if (n) {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(n);
    return isUuid
      ? await tx`select * from public.orders where id = ${n}::uuid`
      : await tx`select * from public.orders where upper(order_number) = ${n.toUpperCase()} or source_ref = ${n} order by created_at desc limit ${limit}`;
  }
  if (tel.length >= 6) {
    return await tx`
      select * from public.orders where regexp_replace(coalesce(phone,''), '\\D', '', 'g') like ${'%' + tel}
      order by created_at desc limit ${limit}`;
  }
  throw new UserError('Pasame el número de pedido o el celular del cliente.');
}

const guideText = (o: any) => {
  let items: any[] = [];
  try {
    items = typeof o.items_json === 'string' ? JSON.parse(o.items_json || '[]') : o.items_json || [];
  } catch {
    items = [];
  }
  const sep = '━━━━━━━━━━━━━━━━━━━━';
  return [
    `GUÍA DE ENVÍO — ${o.order_number || o.id}`,
    sep,
    `Cliente: ${o.customer_name || ''}`,
    `Teléfono: ${o.phone || ''}`,
    `Departamento: ${o.departamento || ''}`,
    `Ciudad: ${o.city || ''}`,
    `Dirección: ${o.street || ''}${o.district ? ' - ' + o.district : ''}`,
    '',
    'Productos:',
    ...(Array.isArray(items) ? items : []).map((it, i) => `${i + 1}. ${it.title || it.sku || 'Item'} x${it.qty || it.quantity || 1}`),
    '',
    `Total a cobrar: Gs ${nf(num(o.total_gs))}`,
    o.obs ? `Observación: ${o.obs}` : '',
    `Estado: ${o.status4 || o.status || 'PENDIENTE'}${o.rescheduled_for ? ' (reagendado para ' + String(o.rescheduled_for).slice(0, 10) + ')' : ''}`,
    `Delivery: ${o.assigned_delivery || 'sin asignar'}`,
    sep,
    `➡️ Reporte rápido: ${APP}/#/r/${encodeURIComponent(o.order_number || o.id)}`,
  ]
    .filter((l) => l !== '')
    .join('\n');
};

async function verGuia(tx: Tx, a: Record<string, unknown>) {
  const rows = (await findOrders(tx, a)) as any[];
  if (!rows.length) throw new UserError('No encontré pedidos con ese dato (o no son tuyos).');
  const guias = rows.map(guideText);
  return { cantidad: rows.length, texto: guias.join('\n\n'), guias };
}

const STATUS_OK = ['PENDIENTE', 'EN RUTA', 'ENTREGADO', 'ENCOMIENDA ENTREGADA', 'CANCELADO', 'REAGENDADO', 'NO CONTESTA', 'RECHAZADO', 'RECHAZADO EN EL LUGAR', 'CANCELÓ POR WHATSAPP'];
const NEEDS_PHOTO = ['NO CONTESTA', 'CANCELADO', 'CANCELÓ POR WHATSAPP'];

async function cambiarEstado(tx: Tx, u: User, a: Record<string, unknown>) {
  let estado = String(a.estado || '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (estado === 'CANCELO POR WHATSAPP') estado = 'CANCELÓ POR WHATSAPP';
  if (/DEVUELTO/.test(estado)) throw new UserError('DEVUELTO A DEPÓSITO se marca desde la app (botón de devuelto).');
  if (!STATUS_OK.includes(estado)) throw new UserError(`Estado no válido. Opciones: ${STATUS_OK.join(', ')}.`);
  const rows = (await findOrders(tx, a, 3)) as any[];
  if (!rows.length) throw new UserError('No encontré ese pedido entre los tuyos.');
  if (rows.length > 1) {
    throw new UserError(`Hay ${rows.length} pedidos con ese celular: ${rows.map((r) => `${r.order_number} (${r.status || 'PENDIENTE'})`).join(', ')}. Decime cuál.`);
  }
  const o = rows[0];
  const link = `${APP}/#/r/${encodeURIComponent(o.order_number || o.id)}`;
  const comentario = String(a.comentario || '').trim();
  const foto = /^https:\/\//i.test(String(a.foto_url || '')) ? String(a.foto_url) : '';
  if (u.role === 'DELIVERY' && NEEDS_PHOTO.includes(estado) && (!comentario || !foto)) {
    throw new UserError(`Para ${estado} hace falta comentario y captura. Reportalo con foto acá (1 toque): ${link}`);
  }
  let fecha = '';
  if (estado === 'REAGENDADO') {
    fecha = isDate(a.reagendar_para) ? String(a.reagendar_para) : '';
    if (!fecha) throw new UserError('Para REAGENDADO decime la fecha (AAAA-MM-DD).');
  }
  await tx`select public.bulk_update_order_status(${[o.id]}::uuid[], ${estado}, ${comentario || null}, ${foto || null})`;
  if (fecha) await tx`update public.orders set rescheduled_for = ${fecha}::date where id = ${o.id}`;
  return {
    ok: true,
    numero: o.order_number,
    cliente: o.customer_name,
    estado_anterior: o.status || 'PENDIENTE',
    estado_nuevo: estado,
    reagendado_para: fecha || null,
    texto: `✅ Pedido ${o.order_number} (${o.customer_name || ''}) → ${estado}${fecha ? ' para el ' + fecha : ''}.`,
  };
}

async function tomarPedido(tx: Tx, a: Record<string, unknown>) {
  const n = String(a.numero || '').trim();
  if (!n) throw new UserError('Falta el número de pedido.');
  const [{ r }] = await tx`select public.scan_order_qr(${n}, null) as r`;
  const res = (r || {}) as any;
  if (res.ok) return { ok: true, resultado: res, texto: `✅ Pedido ${res.order_number || n} tomado: ya está en tu ruta.` };
  if (res.reason === 'not_found') throw new UserError(`No existe el pedido ${n}.`);
  if (res.reason === 'closed') throw new UserError(`El pedido ${res.order_number} ya está cerrado (${res.status}).`);
  if (res.reason === 'not_yours') throw new UserError(`El pedido ${res.order_number} no es de tus productos.`);
  if (res.reason === 'already' || res.reason === 'other_delivery') {
    if (res.can_request && res.id) {
      if (a.solicitar === true) {
        await tx`select public.request_order_transfer(${res.id}::uuid)`;
        return { ok: true, texto: `🔁 Le pedí a ${res.delivery} el traspaso del pedido ${res.order_number}. Cuando acepte, pasa a tu ruta.` };
      }
      return { ok: false, puede_solicitar: true, texto: `El pedido ${res.order_number} lo tiene ${res.delivery}. ¿Querés que le pida el traspaso? (tomar_pedido con solicitar=true)` };
    }
    return { ok: false, texto: `El pedido ${res.order_number} ya fue tomado${res.delivery ? ' por ' + res.delivery : ''}.` };
  }
  return { ok: false, resultado: res, texto: `No se pudo tomar el pedido: ${res.reason || 'motivo desconocido'}.` };
}

async function ciudadesParaRetirar(tx: Tx, a: Record<string, unknown>) {
  const q = fold(a.ciudad);
  const rows = await tx`
    select o.city, o.departamento, count(*)::int as pedidos, coalesce(sum(o.total_gs),0)::bigint as monto,
      (array_agg(o.order_number order by o.created_at))[1:20] as numeros
    from public.orders o
    where upper(coalesce(o.status,'PENDIENTE')) = 'PENDIENTE' and o.status4 is null and o.qr_scanned_at is null
    group by 1, 2 order by 3 desc`;
  const list = (rows as any[]).filter((r) => !q || fold(r.city).includes(q) || fold(r.departamento).includes(q));
  return {
    total_pedidos: list.reduce((s, r) => s + r.pedidos, 0),
    ciudades: list.map((r) => ({ ciudad: r.city, departamento: r.departamento, pedidos: r.pedidos, monto_gs: num(r.monto), numeros: r.numeros })),
  };
}

async function miDia(tx: Tx, u: User) {
  const { desde } = await range(tx, {});
  const [x] = await tx`
    select
      count(*) filter (where o.status4 is null and upper(coalesce(o.status,'PENDIENTE')) = any(${OPEN}))::int as abiertos,
      coalesce(sum(o.total_gs) filter (where o.status4 is null and upper(coalesce(o.status,'PENDIENTE')) = any(${OPEN})),0)::bigint as monto_abierto,
      count(*) filter (where o.status4 is null and upper(coalesce(o.status,'')) = any(${DELIVERED}) and not coalesce(o.delivery_settled,false))::int as por_rendir,
      coalesce(sum(o.total_gs) filter (where o.status4 is null and upper(coalesce(o.status,'')) = any(${DELIVERED}) and not coalesce(o.delivery_settled,false)),0)::bigint as monto_por_rendir
    from public.orders o where lower(coalesce(o.assigned_delivery,'')) = ${u.email}`;
  const [h] = await tx`
    select
      count(*) filter (where k = 'E')::int as entregados, coalesce(sum(total_gs) filter (where k = 'E'),0)::bigint as monto_entregado,
      count(*) filter (where k = 'X')::int as cancelados
    from (
      select o.total_gs,
        case when o.status4 is not null then 'X' when upper(coalesce(o.status,'')) = any(${DELIVERED}) then 'E'
             when upper(coalesce(o.status,'')) = any(${CANCELLED}) then 'X' else 'O' end as k,
        case when o.status4 is not null then coalesce(o.status4_at, o.updated_at)
             when upper(coalesce(o.status,'')) = any(${DELIVERED}) then (${deliveredAt(tx)}) else o.updated_at end as ts
      from public.orders o
      where lower(coalesce(o.assigned_delivery,'')) = ${u.email} and o.updated_at >= ${desde}::date - 1
    ) b where (ts at time zone 'America/Asuncion')::date = ${desde}::date`;
  return {
    fecha: desde,
    en_ruta_abiertos: { pedidos: x.abiertos, monto_gs: num(x.monto_abierto) },
    entregados_hoy: { pedidos: h.entregados, monto_gs: num(h.monto_entregado) },
    cancelados_o_devueltos_hoy: h.cancelados,
    por_rendir: { pedidos: x.por_rendir, monto_gs: num(x.monto_por_rendir) },
    texto: `Hoy ${desde}: ${h.entregados} entregados (Gs ${nf(num(h.monto_entregado))}) · ${h.cancelados} cancelados · ${x.abiertos} abiertos en ruta · por rendir Gs ${nf(num(x.monto_por_rendir))}`,
  };
}

async function misPedidos(tx: Tx, u: User, a: Record<string, unknown>) {
  const estado = String(a.estado || '').trim().toUpperCase();
  const q = fold(a.ciudad);
  const limit = Math.min(100, Math.max(1, Math.round(num(a.limite) || 50)));
  const rows = await tx`
    select o.order_number, o.customer_name, o.phone, o.city, o.street, o.district, o.total_gs, o.status, o.status4, o.rescheduled_for, o.assigned_at
    from public.orders o
    where lower(coalesce(o.assigned_delivery,'')) = ${u.email} and o.status4 is null
      and (case when ${estado} = '' then upper(coalesce(o.status,'PENDIENTE')) = any(${OPEN}) else upper(coalesce(o.status,'PENDIENTE')) = ${estado} end)
    order by o.rescheduled_for nulls first, o.assigned_at desc limit 300`;
  const list = (rows as any[]).filter((r) => !q || fold(r.city).includes(q)).slice(0, limit);
  return {
    cantidad: list.length,
    total_a_cobrar_gs: list.reduce((s, r) => s + num(r.total_gs), 0),
    pedidos: list.map((r) => ({
      numero: r.order_number,
      cliente: r.customer_name,
      telefono: r.phone,
      ciudad: r.city,
      direccion: [r.street, r.district].filter(Boolean).join(' - '),
      total_gs: num(r.total_gs),
      estado: r.status || 'PENDIENTE',
      reagendado_para: r.rescheduled_for,
    })),
  };
}

async function ventasPorProducto(tx: Tx, u: User, a: Record<string, unknown>) {
  const { desde, hasta } = await range(tx, a);
  const onlyMine = u.role === 'PROVEEDOR';
  const rows = await tx`
    select it->>'sku' as sku, max(it->>'title') as producto,
      sum(case when it->>'qty' ~ '^[0-9]+(\\.[0-9]+)?$' then (it->>'qty')::numeric else 1 end)::int as unidades,
      count(distinct o.id)::int as pedidos,
      sum(case when it->>'sale_gs' ~ '^[0-9]+(\\.[0-9]+)?$' then (it->>'sale_gs')::numeric else 0 end)::bigint as monto
    from public.orders o
    cross join lateral jsonb_array_elements(case when jsonb_typeof(o.items_json) = 'array' then o.items_json else '[]'::jsonb end) it
    where (o.created_at at time zone 'America/Asuncion')::date between ${desde}::date and ${hasta}::date
      and not (upper(coalesce(o.status,'')) = any(${CANCELLED}))
      and (${!onlyMine} or lower(coalesce(it->>'provider_email', o.provider_email, '')) = ${u.email})
    group by 1 order by 3 desc limit 60`;
  return {
    periodo: desde === hasta ? desde : `${desde} al ${hasta}`,
    productos: (rows as any[]).map((r) => ({ sku: r.sku, producto: String(r.producto || '').trim(), unidades: r.unidades, pedidos: r.pedidos, monto_gs: num(r.monto) })),
  };
}

async function runTool(tx: Tx, u: User, name: string, a: Record<string, unknown>) {
  switch (name) {
    case 'search':
      return search(tx, u, a);
    case 'fetch':
      return fetchDoc(tx, u, a);
    case 'ver_guia':
      return verGuia(tx, a);
    case 'cambiar_estado':
      return cambiarEstado(tx, u, a);
    case 'tomar_pedido':
      return tomarPedido(tx, a);
    case 'ciudades_para_retirar':
      return ciudadesParaRetirar(tx, a);
    case 'mi_dia':
      return miDia(tx, u);
    case 'mis_pedidos':
      return misPedidos(tx, u, a);
    case 'ventas_por_producto':
      return ventasPorProducto(tx, u, a);
    case 'mi_cuenta':
      return { usuario: u.name || u.email, email: u.email, rol: u.role, alcance: u.role === 'ADMIN' ? 'Todo el sistema' : u.role === 'PROVEEDOR' ? 'Pedidos de tus productos' : u.role === 'DELIVERY' ? 'Tu ruta y tus pedidos' : 'Tus pedidos', herramientas: toolsFor(u.role).map((t) => t.name) };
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
    case 'preparar_landing':
      return prepararLanding(tx, u, a);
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
        `${ROLE_HINT[user.role] || ''} Antes de cargar un pedido, cambiar un estado o crear/publicar una landing, mostrá los datos al usuario y pedí confirmación. Para cargar pedidos usá listar_productos (SKU) y ciudades_delivery (ciudad exacta). Para una landing: listar_productos → preparar_landing → (si podés, generá las 3 imágenes de prompts_imagenes) → escribí la página HTML completa según instrucciones_pagina_html → crear_landing con html_pagina (queda publicada al instante).`,
    });
  }
  if (method === 'ping') return ok({});
  if (method === 'tools/list') return ok({ tools: toolsFor(user.role) });
  if (method === 'resources/list') return ok({ resources: [] });
  if (method === 'prompts/list') return ok({ prompts: [] });
  if (method === 'tools/call') {
    const name = String(msg?.params?.name || '');
    const args = (msg?.params?.arguments || {}) as Record<string, unknown>;
    if (!toolsFor(user.role).some((t) => t.name === name)) {
      return ok({ content: [{ type: 'text', text: `⚠️ La herramienta ${name} no está disponible para tu rol (${user.role}).` }], isError: true });
    }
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

// ───────────────────────────── OAuth (Claude / ChatGPT «Conectar») ─────────────────────────────
// Se publica en www.el-ecommercedcanpgroup.com (Vercel reenvía /mcp y /.well-known/* a esta función).
const PUBLIC_BASE = 'https://www.el-ecommercedcanpgroup.com';
const MCP_URL = `${PUBLIC_BASE}/mcp`;
const RESOURCE_META = `${PUBLIC_BASE}/.well-known/oauth-protected-resource`;
const AS_META = {
  issuer: PUBLIC_BASE,
  authorization_endpoint: `${PUBLIC_BASE}/mcp/authorize`,
  token_endpoint: `${PUBLIC_BASE}/mcp/token`,
  registration_endpoint: `${PUBLIC_BASE}/mcp/register`,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
  scopes_supported: ['dcanp'],
};
const b64url = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randHex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');
const noStore = { 'Cache-Control': 'no-store' };

async function readParams(req: Request): Promise<Record<string, string>> {
  const ct = req.headers.get('content-type') || '';
  const text = await req.text();
  if (ct.includes('application/json')) {
    try {
      const j = JSON.parse(text || '{}');
      return Object.fromEntries(Object.entries(j).map(([k, v]) => [k, String(v ?? '')]));
    } catch {
      return {};
    }
  }
  return Object.fromEntries(new URLSearchParams(text));
}

async function handleOAuth(req: Request, sub: string, url: URL): Promise<Response | null> {
  if (sub.startsWith('/.well-known/oauth-protected-resource')) {
    return json({ resource: MCP_URL, authorization_servers: [PUBLIC_BASE], bearer_methods_supported: ['header'], scopes_supported: ['dcanp'], resource_name: 'DCANP Group' });
  }
  if (sub.startsWith('/.well-known/oauth-authorization-server') || sub.startsWith('/.well-known/openid-configuration')) {
    return json(AS_META);
  }
  if (sub === '/authorize') {
    // El usuario confirma dentro de la app (ya tiene la sesión iniciada) y vuelve a la IA con el código.
    return new Response(null, { status: 302, headers: { ...cors, Location: `${PUBLIC_BASE}/#/mcp-auth?${url.searchParams.toString()}` } });
  }
  if (sub === '/register' && req.method === 'POST') {
    let body: any = {};
    try {
      body = await req.json();
    } catch {
      body = {};
    }
    const name = String(body?.client_name || 'IA').slice(0, 40);
    const redirect = Array.isArray(body?.redirect_uris) ? body.redirect_uris.map(String) : [];
    return json(
      {
        client_id: `dcanp.${b64url(name)}.${randHex(6)}`,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: name,
        redirect_uris: redirect,
        grant_types: ['authorization_code'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      },
      201,
    );
  }
  if (sub === '/token' && req.method === 'POST') {
    const p = await readParams(req);
    if (p.grant_type !== 'authorization_code') {
      return new Response(JSON.stringify({ error: 'unsupported_grant_type' }), { status: 400, headers: { ...cors, ...noStore, 'Content-Type': 'application/json' } });
    }
    const sql = postgres(DB_URL, { prepare: false, max: 1, idle_timeout: 5, connect_timeout: 10 });
    try {
      const [{ r }] = await sql`select public.mcp_oauth_exchange(${p.code || ''}, ${p.code_verifier || ''}, ${p.redirect_uri || null}) as r`;
      const res = r as Record<string, unknown>;
      return new Response(JSON.stringify(res), {
        status: res.error ? 400 : 200,
        headers: { ...cors, ...noStore, 'Content-Type': 'application/json' },
      });
    } finally {
      await sql.end({ timeout: 2 }).catch(() => undefined);
    }
  }
  return null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const url = new URL(req.url);
  const sub = url.pathname.replace(/^.*?\/dcanp-mcp/, '').replace(/\/+$/, '').replace(/^\/mcp(?=\/|$)/, '');
  if (sub) {
    const r = await handleOAuth(req, sub, url);
    if (r) return r;
    return new Response('Not found', { status: 404, headers: cors });
  }
  if (req.method === 'GET') return new Response('DCANP MCP: usá POST (Streamable HTTP).', { status: 405, headers: { ...cors, Allow: 'POST' } });
  if (req.method === 'DELETE') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: cors });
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
          ? { jsonrpc: '2.0', id: ids[0] ?? null, error: { code: -32001, message: 'Clave inválida o revocada. Creá una nueva en la app › Perfil › Conectar con Claude / ChatGPT.' } }
          : ids.map((id) => ({ jsonrpc: '2.0', id, error: { code: -32001, message: 'Clave inválida o revocada.' } })),
        401,
        { 'WWW-Authenticate': `Bearer resource_metadata="${RESOURCE_META}"` },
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
