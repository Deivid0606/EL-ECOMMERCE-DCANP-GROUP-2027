-- 🔐 OAuth para el MCP (Claude / ChatGPT): el usuario autoriza desde la app y la IA recibe
-- su propia clave (mcp_api_keys) como access token. Códigos de un solo uso, 10 min, PKCE S256.
create table if not exists public.mcp_oauth_codes (
  code_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  client_id text not null,
  client_name text,
  redirect_uri text not null,
  code_challenge text not null,
  created_at timestamptz not null default now(),
  used_at timestamptz
);
alter table public.mcp_oauth_codes enable row level security;
revoke all on public.mcp_oauth_codes from anon, authenticated;

-- Llamada desde la app (usuario logueado) al tocar «Autorizar».
create or replace function public.mcp_oauth_create_code(p_client_id text, p_client_name text, p_redirect_uri text, p_code_challenge text)
returns text
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_code text;
begin
  if auth.uid() is null then raise exception 'Iniciá sesión'; end if;
  if not exists (select 1 from public.user_roles ur where ur.user_id = auth.uid() and coalesce(ur.approved, false)) then
    raise exception 'Tu cuenta no está aprobada';
  end if;
  if coalesce(p_redirect_uri, '') !~* '^(https://[^/\s]+|http://(localhost|127\.0\.0\.1)(:[0-9]+)?)(/|$)' then
    raise exception 'redirect_uri inválido';
  end if;
  if coalesce(p_code_challenge, '') !~ '^[A-Za-z0-9_-]{43,128}$' then
    raise exception 'Falta PKCE (code_challenge)';
  end if;
  delete from public.mcp_oauth_codes where created_at < now() - interval '1 day';
  v_code := encode(gen_random_bytes(32), 'hex');
  insert into public.mcp_oauth_codes (code_hash, user_id, client_id, client_name, redirect_uri, code_challenge)
  values (encode(digest(v_code, 'sha256'), 'hex'), auth.uid(), left(coalesce(p_client_id, ''), 200),
          left(nullif(trim(coalesce(p_client_name, '')), ''), 60), p_redirect_uri, p_code_challenge);
  return v_code;
end $$;
revoke all on function public.mcp_oauth_create_code(text, text, text, text) from public, anon;
grant execute on function public.mcp_oauth_create_code(text, text, text, text) to authenticated;

-- Canje del código por el token (lo llama sólo el servidor MCP con la conexión de servicio).
create or replace function public.mcp_oauth_exchange(p_code text, p_verifier text, p_redirect_uri text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  c public.mcp_oauth_codes;
  v_key text;
begin
  select * into c from public.mcp_oauth_codes
  where code_hash = encode(digest(coalesce(p_code, ''), 'sha256'), 'hex') for update;
  if c.code_hash is null or c.used_at is not null or c.created_at < now() - interval '10 minutes' then
    return jsonb_build_object('error', 'invalid_grant', 'error_description', 'Código inválido o vencido');
  end if;
  if coalesce(p_redirect_uri, c.redirect_uri) <> c.redirect_uri then
    return jsonb_build_object('error', 'invalid_grant', 'error_description', 'redirect_uri no coincide');
  end if;
  if translate(rtrim(encode(digest(coalesce(p_verifier, ''), 'sha256'), 'base64'), '='), '+/', '-_') <> c.code_challenge then
    return jsonb_build_object('error', 'invalid_grant', 'error_description', 'PKCE inválido');
  end if;
  update public.mcp_oauth_codes set used_at = now() where code_hash = c.code_hash;
  v_key := 'dcanp_' || encode(gen_random_bytes(24), 'hex');
  insert into public.mcp_api_keys (user_id, label, key_hash, key_hint)
  values (c.user_id, coalesce(c.client_name, 'IA') || ' (OAuth)', encode(digest(v_key, 'sha256'), 'hex'), right(v_key, 4));
  return jsonb_build_object('access_token', v_key, 'token_type', 'Bearer', 'scope', 'dcanp');
end $$;
revoke all on function public.mcp_oauth_exchange(text, text, text) from public, anon, authenticated;
