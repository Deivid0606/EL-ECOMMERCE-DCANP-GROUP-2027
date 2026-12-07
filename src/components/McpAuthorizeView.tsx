import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';

// 🔐 Pantalla de «Autorizar» para conectar Claude / ChatGPT (OAuth del MCP).
// La IA abre /mcp/authorize → la función redirige acá → el usuario autoriza → volvemos a la IA con el código.
const decodeName = (clientId: string) => {
  try {
    const part = clientId.split('.')[1] || '';
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes).trim();
  } catch {
    return '';
  }
};

const ROLE_TEXT: Record<string, string> = {
  ADMIN: 'ver y gestionar todo el sistema',
  PROVEEDOR: 'ver tus ventas, stock y pedidos, cambiar estados, cargar pedidos y crear landings',
  VENDEDOR: 'ver tus ventas y pedidos, cargar pedidos y crear landings',
  DELIVERY: 'ver tu ruta y tus guías, tomar pedidos y reportar estados',
  DESPACHANTE: 'consultar pedidos, guías y entregas',
};

export default function McpAuthorizeView() {
  const [params] = useSearchParams();
  const { profile } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const clientId = params.get('client_id') || '';
  const redirectUri = params.get('redirect_uri') || '';
  const state = params.get('state');
  const challenge = params.get('code_challenge') || '';
  const method = (params.get('code_challenge_method') || 'S256').toUpperCase();
  const responseType = params.get('response_type') || 'code';

  const host = useMemo(() => {
    try {
      return new URL(redirectUri).host;
    } catch {
      return '';
    }
  }, [redirectUri]);
  const appName = decodeName(clientId) || (/chatgpt|openai/i.test(host) ? 'ChatGPT' : /claude|anthropic/i.test(host) ? 'Claude' : 'Una IA');

  const problem =
    !redirectUri || !host
      ? 'Falta la dirección de regreso (redirect_uri).'
      : responseType !== 'code'
        ? 'Tipo de respuesta no soportado.'
        : !challenge || method !== 'S256'
          ? 'Falta la protección PKCE (S256).'
          : '';

  const back = (extra: Record<string, string>) => {
    const u = new URL(redirectUri);
    Object.entries(extra).forEach(([k, v]) => u.searchParams.set(k, v));
    if (state) u.searchParams.set('state', state);
    window.location.href = u.toString();
  };

  const authorize = async () => {
    setBusy(true);
    setError('');
    try {
      const { data, error: e } = await (supabase as any).rpc('mcp_oauth_create_code', {
        p_client_id: clientId,
        p_client_name: appName,
        p_redirect_uri: redirectUri,
        p_code_challenge: challenge,
      });
      if (e) throw e;
      back({ code: String(data) });
    } catch (e: any) {
      setError(e?.message || 'No se pudo autorizar');
      setBusy(false);
    }
  };

  const role = String(profile?.role || '').toUpperCase();

  return (
    <div className="mx-auto max-w-md p-4">
      <div className="app-card !p-5 text-center space-y-3">
        <div className="text-4xl">🤖🔗</div>
        <h2 className="text-lg font-extrabold">Conectar {appName} con DCANP</h2>
        {problem ? (
          <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm">⚠️ {problem} Volvé a intentar desde {appName}.</div>
        ) : (
          <>
            <p className="text-sm">
              <b>{appName}</b> quiere acceder a tu cuenta como <b>{profile?.name || profile?.email}</b>
              {role ? <span className="chip text-[10px] ml-1">{role}</span> : null}.
            </p>
            <p className="text-xs text-muted-foreground">Podrá {ROLE_TEXT[role] || 'usar tu cuenta'}, siempre con tus mismos permisos de la app.</p>
            <p className="text-[11px] text-muted-foreground">Vas a volver a: {host}</p>
            {error && <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-2 text-xs">⚠️ {error}</div>}
            <div className="flex gap-2 justify-center pt-1">
              <button className="nav-btn" disabled={busy} onClick={() => back({ error: 'access_denied' })}>
                Cancelar
              </button>
              <button className="nav-btn active" disabled={busy} onClick={authorize}>
                {busy ? 'Conectando…' : '✅ Autorizar'}
              </button>
            </div>
            <p className="text-[11px] text-muted-foreground">Podés desconectarlo cuando quieras en Perfil › Conectar con Claude o ChatGPT.</p>
          </>
        )}
      </div>
    </div>
  );
}
