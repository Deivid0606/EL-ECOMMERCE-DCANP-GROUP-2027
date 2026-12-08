/**
 * Prepara HTML pegado por el usuario (fragmento o página completa con
 * <html>/<head>/<style>) para mostrarlo dentro de una landing:
 *  - conserva los <style> y los limita (scope) al bloque para que no rompan la tienda;
 *  - elimina scripts, iframes y atributos JavaScript;
 *  - reemplaza los formularios por el botón de compra de la tienda;
 *  - marca botones y links "#..." / WhatsApp para que abran el checkout;
 *  - reemplaza imágenes locales (ej. "principal.png") por las fotos del producto.
 */

export type PreparedCustomHtml = {
  html: string;
  css: string;
  fullDocument: boolean;
  scopeClass: string;
};

const BUY_ATTR = "data-dcanp-buy";

const isExternalSrc = (src: string) =>
  /^(https?:)?\/\//i.test(src) || /^data:image\//i.test(src) || /^blob:/i.test(src);

const scopeSelector = (selectorText: string, scope: string) =>
  selectorText
    .split(",")
    .map((raw) => {
      const sel = raw.trim();
      if (!sel) return sel;
      // html, body, :root apuntan al contenedor del bloque
      const replaced = sel.replace(/^(:root|html|body)(\s+(html|body))*(?=$|[\s.:#[>+~])/i, scope);
      if (replaced !== sel) return replaced;
      return `${scope} ${sel}`;
    })
    .join(", ");

const scopeRules = (rules: CSSRuleList, scope: string): string => {
  let out = "";
  for (const rule of Array.from(rules)) {
    if (rule instanceof CSSStyleRule) {
      // barras fijas → pegajosas dentro del bloque (la tienda ya tiene su barra de compra)
      if (rule.style.position === "fixed") rule.style.position = "sticky";
      out += `${scopeSelector(rule.selectorText, scope)}{${rule.style.cssText}}\n`;
    } else if (rule instanceof CSSMediaRule) {
      const cond = (rule.conditionText || rule.media.mediaText).trim();
      const widthOnly = cond.replace(/^(only\s+)?(screen|all)\s+and\s+/i, "");
      // consultas de ancho → container queries: se adapta al celular y a la vista previa móvil
      if (/^(\(\s*(max|min)-width\s*:[^)]+\)\s*(and\s*)?)+$/i.test(widthOnly)) {
        out += `@container dcanp ${widthOnly}{${scopeRules(rule.cssRules, scope)}}\n`;
      } else {
        out += `@media ${cond}{${scopeRules(rule.cssRules, scope)}}\n`;
      }
    } else if (typeof CSSSupportsRule !== "undefined" && rule instanceof CSSSupportsRule) {
      out += `@supports ${rule.conditionText}{${scopeRules(rule.cssRules, scope)}}\n`;
    } else if (rule instanceof CSSImportRule) {
      // no se permiten @import
    } else {
      // @keyframes, @font-face, etc.
      out += `${rule.cssText}\n`;
    }
  }
  return out;
};

const scopeCss = (css: string, scope: string): string => {
  if (!css.trim()) return "";
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css.replace(/@import[^;]+;/gi, ""));
    return scopeRules(sheet.cssRules, scope);
  } catch {
    return "";
  }
};

export const prepareCustomHtml = (
  rawHtml: string,
  options: { scopeId: string; images?: string[]; buyLabel?: string },
): PreparedCustomHtml => {
  const scopeClass = `dcanp-chtml-${String(options.scopeId || "x").replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const empty = { html: "", css: "", fullDocument: false, scopeClass };
  if (!rawHtml || typeof window === "undefined") return empty;

  const fullDocument = /<(html|body|head)[\s>]/i.test(rawHtml) || /<!doctype/i.test(rawHtml);
  const doc = new DOMParser().parseFromString(rawHtml, "text/html");

  // 1) estilos (de head y body)
  const cssText = Array.from(doc.querySelectorAll("style"))
    .map((s) => s.textContent || "")
    .join("\n");
  doc.querySelectorAll("style").forEach((s) => s.remove());
  // doble clase = más especificidad que los estilos generales de la landing
  const scope = `.${scopeClass}.${scopeClass}`;
  const css = scopeCss(cssText, scope);

  // 2) formularios: se mantienen, al enviarlos abren el checkout de la tienda con los datos
  doc.querySelectorAll("form").forEach((form) => {
    form.removeAttribute("action");
    form.removeAttribute("method");
    form.removeAttribute("target");
    form.setAttribute("data-dcanp-form", "1");
    form.querySelectorAll("button:not([type])").forEach((b) => b.setAttribute("type", "submit"));
    form.querySelectorAll('button[type="submit"]').forEach((b) => {
      const t = (b.textContent || "").trim();
      if (/por\s+whats\s*app/i.test(t)) b.textContent = t.replace(/\s*por\s+whats\s*app/i, "").trim() || "HACER PEDIDO";
    });
  });
  // campos fuera de un formulario no sirven
  doc.querySelectorAll("input, textarea, select").forEach((el) => {
    if (!el.closest("form")) el.remove();
  });

  // 3) elementos peligrosos o campos sueltos
  doc
    .querySelectorAll("script, noscript, iframe, object, embed, link, meta, base, title")
    .forEach((node) => node.remove());

  // 4) atributos
  const images = (options.images || []).filter(Boolean);
  let imgIndex = 0;
  doc.body.querySelectorAll("*").forEach((el) => {
    Array.from(el.attributes).forEach((attr) => {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim().toLowerCase();
      if (name.startsWith("on")) {
        el.removeAttribute(attr.name);
        return;
      }
      if (
        ["src", "href", "xlink:href", "formaction", "action", "srcset"].includes(name) &&
        (value.startsWith("javascript:") || value.startsWith("data:text/html") || value.startsWith("vbscript:"))
      ) {
        el.removeAttribute(attr.name);
      }
    });

    if (el.tagName === "IMG") {
      const src = el.getAttribute("src") || "";
      if (!isExternalSrc(src) && images.length) {
        el.setAttribute("src", images[imgIndex % images.length]);
        el.removeAttribute("srcset");
        imgIndex += 1;
      }
      el.setAttribute("loading", "lazy");
    }

    if (el.tagName === "A") {
      const href = (el.getAttribute("href") || "").trim();
      const isWhatsApp = /wa\.me|whatsapp\.com/i.test(href);
      if (href === "" || href.startsWith("#") || isWhatsApp) {
        const targetId = href.startsWith("#") ? decodeURIComponent(href.slice(1)) : "";
        el.removeAttribute("href");
        el.setAttribute("role", "button");
        el.setAttribute("tabindex", "0");
        el.setAttribute(BUY_ATTR, targetId ? `#${targetId}` : "1");
      } else {
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noopener noreferrer");
      }
    }

    if (el.tagName === "INPUT" && /^(file|image|hidden|password)$/i.test(el.getAttribute("type") || "")) {
      el.remove();
      return;
    }

    if (el.tagName === "BUTTON" && !el.hasAttribute(BUY_ATTR) && !el.closest("form")) {
      el.setAttribute("type", "button");
      el.setAttribute(BUY_ATTR, "1");
    }
  });

  const baseCss = `.${scopeClass}{position:relative;container-type:inline-size;container-name:dcanp}
.${scopeClass} [${BUY_ATTR}]{cursor:pointer}
.${scopeClass} img{max-width:100%}
.${scopeClass} input,.${scopeClass} select,.${scopeClass} textarea{max-width:100%;font-size:16px}
`;

  return { html: doc.body.innerHTML, css: baseCss + css, fullDocument, scopeClass };
};

export type CustomHtmlPrefill = Record<string, string>;

/** Lee los datos de un formulario pegado (clave = name/id/label/placeholder). */
export const readCustomForm = (form: HTMLFormElement): CustomHtmlPrefill => {
  const out: CustomHtmlPrefill = {};
  form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input, select, textarea").forEach((el) => {
    if ((el as HTMLInputElement).type === "checkbox" || (el as HTMLInputElement).type === "radio") {
      if (!(el as HTMLInputElement).checked) return;
    }
    const value = String(el.value || "").trim();
    if (!value) return;
    const label = el.id ? form.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent : el.closest("label")?.textContent || el.parentElement?.querySelector("label")?.textContent;
    const key = [el.name, el.id, label, el.getAttribute("placeholder")].filter(Boolean).join(" ").trim() || `campo${Object.keys(out).length + 1}`;
    out[key] = out[key] ? `${out[key]} ${value}` : value;
  });
  return out;
};

/** Submit delegado: evita recargar la página y abre el checkout con los datos. */
export const handleCustomHtmlSubmit = (
  event: { target: EventTarget | null; preventDefault: () => void },
  container: HTMLElement | null,
  openCheckout: (prefill?: CustomHtmlPrefill) => void,
) => {
  const form = event.target as HTMLFormElement | null;
  if (!form || form.tagName !== "FORM" || !container?.contains(form)) return;
  event.preventDefault();
  if (!form.reportValidity()) return;
  openCheckout(readCustomForm(form));
};

/**
 * Click delegado para el contenedor del HTML personalizado.
 * Devuelve true si abrió el checkout.
 */
export const handleCustomHtmlClick = (
  event: { target: EventTarget | null; preventDefault: () => void },
  container: HTMLElement | null,
  openCheckout: () => void,
): boolean => {
  const target = event.target as HTMLElement | null;
  const el = target?.closest?.(`[${BUY_ATTR}]`) as HTMLElement | null;
  if (!el || !container?.contains(el)) return false;
  event.preventDefault();
  const value = el.getAttribute(BUY_ATTR) || "1";
  if (value.startsWith("#")) {
    const id = value.slice(1);
    const dest = id ? container.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`) : null;
    // si el destino es una sección normal (no la de pedido) se desplaza a ella
    // solo se desplaza a secciones informativas (ej. #faq); pedido/formulario abre el checkout
    const isOrder =
      /pedido|order|comprar|checkout|form|compra/i.test(id) ||
      !!dest?.matches("form[data-dcanp-form]") ||
      !!dest?.querySelector("form[data-dcanp-form]");
    if (dest && !isOrder) {
      dest.scrollIntoView({ behavior: "smooth", block: "start" });
      return false;
    }
  }
  openCheckout();
  return true;
};

/* ───────────── Tema (colores) tomado del HTML pegado ───────────── */

export type HtmlTheme = {
  primary?: string; // color sólido de marca (encabezados, precio, anuncio)
  buy?: string; // fondo de los botones de compra (puede ser degradado)
  buyText?: string;
  buySolid?: string; // primer color sólido del botón
  font?: string;
};

const COLOR_RE = /#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b|rgba?\([^)]+\)|hsla?\([^)]+\)/gi;

const toRgb = (c: string): [number, number, number, number] | null => {
  if (typeof document === "undefined") return null;
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#010203";
  ctx.fillStyle = c;
  const v = String(ctx.fillStyle);
  if (v === "#010203" && !/^#010203$/i.test(c)) return null;
  const hex = v.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  }
  const m = v.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const [r, g, b, a = "1"] = m[1].split(",").map((x) => x.trim());
    return [Number(r), Number(g), Number(b), Number(a)];
  }
  return null;
};

const isNeutral = (c: string) => {
  const rgb = toRgb(c);
  if (!rgb) return true;
  const [r, g, b, a] = rgb;
  if (a < 0.5) return true;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  // blanco / casi blanco / gris claro
  return min > 225 || (max - min < 12 && max > 150);
};

const firstColor = (value: string, allowDark = true) =>
  (value.match(COLOR_RE) || []).find((c) => !isNeutral(c) && (allowDark || !isDarkColor(c)));

export const isDarkColor = (c: string) => {
  const rgb = toRgb(c);
  if (!rgb) return false;
  const [r, g, b] = rgb;
  return 0.299 * r + 0.587 * g + 0.114 * b < 140;
};

const bgOf = (style: CSSStyleDeclaration) => {
  const img = style.getPropertyValue("background-image");
  if (img && /gradient/i.test(img)) return img;
  return style.getPropertyValue("background-color") || style.getPropertyValue("background") || "";
};

export const extractHtmlTheme = (html: string): HtmlTheme => {
  if (!html || typeof window === "undefined") return {};
  const css = Array.from(new DOMParser().parseFromString(html, "text/html").querySelectorAll("style"))
    .map((s) => s.textContent || "")
    .join("\n");
  if (!css.trim()) return {};
  let rules: CSSStyleRule[] = [];
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css.replace(/@import[^;]+;/gi, ""));
    rules = Array.from(sheet.cssRules).filter((r): r is CSSStyleRule => r instanceof CSSStyleRule);
  } catch {
    return {};
  }

  const theme: HtmlTheme = {};
  for (const r of rules) {
    const sel = r.selectorText.toLowerCase();
    if (!theme.font && /(^|,|\s)(html|body|:root)\b/.test(sel)) {
      const f = r.style.getPropertyValue("font-family");
      if (f) theme.font = f;
    }
    if (!theme.buy && /(btn|button|cta|comprar|buy|boton|pedido)/.test(sel) && !/:hover|:focus|:active/.test(sel)) {
      const bg = bgOf(r.style);
      const solid = bg ? firstColor(bg) : undefined;
      if (bg && solid) {
        theme.buy = /gradient/i.test(bg) ? bg : solid;
        theme.buySolid = solid;
        const txt = r.style.getPropertyValue("color");
        if (txt) theme.buyText = txt;
      }
    }
  }
  // color de marca: fondos de encabezado / hero / secciones oscuras / footer
  const brandSel = /(header|hero|nav|banner|dark|order|offer|footer|top|main-bg|primary)/;
  for (const r of rules) {
    if (theme.primary) break;
    if (!brandSel.test(r.selectorText.toLowerCase())) continue;
    const c = firstColor(bgOf(r.style) || "");
    if (c) theme.primary = c;
  }
  // si no, el color de títulos / acentos
  if (!theme.primary) {
    for (const r of rules) {
      const c = firstColor(r.style.getPropertyValue("color") || "");
      if (c && /(h1|h2|span|accent|title|price|precio)/.test(r.selectorText.toLowerCase())) {
        theme.primary = c;
        break;
      }
    }
  }
  if (!theme.primary && theme.buySolid) theme.primary = theme.buySolid;
  if (theme.buy && !theme.buyText) theme.buyText = theme.buySolid && isDarkColor(theme.buySolid) ? "#ffffff" : "#111111";
  return theme;
};

/** Tema del primer bloque HTML de la landing (si el dueño no lo desactivó). */
export const landingHtmlTheme = (config: any): HtmlTheme | null => {
  if (!config || config.htmlTheme === false) return null;
  const block = (config.contentBlocks || []).find(
    (b: any) => b?.type === "custom_html" && b.enabled !== false && typeof b.html === "string" && /<style/i.test(b.html),
  );
  if (!block) return null;
  const t = extractHtmlTheme(block.html);
  return t.primary || t.buy ? t : null;
};

/** Devuelve la config con los colores del HTML aplicados. */
export const applyHtmlTheme = <T extends Record<string, any>>(config: T, theme: HtmlTheme | null): T => {
  if (!config || !theme) return config;
  return {
    ...config,
    primaryColor: theme.primary || config.primaryColor,
    buttonColor: theme.buy || config.buttonColor,
    mainButtonTextColor: theme.buyText || config.mainButtonTextColor,
    mainButtonBorderColor: theme.buySolid || theme.primary || config.mainButtonBorderColor,
  };
};

/** CSS extra para que checkout, footer y botones de bloque usen el tema. */
export const htmlThemeCss = (theme: HtmlTheme | null, root: string) => {
  if (!theme) return "";
  const buy = theme.buy || theme.primary || "";
  const txt = theme.buyText || "#fff";
  const primary = theme.primary || theme.buySolid || "#111";
  return `${theme.font ? `${root}{font-family:${theme.font}}` : ""}
${root} .sky-submit{background:${buy}!important;color:${txt}!important;border-color:${primary}!important}
${root} .sky-block-buy{background:${buy}!important;color:${txt}!important;border-color:${theme.buySolid || primary}!important}
${root} .sky-card button{background:${buy};color:${txt}}
${root} .sky-footer{background:${primary}}
${root} .sky-checkout{border-color:${primary}}
${root} .sky-thumb.active{outline-color:${primary}}
${root} .sky-offer-card.active,${root} .sky-offer-card:hover{border-color:${primary}}
`;
};
