import { useEffect, useState } from 'react';

/**
 * 📷 Elegir foto para un reporte: «Sacar foto» abre la cámara directo;
 * «Galería» permite elegir una captura (llamadas, chat de WhatsApp).
 */
export default function PhotoPicker({ file, onFile }: { file: File | null; onFile: (f: File | null) => void }) {
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!file) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0] || null;
    e.currentTarget.value = '';
    if (f) onFile(f);
  };
  return (
    <div>
      <div className="grid grid-cols-2 gap-2">
        <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-sky-500 to-blue-600 px-3 py-3 text-sm font-black text-white shadow-md">
          📷 Sacar foto
          <input type="file" accept="image/*" capture="environment" className="hidden" onChange={pick} />
        </label>
        <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3 py-3 text-sm font-bold">
          🖼️ Galería
          <input type="file" accept="image/*" className="hidden" onChange={pick} />
        </label>
      </div>
      {preview && (
        <div className="mt-2 flex items-start gap-2">
          <img src={preview} alt="Foto del reporte" className="max-h-32 rounded-lg border border-white/10" />
          <button type="button" className="rounded-lg bg-white/10 px-2 py-1 text-xs" onClick={() => onFile(null)}>
            ✕ Quitar
          </button>
        </div>
      )}
    </div>
  );
}
