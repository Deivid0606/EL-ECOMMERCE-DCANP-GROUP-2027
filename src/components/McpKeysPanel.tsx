import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { toast } from 'sonner';

// 🤖 Conectar con Claude / ChatGPT (MCP): cada usuario genera su clave y la pega como «conector».
// La URL lleva la clave; quien la tenga puede actuar con TUS permisos, por eso se muestra una sola vez.
const MCP_BASE = 'https://www.el-ecommercedcanpgroup.com/mcp';
const MCP_PUBLIC = MCP_BASE;

// Cada rol tiene su propio MCP (herramientas distintas según lo que puede hacer en la app).
const EXAMPLES: Record<string, string> = {
  DELIVERY:
    '«¿cómo va mi día?», «¿qué ciudades tienen pedidos para retirar?», «pasame la guía del 0981123456», «tomá el pedido VENTA105000», «marcá entregado el VENTA105000» o mandale la FOTO de la guía.',
  PROVEEDOR:
    '«¿cuánto vendí hoy de mis productos?», «¿qué producto se vende más esta semana?», «¿cómo van los deliverys?», «pasame la guía del VENTA105000» o «creá una landing del producto X».',
  VENDEDOR: '«¿cuánto vendí hoy?», «cargá un pedido para Juan Pérez en Lambaré…», «¿qué productos tienen stock?» o «creá una landing del producto X».',
  ADMIN: '«¿cuánto vendimos hoy?», «¿cómo van los deliverys?», «cargá un pedido…», «creá una landing del producto X» o «pasame la guía del 0981123456».',
  DESPACHANTE: '«¿cuántos pedidos hay hoy?», «pasame la guía del VENTA105000» o «¿cómo van los deliverys?».',
};

type KeyRow = { id: string; label: string | null; key_hint: string | null; created_at: string; last_used_at: string | null; revoked_at: string | null };

const fmt = (v: string | null) => (v ? new Date(v).toLocaleString('es-PY', { dateStyle: 'short', timeStyle: 'short' }) : '—');

export default function McpKeysPanel() {
  const { profile } = useAuth();
  const [keys, setKeys] = useState<KeyRow[]>([]);
  const [label, setLabel] = useState('Claude / ChatGPT');
  const [busy, setBusy] = useState(false);
  const [newUrl, setNewUrl] = useState('');
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    const { data } = await (supabase as any)
      .from('mcp_api_keys')
      .select('id,label,key_hint,created_at,last_used_at,revoked_at')
      .is('revoked_at', null)
      .order('created_at', { ascending: false });
    setKeys((data as KeyRow[]) || []);
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const create = async () => {
    setBusy(true);
    try {
      const { data, error } = await (supabase as any).rpc('create_mcp_key', { p_label: label.trim() || 'Claude' });
      if (error) throw error;
      const key = (data as any)?.key;
      if (!key) throw new Error('No se recibió la clave');
      setNewUrl(`${MCP_BASE}?key=${key}`);
      toast.success('Clave creada. Copiá el link ahora: no se vuelve a mostrar.');
      void load();
    } catch (e: any) {
      toast.error(e?.message || 'No se pudo crear la clave');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    if (!confirm('¿Desconectar esta clave? La IA conectada dejará de tener acceso con ella.')) return;
    const { error } = await (supabase as any).rpc('revoke_mcp_key', { p_id: id });
    if (error) return toast.error(error.message);
    toast.success('Clave revocada');
    void load();
  };

  const copyText = async (t: string) => {
    try {
      await navigator.clipboard.writeText(t);
      toast.success('Copiado');
    } catch {
      toast.message('Mantené presionado para copiar');
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(newUrl);
      toast.success('Link copiado');
    } catch {
      toast.message('Mantené presionado el link para copiarlo');
    }
  };

  if (!profile) return null;

  return (
    <div className="app-card !p-4 mt-4">
      <button className="w-full flex items-center justify-between text-left" onClick={() => setOpen((v) => !v)}>
        <div>
          <div className="font-extrabold">🤖 Conectar con Claude o ChatGPT (IA)</div>
          <div className="text-xs text-muted-foreground">Cargá pedidos, creá landings y consultá ventas y entregas hablando con Claude o ChatGPT.</div>
        </div>
        <span className="chip text-[10px]">{open ? 'Cerrar' : 'Abrir'}</span>
      </button>

      {open && (
        <div className="mt-3 space-y-3 text-sm">
          <div className="rounded-xl border border-violet-500/40 bg-violet-500/10 p-2 space-y-1">
            <div className="text-xs font-bold">URL del conector (para todos):</div>
            <div className="flex gap-2 items-center">
              <code className="flex-1 text-[12px] font-mono break-all">{MCP_PUBLIC}</code>
              <button className="nav-btn !py-1 !px-2" onClick={() => copyText(MCP_PUBLIC)}>📋</button>
            </div>
          </div>
          <ol className="list-decimal pl-5 text-xs space-y-1 text-muted-foreground">
            <li>
              <b>Claude</b> (claude.ai o la app): <b>Configuración › Conectores › Agregar conector personalizado</b>. Nombre <b>DCANP</b>, URL la de arriba ›{' '}
              <b>Agregar</b> › <b>Conectar</b>.
            </li>
            <li>
              <b>ChatGPT</b> (chatgpt.com, en la compu): <b>Configuración › Aplicaciones y conectores › Configuración avanzada</b> › activá <b>Modo desarrollador</b> ›{' '}
              <b>Crear</b>. Nombre <b>DCANP</b>, URL la de arriba, autenticación <b>OAuth</b>, marcá «Confío» › <b>Crear</b>.
            </li>
            <li>Se abre esta app: tocá <b>✅ Autorizar</b> y listo. La IA queda conectada con tu usuario y tu rol.</li>
            <li>
              Pedile por ejemplo:{' '}
              {EXAMPLES[String(profile?.role || '').toUpperCase()] || EXAMPLES.VENDEDOR}
            </li>
          </ol>
          <div className="text-[11px] text-muted-foreground">
            ¿Tu IA no tiene botón «Conectar»? Usá un link con clave (abajo) y elegí «Sin autenticación».
          </div>
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
            🔐 El link funciona con <b>tus permisos</b>. No lo compartas; si se filtra, revocalo abajo.
          </div>

          <div className="flex gap-2">
            <input className="app-input flex-1" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Nombre (ej. ChatGPT)" maxLength={60} />
            <button className="nav-btn active whitespace-nowrap" onClick={create} disabled={busy}>
              {busy ? 'Generando…' : '🔑 Link con clave'}
            </button>
          </div>

          {newUrl && (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-2 space-y-2">
              <div className="text-xs font-bold text-emerald-300">✅ Tu link de conector (copialo ahora):</div>
              <textarea className="app-input w-full text-[11px] font-mono" rows={3} readOnly value={newUrl} onFocus={(e) => e.currentTarget.select()} />
              <div className="flex gap-2">
                <button className="nav-btn active" onClick={copy}>📋 Copiar</button>
                <button className="nav-btn" onClick={() => setNewUrl('')}>Listo</button>
              </div>
            </div>
          )}

          <div>
            <div className="font-bold text-xs mb-1">Conexiones activas</div>
            {keys.length === 0 ? (
              <div className="text-xs text-muted-foreground">No tenés conexiones activas.</div>
            ) : (
              <div className="space-y-1.5">
                {keys.map((k) => (
                  <div key={k.id} className="flex items-center justify-between gap-2 rounded-lg border border-border p-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-bold truncate">{k.label || 'Claude'} <span className="font-mono text-muted-foreground">…{k.key_hint}</span></div>
                      <div className="text-muted-foreground">Creada {fmt(k.created_at)} · Último uso {fmt(k.last_used_at)}</div>
                    </div>
                    <button className="nav-btn !py-1 !px-2 text-red-300" onClick={() => revoke(k.id)}>Revocar</button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
