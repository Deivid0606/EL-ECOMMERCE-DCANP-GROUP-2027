import { useMemo, useRef } from "react";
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
};

export function CustomHtmlBlock({ id, html, width, images, buyLabel, mobile, onBuy, className }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const imagesKey = (images || []).join("|");
  const prepared = useMemo(
    () => prepareCustomHtml(html, { scopeId: id, images, buyLabel }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [html, id, imagesKey, buyLabel],
  );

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
