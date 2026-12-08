import { useEffect, useMemo, useRef } from "react";
import { handleCustomHtmlClick, handleCustomHtmlSubmit, prepareCustomHtml, type CustomHtmlPrefill } from "@/lib/customHtml";

type Props = {
  id: string;
  html: string;
  width?: "normal" | "wide" | "full" | string;
  images?: string[];
  buyLabel?: string;
  mobile?: boolean;
  onBuy: (prefill?: CustomHtmlPrefill) => void;
  className?: string;
  /** Mejora el formulario pegado: ciudades de la tienda y total a pagar. */
  formEnhance?: FormEnhance;
};

export type FormEnhance = {
  locations: { department: string; cities: string[] }[];
  unitPriceGs: number;
  offers?: { quantity: number; priceGs: number }[];
  shippingGs?: number;
  shippingLabel?: string;
};

const nf = (n: number) => new Intl.NumberFormat("es-PY").format(Math.round(Number(n || 0)));
const plain = (v: string) => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

const fieldText = (el: Element, form: Element) => {
  const id = el.getAttribute("id");
  const label = id ? form.querySelector(`label[for="${CSS.escape(id)}"]`)?.textContent : el.closest("label")?.textContent || el.parentElement?.querySelector("label")?.textContent;
  return plain([el.getAttribute("name"), id, label, el.getAttribute("placeholder")].filter(Boolean).join(" "));
};

const enhanceForm = (form: HTMLFormElement, opts: FormEnhance, key: string) => {
  if (form.dataset.dcanpEnhanced === key) return;
  form.dataset.dcanpEnhanced = key;
  form.querySelectorAll(".dcanp-form-total, [data-dcanp-dep]").forEach((n) => n.remove());
  const fields = Array.from(form.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select"));

  // 1) Ciudad → lista de ciudades de la tienda (por departamento)
  if (opts.locations.length) {
    const cityEl =
      form.querySelector<HTMLSelectElement>("[data-dcanp-city]") ||
      fields.find((f) => /ciudad|city|localidad|distrito/.test(fieldText(f, form)));
    if (cityEl) {
      const sel = document.createElement("select");
      sel.dataset.dcanpCity = "1";
      sel.name = cityEl.getAttribute("name") || "ciudad";
      sel.className = cityEl.className;
      if (cityEl.id) sel.id = cityEl.id;
      if ((cityEl as HTMLInputElement).required) sel.required = true;
      const first = document.createElement("option");
      first.value = "";
      first.textContent = "Seleccioná tu ciudad";
      sel.appendChild(first);
      for (const dep of opts.locations) {
        const group = document.createElement("optgroup");
        group.label = dep.department;
        for (const c of dep.cities) {
          const o = document.createElement("option");
          o.value = c;
          o.textContent = c;
          o.dataset.dep = dep.department;
          group.appendChild(o);
        }
        sel.appendChild(group);
      }
      const dep = document.createElement("input");
      dep.type = "hidden";
      dep.name = "departamento";
      dep.dataset.dcanpDep = "1";
      sel.addEventListener("change", () => {
        dep.value = sel.selectedOptions[0]?.dataset.dep || "";
      });
      cityEl.replaceWith(sel);
      sel.after(dep);
    }
  }

  // 2) Total a pagar (se actualiza con la cantidad)
  if (opts.unitPriceGs > 0) {
    const qtyEl = fields.find((f) => /cant|qty|quantity|unidad/.test(fieldText(f, form)));
    const box = document.createElement("div");
    box.className = "dcanp-form-total";
    box.setAttribute(
      "style",
      "grid-column:1/-1;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:6px 12px;padding:14px 16px;border-radius:12px;background:#f1f7fc;border:2px dashed #cbd5e1;color:#14233b;margin:4px 0",
    );
    const calc = () => {
      const q = Math.max(1, Number(String(qtyEl?.value || "1").replace(/\D/g, "")) || 1);
      const offer = opts.offers?.find((o) => Number(o.quantity) === q && Number(o.priceGs) > 0);
      const products = offer ? Number(offer.priceGs) : opts.unitPriceGs * q;
      const ship = Number(opts.shippingGs || 0);
      box.innerHTML = "";
      const left = document.createElement("div");
      left.setAttribute("style", "font-size:13px;line-height:1.4");
      left.textContent = `${q} unidad${q > 1 ? "es" : ""} × Gs. ${nf(products / q)}`;
      if (ship > 0) {
        const s = document.createElement("div");
        s.textContent = `${opts.shippingLabel || "Envío"}: Gs. ${nf(ship)}`;
        left.appendChild(s);
      }
      const right = document.createElement("div");
      right.setAttribute("style", "font-size:20px;font-weight:900");
      right.textContent = `Total a pagar: Gs. ${nf(products + ship)}`;
      box.append(left, right);
    };
    if (qtyEl) {
      qtyEl.onchange = calc;
      qtyEl.oninput = calc;
    }
    calc();
    const submit = form.querySelector('button[type="submit"], input[type="submit"]');
    if (submit) submit.before(box);
    else form.appendChild(box);
  }
};

export function CustomHtmlBlock({ id, html, width, images, buyLabel, mobile, onBuy, className, formEnhance }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const imagesKey = (images || []).join("|");
  const prepared = useMemo(
    () => prepareCustomHtml(html, { scopeId: id, images, buyLabel }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [html, id, imagesKey, buyLabel],
  );

  const enhanceKey = formEnhance ? JSON.stringify(formEnhance) : "";
  useEffect(() => {
    if (!formEnhance || !ref.current) return;
    ref.current.querySelectorAll<HTMLFormElement>("form[data-dcanp-form]").forEach((f) => enhanceForm(f, formEnhance, enhanceKey));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prepared.html, enhanceKey]);

  if (!prepared.html.trim()) return null;

  // una página completa pegada se muestra a todo el ancho
  const full = prepared.fullDocument || width === "full";
  const maxWidth = full ? "100%" : width === "wide" ? 1040 : 760;

  return (
    <section
      className={className}
      style={{
        width: full ? "100%" : mobile ? "calc(100% - 28px)" : "100%",
        maxWidth,
        margin: full ? "0 auto" : "20px auto",
        padding: 0,
        overflow: "clip",
      }}
    >
      {prepared.css && <style>{prepared.css}</style>}
      <div
        ref={ref}
        className={prepared.scopeClass}
        onClick={(e) => handleCustomHtmlClick(e, ref.current, () => onBuy())}
        onSubmit={(e) => handleCustomHtmlSubmit(e, ref.current, onBuy)}
        onKeyDown={(e) => {
          const t = e.target as HTMLElement;
          if (t.closest("form")) return;
          if (e.key === "Enter" || e.key === " ") handleCustomHtmlClick(e, ref.current, () => onBuy());
        }}
        dangerouslySetInnerHTML={{ __html: prepared.html }}
      />
    </section>
  );
}
