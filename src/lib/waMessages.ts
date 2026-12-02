// Mensajes de WhatsApp al cliente para coordinar la entrega. Cada mensaje de
// una tanda tiene otro saludo, otra forma de pedir la ubicación y otro cierre,
// pero siempre el mismo orden: saludo, detalle del pedido, datos de entrega,
// ubicación, link de seguimiento y cierre.
//
// Sólo emojis «clásicos» (✅ ⭐ ✨ ☎️ ⏰ ➡️): los links de WhatsApp (wa.me) rompen los
// emojis nuevos (📍 🛵 👋…) y llegan como «�».

const nf = (n: number) => new Intl.NumberFormat('es-PY').format(Math.round(Number(n) || 0));

const items = (order: any): any[] => {
  try {
    const raw = typeof order?.items_json === 'string' ? JSON.parse(order.items_json || '[]') : order?.items_json || [];
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
};

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : s);
const firstName = (full: string) => cap(String(full || '').trim().split(/\s+/)[0] || '');

/** Teléfono como lo escribe la gente en Paraguay: 0971 224 024. */
export const localPhone = (phone: string) => {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('595')) d = d.slice(3);
  if (!d.startsWith('0')) d = `0${d}`;
  return d.length === 10 ? `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}` : d;
};

const LINE = '━━━━━━━━━━━━━━━━━━━━';
// WhatsApp no centra: se agregan espacios «de cifra» (no se borran) delante del texto.
const PAD = '\u2007';
const WIDTH = 30;
export const centered = (text: string) => {
  const visible = text.replace(/\*/g, '').replace(/[\uFE0F]/g, '').length;
  return PAD.repeat(Math.max(0, Math.round((WIDTH - visible) / 2.4))) + text;
};
const section = (title: string, lines: string[]) => [LINE, centered(title), LINE, ...lines].join('\n');

const GREETINGS = [
  (n: string) => `*¡Buenas ${n}!* ✨\nLe escribo para coordinar la entrega de su pedido.`,
  (n: string) => `*¡Hola ${n}!* ✨\nLe escribo por la entrega de su pedido.`,
  (n: string) => `*¡Buen día ${n}!* ⭐\nSoy el delivery que le va a llevar su pedido.`,
  (n: string) => `*¿Qué tal ${n}?* ✨\nMe comunico para coordinar la entrega de su compra.`,
  (n: string) => `*¡Hola ${n}! ¿Cómo está?* ⭐\nTengo su pedido listo para entregar.`,
  (n: string) => `*¡Saludos ${n}!* ✨\nLe escribo para coordinar cuándo le entrego su pedido.`,
  (n: string) => `*¡Buenas ${n}!* ⭐\nHoy salgo con su pedido y quería coordinar con usted.`,
];

const ASKS = [
  '¿Me podría enviar su *ubicación de Google Maps* para realizar la entrega?',
  '¿Me pasa su *ubicación de Google Maps* así llego sin problema?',
  'Para no perderme, ¿me comparte su *ubicación* por WhatsApp? (Adjuntar > Ubicación)',
  '¿Me confirma la dirección y me envía su *ubicación de Google Maps*, por favor?',
  '¿Me podría mandar su *ubicación actual* para organizar el recorrido?',
];

// Cuando el vendedor ya cargó la ubicación: sólo se confirma, no se vuelve a pedir.
const CONFIRMS = [
  'Ya tengo su *ubicación cargada*. ¿Me confirma que es ahí donde lo recibe?',
  'Tengo su *ubicación en el mapa*. ¿Me confirma que la entrega es en ese lugar?',
  'Ya cuento con su *ubicación*. ¿Sigue siendo la misma para la entrega?',
];

const TRACK_TITLES = ['➡️ *Siga su pedido en vivo:*', '➡️ *Vea cuándo llega su pedido:*', '➡️ *Link de seguimiento de su pedido:*'];

const CLOSINGS = [
  'Quedo atento a su respuesta. *¡Gracias!* ⭐',
  '*¡Muchas gracias!* Cualquier consulta me escribe por acá. ✨',
  'Le aviso cuando esté en camino. *¡Gracias!* ⭐',
  '*Gracias, quedo atento.* ✨',
  '⏰ ¿En qué horario le queda mejor recibir? *¡Gracias!*',
];

/** Detalle del pedido y datos de entrega (sin precios por producto: sólo el total a pagar). */
export function orderGuideText(order: any, phone: string) {
  const list = items(order);
  const products = list.length
    ? list.map((it) => `▪️ ${String(it.title || it.name || it.sku || 'Producto').trim()} *x${Number(it.qty || it.quantity || it.cantidad || 1)}*`)
    : ['▪️ Sin detalle de productos'];
  const address = [String(order?.street || '').trim(), String(order?.district || '').trim()].filter(Boolean).join(', ');
  const detail = section('✅ *DETALLE DE SU PEDIDO*', [
    `*Pedido:* ${order?.order_number || String(order?.id || '').slice(0, 8) || '-'}`,
    ...products,
    '',
    centered(`*TOTAL A PAGAR: Gs ${nf(Number(order?.total_gs || 0))}*`),
  ]);
  const delivery = section(
    '☎️ *DATOS DE ENTREGA*',
    [
      `*Cliente:* ${String(order?.customer_name || '').trim().split(/\s+/).map(cap).join(' ')}`,
      `*Teléfono:* ${localPhone(phone)}`,
      `*Ciudad:* ${String(order?.city || '').trim()}`,
      address ? `*Dirección:* ${address}` : '',
    ].filter(Boolean),
  );
  return `${detail}\n\n${delivery}`;
}

// ⏰ Aviso amable del plazo: la entrega se hace en el día o, como máximo, al día siguiente.
const ETAS = [
  '⏰ Le cuento que las entregas se realizan *en el día* o, como máximo, *al día siguiente*. ¡Gracias por su paciencia!',
  '⏰ Su pedido se entrega *hoy mismo* o, a más tardar, *mañana*. Le aviso apenas esté en camino.',
  '⏰ Trabajamos para entregarle *en el día*; si no llegamos, se lo llevamos *al día siguiente* sin falta.',
  '⏰ La entrega es *en el transcurso del día* o, como máximo, *al día siguiente*. ¡Muchas gracias por esperarnos!',
  '⏰ Le comento con gusto: entregamos *el mismo día* o, a más tardar, *al día siguiente*.',
  '⏰ Para su tranquilidad: su compra le llega *hoy* o, como máximo, *mañana*. ¡Gracias por elegirnos!',
];

const EXTRAS = [
  '',
  'Cualquier duda, estoy a su disposición.',
  'Espero que esté teniendo un lindo día.',
  'Gracias por confiar en nosotros.',
  'Si prefiere otro horario, me avisa sin problema.',
  'Será un gusto atenderle.',
];

const REPORT_TITLES = ['➡️ Repartidor · reporte rápido:', '➡️ Uso del repartidor (reportar):', '➡️ Reporte de entrega (repartidor):'];

const pick = <T,>(arr: T[]) => arr[Math.floor(Math.random() * arr.length)];
// Código corto distinto en cada mensaje: así ningún mensaje es igual a otro (evita spam).
const refCode = () => {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c = '';
  for (let i = 0; i < 5; i++) c += abc[Math.floor(Math.random() * abc.length)];
  return c;
};

/** Link para que el delivery reporte el pedido con un toque (#/r/<número de pedido>). */
export const quickReportUrl = (ref: string) => {
  const origin = /^https?:/i.test(window.location.origin) && !/localhost|capacitor/i.test(window.location.origin)
    ? window.location.origin
    : 'https://www.el-ecommercedcanpgroup.com';
  return `${origin}/#/r/${encodeURIComponent(ref)}`;
};

/**
 * Mensaje al cliente. `index` asegura que mensajes seguidos de una tanda no
 * repitan el saludo; el resto de las frases se eligen al azar y cada mensaje
 * lleva un código propio, así nunca salen dos iguales. Con `trackUrl` suma el
 * link de seguimiento; con `hasLocation` confirma la ubicación en vez de pedirla.
 * Al pie va el link de reporte rápido para el delivery.
 */
export function customerMessageVariant(order: any, phone: string, index: number, trackUrl?: string | null, hasLocation = false) {
  const name = firstName(order?.customer_name);
  const greeting = GREETINGS[(index + Math.floor(Math.random() * 3)) % GREETINGS.length](name)
    .split('\n')
    .map((l, i) => (i === 0 ? centered(l) : l))
    .join('\n');
  const ask = hasLocation ? pick(CONFIRMS) : pick(ASKS);
  const extra = pick(EXTRAS);
  const closing = pick(CLOSINGS);
  const blocks = [greeting, orderGuideText(order, phone), pick(ETAS), extra ? `${ask}\n${extra}` : ask];
  if (trackUrl) blocks.push(`${pick(TRACK_TITLES)}\n${trackUrl}`);
  blocks.push(`${LINE}\n${centered(closing)}`);
  const ref = String(order?.order_number || order?.id || '').trim();
  if (ref) blocks.push(`_${pick(REPORT_TITLES)}_\n${quickReportUrl(ref)}`);
  blocks.push(`_Ref. ${refCode()}_`);
  // Una línea en blanco entre cada bloque para que se lea ordenado.
  return blocks.join('\n\n');
}
