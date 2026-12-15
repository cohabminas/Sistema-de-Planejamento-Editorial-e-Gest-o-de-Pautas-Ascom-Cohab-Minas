-- =============================================================================
-- PLANEJAMENTO EDITORIAL • ASCOM COHAB MINAS
-- Schema Supabase com segurança em profundidade:
--   • Row Level Security (RLS) em TODAS as tabelas
--   • Papéis no servidor: admin | editor | leitor (nunca definidos pelo navegador)
--   • Administrador só exerce poderes de admin com MFA (aal2)
--   • Auditoria gerada por triggers no banco (não pode ser forjada pelo cliente)
--   • Log imutável (sem UPDATE/DELETE para ninguém via API)
--   • Validações de tamanho/valores com CHECK constraints
--
-- Como usar: Supabase → SQL Editor → New query → cole TODO este arquivo → Run.
-- O script pode ser executado novamente com segurança (idempotente).
-- =============================================================================

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. TIPOS
-- -----------------------------------------------------------------------------
do $$ begin
  create type public.app_role as enum ('admin', 'editor', 'leitor');
exception when duplicate_object then null; end $$;

-- -----------------------------------------------------------------------------
-- 2. TABELAS
-- -----------------------------------------------------------------------------
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  nome        text not null default '' check (char_length(nome) <= 120),
  email       text not null default '',
  role        public.app_role not null default 'leitor',
  ativo       boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.pautas (
  id           uuid primary key default gen_random_uuid(),
  titulo       text not null check (char_length(btrim(titulo)) between 1 and 200),
  data         date not null,
  tipo         text not null default 'FRIA' check (tipo in ('QUENTE', 'FRIA')),
  prioridade   integer not null default 1 check (prioridade between 1 and 9999),
  status       text not null default 'A Fazer'
                 check (status in ('A Fazer', 'Produzindo', 'Aprovado', 'Publicado')),
  responsaveis text[] not null default '{}' check (cardinality(responsaveis) <= 20),
  formato      text check (formato is null or char_length(formato) <= 60),
  editoria     text not null default 'Serviços' check (char_length(editoria) <= 60),
  descricao    text check (descricao is null or char_length(descricao) <= 5000),
  created_by   uuid references auth.users(id) on delete set null,
  updated_by   uuid references auth.users(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists pautas_data_idx on public.pautas (data);
create index if not exists pautas_status_idx on public.pautas (status);
create index if not exists pautas_created_by_idx on public.pautas (created_by);
create index if not exists pautas_updated_by_idx on public.pautas (updated_by);

create table if not exists public.sugestoes (
  id          uuid primary key default gen_random_uuid(),
  titulo      text not null check (char_length(btrim(titulo)) between 1 and 200),
  tipo        text not null default 'FRIA' check (tipo in ('QUENTE', 'FRIA')),
  formato     text check (formato is null or char_length(formato) <= 60),
  editoria    text not null default 'Serviços' check (char_length(editoria) <= 60),
  descricao   text check (descricao is null or char_length(descricao) <= 2000),
  autor_id    uuid references auth.users(id) on delete set null,
  autor_nome  text,
  created_at  timestamptz not null default now()
);
create index if not exists sugestoes_autor_idx on public.sugestoes (autor_id);

create table if not exists public.editorias (
  nome        text primary key check (char_length(btrim(nome)) between 1 and 60),
  created_by  uuid references auth.users(id) on delete set null,
  created_at  timestamptz not null default now()
);
create unique index if not exists editorias_nome_lower_idx on public.editorias (lower(nome));
create index if not exists editorias_created_by_idx on public.editorias (created_by);
insert into public.editorias (nome) values ('Serviços') on conflict do nothing;

create table if not exists public.logs (
  id          bigint generated always as identity primary key,
  acao        text not null check (acao in
                ('CRIAÇÃO','EDIÇÃO','EXCLUSÃO','STATUS','HIERARQUIA','SUGESTÃO','NOTA','USUÁRIO','ACESSO')),
  detalhe     text not null check (char_length(detalhe) between 1 and 1000),
  user_id     uuid references auth.users(id) on delete set null,
  user_nome   text,
  created_at  timestamptz not null default now()
);
create index if not exists logs_created_idx on public.logs (created_at desc);
create index if not exists logs_user_idx on public.logs (user_id);

-- -----------------------------------------------------------------------------
-- 3. FUNÇÕES AUXILIARES DE AUTORIZAÇÃO
--    SECURITY DEFINER + search_path fixo (evita sequestro de search_path)
-- -----------------------------------------------------------------------------

-- Altere para "select false" SOMENTE em emergência (ex.: admin perdeu o app autenticador).
create or replace function public.mfa_required_for_admin()
returns boolean language sql immutable set search_path = public as $$ select true $$;

create or replace function public.current_app_role()
returns public.app_role
language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid() and ativo
$$;

create or replace function public.is_member()
returns boolean
language sql stable security definer set search_path = public as $$
  select public.current_app_role() is not null
$$;

create or replace function public.can_edit()
returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.current_app_role() in ('admin', 'editor'), false)
$$;

create or replace function public.is_admin()
returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.current_app_role() = 'admin', false)
     and (not public.mfa_required_for_admin()
          or coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2')
$$;

-- Registro interno de auditoria (NÃO exposto à API)
create or replace function public.log_event(p_acao text, p_detalhe text)
returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.logs (acao, detalhe, user_id, user_nome)
  values (
    p_acao,
    left(coalesce(nullif(btrim(p_detalhe), ''), '-'), 1000),
    auth.uid(),
    coalesce((select nome from public.profiles where id = auth.uid()), 'Sistema')
  );
end $$;

-- -----------------------------------------------------------------------------
-- 4. TRIGGERS
-- -----------------------------------------------------------------------------

-- 4.1 Novo usuário no Auth → perfil "leitor" DESATIVADO (papel nunca vem do cliente;
--     só um administrador libera o acesso)
create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, nome, email, role, ativo)
  values (
    new.id,
    left(coalesce(nullif(btrim(new.raw_user_meta_data ->> 'nome'), ''), split_part(coalesce(new.email, ''), '@', 1)), 120),
    coalesce(new.email, ''),
    'leitor',
    false
  )
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 4.2 Proteção de perfil: só admin (com MFA) muda papel/status; ninguém muda o próprio
create or replace function public.protect_profile()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- service_role (Edge Function) e SQL Editor (sem JWT) passam
  if coalesce(auth.role(), '') <> 'authenticated' then
    new.updated_at := now();
    return new;
  end if;

  if new.id <> old.id or new.email <> old.email or new.created_at <> old.created_at then
    raise exception 'Campo protegido do perfil.' using errcode = '42501';
  end if;

  if new.role <> old.role or new.ativo <> old.ativo then
    if not public.is_admin() then
      raise exception 'Apenas administradores (com verificação em duas etapas) podem alterar papel ou status.'
        using errcode = '42501';
    end if;
    if old.id = auth.uid() then
      raise exception 'Você não pode alterar o seu próprio papel ou status.' using errcode = '42501';
    end if;
  end if;

  new.nome := left(btrim(new.nome), 120);
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists profiles_protect on public.profiles;
create trigger profiles_protect
  before update on public.profiles
  for each row execute function public.protect_profile();

create or replace function public.audit_profiles()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') <> 'authenticated' then return new; end if;
  if new.role <> old.role then
    perform public.log_event('USUÁRIO', format('Papel de "%s" alterado de "%s" para "%s".', new.nome, old.role, new.role));
  end if;
  if new.ativo <> old.ativo then
    perform public.log_event('USUÁRIO', format('Acesso de "%s" %s.', new.nome, case when new.ativo then 'reativado' else 'desativado' end));
  end if;
  return new;
end $$;

drop trigger if exists profiles_audit on public.profiles;
create trigger profiles_audit
  after update on public.profiles
  for each row execute function public.audit_profiles();

-- 4.3 Pautas: carimbo de autoria pelo servidor
create or replace function public.stamp_pautas()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.titulo := btrim(new.titulo);
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    new.created_at := now();
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  new.updated_by := auth.uid();
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists pautas_stamp on public.pautas;
create trigger pautas_stamp
  before insert or update on public.pautas
  for each row execute function public.stamp_pautas();

-- 4.4 Pautas: auditoria automática
create or replace function public.audit_pautas()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform public.log_event('CRIAÇÃO', format('Nova pauta criada: "%s" (%s).', new.titulo, to_char(new.data, 'DD/MM/YYYY')));
  elsif tg_op = 'UPDATE' then
    if new.status is distinct from old.status then
      perform public.log_event('STATUS', format('Status de "%s" alterado de "%s" para "%s".', new.titulo, old.status, new.status));
    end if;
    if (new.titulo, new.data, new.tipo, new.responsaveis, new.formato, new.editoria, new.descricao)
       is distinct from
       (old.titulo, old.data, old.tipo, old.responsaveis, old.formato, old.editoria, old.descricao) then
      perform public.log_event('EDIÇÃO', format('Pauta "%s" atualizada.', new.titulo));
    end if;
  elsif tg_op = 'DELETE' then
    perform public.log_event('EXCLUSÃO', format('Pauta excluída: "%s".', old.titulo));
  end if;
  return coalesce(new, old);
end $$;

drop trigger if exists pautas_audit on public.pautas;
create trigger pautas_audit
  after insert or update or delete on public.pautas
  for each row execute function public.audit_pautas();

-- 4.5 Sugestões: autoria + auditoria
create or replace function public.stamp_sugestoes()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.titulo := btrim(new.titulo);
  new.autor_id := auth.uid();
  new.autor_nome := coalesce((select nome from public.profiles where id = auth.uid()), 'Equipe Ascom');
  new.created_at := now();
  return new;
end $$;

drop trigger if exists sugestoes_stamp on public.sugestoes;
create trigger sugestoes_stamp
  before insert on public.sugestoes
  for each row execute function public.stamp_sugestoes();

create or replace function public.audit_sugestoes()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform public.log_event('SUGESTÃO', format('Nova sugestão adicionada: "%s".', new.titulo));
  elsif tg_op = 'DELETE' then
    perform public.log_event('SUGESTÃO', format('Sugestão removida ou agendada: "%s".', old.titulo));
  end if;
  return coalesce(new, old);
end $$;

drop trigger if exists sugestoes_audit on public.sugestoes;
create trigger sugestoes_audit
  after insert or delete on public.sugestoes
  for each row execute function public.audit_sugestoes();

-- 4.6 Editorias: autoria
create or replace function public.stamp_editorias()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.nome := btrim(new.nome);
  new.created_by := auth.uid();
  new.created_at := now();
  return new;
end $$;

drop trigger if exists editorias_stamp on public.editorias;
create trigger editorias_stamp
  before insert on public.editorias
  for each row execute function public.stamp_editorias();

-- 4.7 Logs: usuário logado não pode se passar por outro
create or replace function public.stamp_logs()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') = 'authenticated' then
    new.user_id := auth.uid();
    new.user_nome := coalesce((select nome from public.profiles where id = auth.uid()), 'Sistema');
    new.created_at := now();
  end if;
  new.detalhe := left(btrim(new.detalhe), 1000);
  return new;
end $$;

drop trigger if exists logs_stamp on public.logs;
create trigger logs_stamp
  before insert on public.logs
  for each row execute function public.stamp_logs();

-- -----------------------------------------------------------------------------
-- 5. RPCs (funções chamadas pelo app)
-- -----------------------------------------------------------------------------
create or replace function public.reordenar_prioridades(p_ids uuid[], p_motivo text default null)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.can_edit() then
    raise exception 'Sem permissão para reordenar prioridades.' using errcode = '42501';
  end if;
  if cardinality(p_ids) > 2000 then
    raise exception 'Lista muito grande.';
  end if;

  update public.pautas p
     set prioridade = x.ord
    from unnest(p_ids) with ordinality as x(id, ord)
   where p.id = x.id
     and p.status <> 'Publicado'
     and p.prioridade is distinct from x.ord::int;

  if p_motivo is not null and btrim(p_motivo) <> '' then
    perform public.log_event('HIERARQUIA', left(p_motivo, 300));
  end if;
end $$;

create or replace function public.registrar_acesso()
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member() then return; end if;
  perform public.log_event('ACESSO', 'Login realizado no sistema.');
end $$;

-- -----------------------------------------------------------------------------
-- 6. PERMISSÕES (menor privilégio)
-- -----------------------------------------------------------------------------
revoke all on public.profiles, public.pautas, public.sugestoes, public.editorias, public.logs from anon;
revoke all on public.profiles, public.pautas, public.sugestoes, public.editorias, public.logs from authenticated;

grant select, update            on public.profiles  to authenticated;
grant select, insert, update, delete on public.pautas to authenticated;
grant select, insert, delete    on public.sugestoes to authenticated;
grant select, insert, delete    on public.editorias to authenticated;
grant select, insert            on public.logs      to authenticated;

-- Nenhuma função interna exposta à API, exceto as necessárias
revoke execute on all functions in schema public from public, anon, authenticated;
grant  execute on function public.reordenar_prioridades(uuid[], text) to authenticated;
grant  execute on function public.registrar_acesso()                 to authenticated;
grant  execute on function public.is_admin(), public.can_edit(), public.is_member(),
                           public.current_app_role(), public.mfa_required_for_admin() to authenticated;

-- -----------------------------------------------------------------------------
-- 7. ROW LEVEL SECURITY
-- -----------------------------------------------------------------------------
alter table public.profiles  enable row level security;
alter table public.pautas    enable row level security;
alter table public.sugestoes enable row level security;
alter table public.editorias enable row level security;
alter table public.logs      enable row level security;


-- Remove políticas antigas (permite reexecutar)
do $$
declare r record;
begin
  for r in select policyname, tablename from pg_policies
           where schemaname = 'public'
             and tablename in ('profiles','pautas','sugestoes','editorias','logs')
  loop
    execute format('drop policy %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;

-- PROFILES
create policy profiles_select on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select public.is_member()));
create policy profiles_update on public.profiles for update to authenticated
  using ((id = (select auth.uid()) and (select public.is_member())) or (select public.is_admin()))
  with check ((id = (select auth.uid()) and (select public.is_member())) or (select public.is_admin()));

-- PAUTAS
create policy pautas_select on public.pautas for select to authenticated
  using ((select public.is_member()));
create policy pautas_insert on public.pautas for insert to authenticated
  with check ((select public.can_edit()));
create policy pautas_update on public.pautas for update to authenticated
  using ((select public.can_edit())) with check ((select public.can_edit()));
create policy pautas_delete on public.pautas for delete to authenticated
  using ((select public.is_admin()));

-- SUGESTÕES
create policy sugestoes_select on public.sugestoes for select to authenticated
  using ((select public.is_member()));
create policy sugestoes_insert on public.sugestoes for insert to authenticated
  with check ((select public.can_edit()));
create policy sugestoes_delete on public.sugestoes for delete to authenticated
  using ((select public.can_edit()));

-- EDITORIAS
create policy editorias_select on public.editorias for select to authenticated
  using ((select public.is_member()));
create policy editorias_insert on public.editorias for insert to authenticated
  with check ((select public.can_edit()));
create policy editorias_delete on public.editorias for delete to authenticated
  using ((select public.is_admin()));

-- LOGS (imutáveis: sem update/delete)
create policy logs_select on public.logs for select to authenticated
  using ((select public.is_member()));
create policy logs_insert_nota on public.logs for insert to authenticated
  with check ((select public.can_edit()) and acao = 'NOTA');

-- -----------------------------------------------------------------------------
-- 8. REALTIME (sincronização ao vivo entre a equipe — respeita RLS)
-- -----------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['pautas','sugestoes','editorias','logs','profiles'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
              when undefined_object then null;
    end;
  end loop;
end $$;

-- =============================================================================
-- 9. PRIMEIRO ADMINISTRADOR (rode separadamente, depois de criar o usuário
--    em Authentication → Users → Add user). Troque o e-mail:
--
--    update public.profiles set role = 'admin', ativo = true, nome = 'Seu Nome'
--    where email = 'seu.email@cohab.mg.gov.br';
-- =============================================================================
-- =============================================================================
-- 002 • Usuários ativos com papel do cadastro, dispositivos confiáveis (2FA),
--       preferência de tema e permissões da Edge Function
-- (já incluído no schema.sql; use este arquivo só em bancos criados antes)
-- =============================================================================

-- 1. Permissões para a Edge Function (service_role) -----------------------------
grant usage on schema public to service_role;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
alter default privileges in schema public grant select, insert, update, delete on tables to service_role;
alter default privileges in schema public grant usage, select on sequences to service_role;

-- 2. Preferência de tema -------------------------------------------------------
alter table public.profiles
  add column if not exists tema text check (tema in ('claro', 'escuro'));

-- 3. Novo usuário: ATIVO e com o papel definido pelo administrador -------------
--    O papel vem de raw_app_meta_data, que só o servidor (service_role) grava.
--    Cadastro público está desligado no Supabase.
alter table public.profiles alter column ativo set default true;

create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_role public.app_role := 'leitor';
begin
  if (new.raw_app_meta_data ->> 'role') in ('admin', 'editor', 'leitor') then
    v_role := (new.raw_app_meta_data ->> 'role')::public.app_role;
  end if;

  insert into public.profiles (id, nome, email, role, ativo)
  values (
    new.id,
    left(coalesce(nullif(btrim(new.raw_user_meta_data ->> 'nome'), ''), split_part(coalesce(new.email, ''), '@', 1)), 120),
    coalesce(new.email, ''),
    v_role,
    true
  )
  on conflict (id) do nothing;
  return new;
end $$;

-- 4. Dispositivos confiáveis ---------------------------------------------------
create table if not exists public.trusted_devices (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users(id) on delete cascade,
  token_hash   text not null unique,
  ua_hash      text not null,
  label        text not null default 'Dispositivo' check (char_length(label) <= 120),
  last_ip      text,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  expires_at   timestamptz not null
);
create index if not exists trusted_devices_user_idx on public.trusted_devices (user_id);

-- Sessão (login) liberada por um dispositivo confiável. Some quando a sessão termina.
create table if not exists public.trusted_sessions (
  session_id  uuid primary key,
  user_id     uuid not null references auth.users(id) on delete cascade,
  device_id   uuid not null references public.trusted_devices(id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index if not exists trusted_sessions_user_idx on public.trusted_sessions (user_id);
create index if not exists trusted_sessions_device_idx on public.trusted_sessions (device_id);

do $$ begin
  alter table public.trusted_sessions
    add constraint trusted_sessions_session_fk
    foreign key (session_id) references auth.sessions(id) on delete cascade;
exception when duplicate_object then null;
          when undefined_table then null;
end $$;

alter table public.trusted_devices  enable row level security;
alter table public.trusted_sessions enable row level security;

revoke all on public.trusted_devices, public.trusted_sessions from anon, authenticated;
grant select (id, label, last_ip, created_at, last_used_at, expires_at), delete
  on public.trusted_devices to authenticated;
grant select, insert, update, delete on public.trusted_devices, public.trusted_sessions to service_role;

drop policy if exists trusted_devices_select_own on public.trusted_devices;
drop policy if exists trusted_devices_delete_own on public.trusted_devices;
create policy trusted_devices_select_own on public.trusted_devices for select to authenticated
  using (user_id = (select auth.uid()));
create policy trusted_devices_delete_own on public.trusted_devices for delete to authenticated
  using (user_id = (select auth.uid()));
-- trusted_sessions: nenhuma política → inacessível pela API (só service_role / funções definer)

-- 5. Administrador: MFA (aal2) OU sessão liberada por dispositivo confiável ----
create or replace function public.session_is_trusted()
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.trusted_sessions ts
     where ts.user_id = auth.uid()
       and ts.session_id::text = coalesce(auth.jwt() ->> 'session_id', '')
       and ts.expires_at > now()
  )
$$;

create or replace function public.is_admin()
returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.current_app_role() = 'admin', false)
     and (not public.mfa_required_for_admin()
          or coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
          or public.session_is_trusted())
$$;

-- Senha temporária: enquanto não trocar, o usuário não acessa nenhum dado
create or replace function public.current_app_role()
returns public.app_role
language sql stable security definer set search_path = public as $$
  select role from public.profiles
   where id = auth.uid() and ativo
     and coalesce(auth.jwt() -> 'app_metadata' ->> 'must_change_password', 'false') <> 'true'
$$;

revoke execute on function public.session_is_trusted() from public, anon;
grant  execute on function public.session_is_trusted() to authenticated, service_role;
grant  execute on function public.is_admin(), public.can_edit(), public.is_member(),
                           public.current_app_role(), public.mfa_required_for_admin() to service_role;

-- 6. Situações de risco → revoga dispositivos confiáveis automaticamente --------
create or replace function public.revoke_trusted_devices(p_user uuid)
returns void
language sql security definer set search_path = public as $$
  delete from public.trusted_devices where user_id = p_user;
$$;
revoke execute on function public.revoke_trusted_devices(uuid) from public, anon, authenticated;

-- 6a. Senha alterada
create or replace function public.on_auth_password_change()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.encrypted_password is distinct from old.encrypted_password then
    perform public.revoke_trusted_devices(new.id);
  end if;
  return new;
end $$;
drop trigger if exists on_auth_password_change on auth.users;
create trigger on_auth_password_change
  after update of encrypted_password on auth.users
  for each row execute function public.on_auth_password_change();

-- 6b. Fator 2FA removido ou trocado
create or replace function public.on_mfa_factor_removed()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.revoke_trusted_devices(old.user_id);
  return old;
end $$;
do $$ begin
  drop trigger if exists on_mfa_factor_removed on auth.mfa_factors;
  create trigger on_mfa_factor_removed
    after delete on auth.mfa_factors
    for each row execute function public.on_mfa_factor_removed();
exception when undefined_table then null;
end $$;

-- 6c. Usuário desativado ou com papel alterado
create or replace function public.on_profile_risk_change()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (old.ativo and not new.ativo) or new.role <> old.role then
    perform public.revoke_trusted_devices(new.id);
  end if;
  return new;
end $$;
drop trigger if exists profiles_risk_change on public.profiles;
create trigger profiles_risk_change
  after update on public.profiles
  for each row execute function public.on_profile_risk_change();

-- 7. Corrige perfis criados antes desta correção --------------------------------
update public.profiles p
   set ativo = true
  from auth.users u
 where u.id = p.id and not p.ativo and u.banned_until is null;


-- =============================================================================
-- Migração 003 (v2.2) incluída abaixo
-- =============================================================================
-- =============================================================================
-- Migração 003 — v2.2
--  1. Prioridade por nível (baixa, média, alta, urgente) em vez de #1, #2, #3
--  2. Dispositivos confiáveis: só revoga quando um fator 2FA VERIFICADO é removido
-- Seguro para rodar mais de uma vez.
-- =============================================================================

-- 1. Nível de prioridade --------------------------------------------------------
alter table public.pautas
  add column if not exists nivel text not null default 'media';

do $$ begin
  alter table public.pautas
    add constraint pautas_nivel_check check (nivel in ('baixa', 'media', 'alta', 'urgente'));
exception when duplicate_object then null;
end $$;

create index if not exists pautas_nivel_idx on public.pautas (nivel);

-- Preserva a ordem antiga: as 3 primeiras demandas ativas viram "alta";
-- as demais ficam "média". A coluna numérica "prioridade" é mantida intacta.
do $$ begin
  if not exists (select 1 from public.pautas where nivel <> 'media') then
    update public.pautas
       set nivel = 'alta'
     where status <> 'Publicado' and prioridade between 1 and 3;
  end if;
end $$;

-- Auditoria passa a registrar mudança de prioridade
create or replace function public.audit_pautas()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  rotulo constant jsonb := '{"baixa":"Baixa","media":"Média","alta":"Alta","urgente":"Urgente"}';
begin
  if tg_op = 'INSERT' then
    perform public.log_event('CRIAÇÃO', format('Nova pauta criada: "%s" (%s), prioridade %s.',
      new.titulo, to_char(new.data, 'DD/MM/YYYY'), rotulo ->> new.nivel));
  elsif tg_op = 'UPDATE' then
    if new.status is distinct from old.status then
      perform public.log_event('STATUS', format('Status de "%s" alterado de "%s" para "%s".', new.titulo, old.status, new.status));
    end if;
    if new.nivel is distinct from old.nivel then
      perform public.log_event('HIERARQUIA', format('Prioridade de "%s" alterada de %s para %s.',
        new.titulo, rotulo ->> old.nivel, rotulo ->> new.nivel));
    end if;
    if (new.titulo, new.data, new.tipo, new.responsaveis, new.formato, new.editoria, new.descricao)
       is distinct from
       (old.titulo, old.data, old.tipo, old.responsaveis, old.formato, old.editoria, old.descricao) then
      perform public.log_event('EDIÇÃO', format('Pauta "%s" atualizada.', new.titulo));
    end if;
  elsif tg_op = 'DELETE' then
    perform public.log_event('EXCLUSÃO', format('Pauta excluída: "%s".', old.titulo));
  end if;
  return coalesce(new, old);
end $$;

-- 2. Dispositivos confiáveis ----------------------------------------------------
-- Antes: QUALQUER fator removido (inclusive cadastros de 2FA não concluídos,
-- que o próprio app e o Supabase limpam) apagava todos os dispositivos.
create or replace function public.on_mfa_factor_removed()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.status::text = 'verified' then
    perform public.revoke_trusted_devices(old.user_id);
  end if;
  return old;
end $$;


-- =============================================================================
-- Migração 004 (v2.3) incluída abaixo
-- =============================================================================
-- =============================================================================
-- Migração 004 — v2.3
-- Remove o IP dos dispositivos confiáveis. O IP é dado pessoal (LGPD) e não é
-- usado na verificação de segurança (que usa o hash do código e do navegador).
-- Aplicar DEPOIS de publicar a Edge Function admin-users v4.
-- =============================================================================
alter table public.trusted_devices drop column if exists last_ip;

-- ======================= v3.0 =======================
-- =============================================================================
-- Migração 005 — v3.0: Portal público de pautas, disparos programados e caixa
-- de entrada de respostas na aba Sugestões.
--
-- Segurança:
--  * Nada aqui é acessível por "anon". O portal público grava somente pela
--    Edge Function "pautas-publicas" (service_role), que valida tudo.
--  * Contatos, grupos, campanhas e histórico de envios: só administradores
--    (is_admin() já exige 2FA ou dispositivo confiável).
--  * Respostas: administradores veem todas; quem recebeu um encaminhamento vê
--    apenas as que foram encaminhadas a ele. Toda alteração passa por funções
--    (RPC) que verificam o perfil e registram auditoria.
-- Seguro para rodar mais de uma vez.
-- =============================================================================

create extension if not exists pgcrypto with schema extensions;

-- 1. Setores (lista oficial usada no formulário) -------------------------------
create table if not exists public.setores (
  id         uuid primary key default gen_random_uuid(),
  nome       text not null unique check (char_length(btrim(nome)) between 2 and 120),
  ativo      boolean not null default true,
  created_at timestamptz not null default now()
);

-- 2. Destinatários e grupos ---------------------------------------------------
create table if not exists public.contatos (
  id         uuid primary key default gen_random_uuid(),
  nome       text not null check (char_length(btrim(nome)) between 1 and 120),
  email      text not null unique
               check (char_length(email) <= 254 and email = lower(btrim(email))
                      and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$'),
  setor      text check (setor is null or char_length(setor) <= 120),
  ativo      boolean not null default true,
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.contato_grupos (
  id         uuid primary key default gen_random_uuid(),
  nome       text not null unique check (char_length(btrim(nome)) between 1 and 80),
  descricao  text check (descricao is null or char_length(descricao) <= 300),
  created_at timestamptz not null default now()
);

create table if not exists public.contato_grupo_membros (
  grupo_id   uuid not null references public.contato_grupos(id) on delete cascade,
  contato_id uuid not null references public.contatos(id) on delete cascade,
  primary key (grupo_id, contato_id)
);
create index if not exists contato_grupo_membros_contato_idx on public.contato_grupo_membros (contato_id);

-- 3. Campanhas ------------------------------------------------------------------
create table if not exists public.campanhas (
  id              uuid primary key default gen_random_uuid(),
  nome            text not null check (char_length(btrim(nome)) between 1 and 120),
  assunto         text not null check (char_length(btrim(assunto)) between 1 and 200),
  corpo           text not null check (char_length(btrim(corpo)) between 1 and 5000),
  status          text not null default 'rascunho'
                    check (status in ('rascunho', 'ativa', 'pausada', 'concluida', 'cancelada', 'erro')),
  tipo_agenda     text not null default 'agora'
                    check (tipo_agenda in ('agora', 'unica', 'semanal', 'quinzenal', 'mensal')),
  fuso            text not null default 'America/Sao_Paulo' check (char_length(fuso) <= 60),
  hora            time,
  dias_semana     smallint[] not null default '{}' check (dias_semana <@ array[0,1,2,3,4,5,6]::smallint[]),
  data_unica      date,
  dia_mes         smallint check (dia_mes is null or dia_mes between 1 and 31),
  regra_mes_curto text not null default 'ultimo_dia' check (regra_mes_curto in ('ultimo_dia', 'pular')),
  data_inicio     date,
  next_run_at     timestamptz,
  last_run_at     timestamptz,
  aviso           text check (aviso is null or char_length(aviso) <= 500),
  public_token    text not null unique default encode(extensions.gen_random_bytes(12), 'hex'),
  created_by      uuid references auth.users(id) on delete set null default auth.uid(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists campanhas_due_idx on public.campanhas (next_run_at) where status = 'ativa';

create table if not exists public.campanha_destinatarios (
  id          uuid primary key default gen_random_uuid(),
  campanha_id uuid not null references public.campanhas(id) on delete cascade,
  contato_id  uuid references public.contatos(id) on delete cascade,
  grupo_id    uuid references public.contato_grupos(id) on delete cascade,
  check ((contato_id is null) <> (grupo_id is null))
);
create unique index if not exists campanha_dest_contato_uq on public.campanha_destinatarios (campanha_id, contato_id) where contato_id is not null;
create unique index if not exists campanha_dest_grupo_uq   on public.campanha_destinatarios (campanha_id, grupo_id)   where grupo_id is not null;

-- 4. Execuções e envios (histórico; escrito só pelo servidor) ---------------------
create table if not exists public.campanha_execucoes (
  id            uuid primary key default gen_random_uuid(),
  campanha_id   uuid not null references public.campanhas(id) on delete cascade,
  agendada_para timestamptz not null,
  tipo          text not null default 'agendada' check (tipo in ('agendada', 'manual', 'teste')),
  status        text not null default 'processando'
                  check (status in ('processando', 'concluida', 'parcial', 'erro', 'ignorada')),
  total         integer not null default 0,
  aceitos       integer not null default 0,
  falhas        integer not null default 0,
  erro          text check (erro is null or char_length(erro) <= 500),
  criado_por    uuid references auth.users(id) on delete set null,
  created_at    timestamptz not null default now(),
  concluida_em  timestamptz,
  unique (campanha_id, agendada_para, tipo)
);
create index if not exists campanha_execucoes_campanha_idx on public.campanha_execucoes (campanha_id, created_at desc);

create table if not exists public.envios (
  id                uuid primary key default gen_random_uuid(),
  execucao_id       uuid not null references public.campanha_execucoes(id) on delete cascade,
  contato_id        uuid references public.contatos(id) on delete set null,
  email             text not null check (char_length(email) <= 254),
  nome              text check (nome is null or char_length(nome) <= 120),
  status            text not null default 'pendente'
                      check (status in ('pendente', 'enviando', 'aceito', 'falha', 'falha_definitiva', 'incerto')),
  tentativas        smallint not null default 0,
  proxima_tentativa timestamptz not null default now(),
  provider_id       text check (provider_id is null or char_length(provider_id) <= 200),
  erro              text check (erro is null or char_length(erro) <= 500),
  enviado_em        timestamptz,
  updated_at        timestamptz not null default now(),
  unique (execucao_id, email)
);
create index if not exists envios_fila_idx on public.envios (proxima_tentativa) where status in ('pendente', 'falha');

-- 5. Respostas do portal (caixa de entrada) -------------------------------------
create table if not exists public.pautas_recebidas (
  id             uuid primary key default gen_random_uuid(),
  tipo           text not null check (tipo in ('agenda', 'realizada', 'outra')),
  titulo         text not null check (char_length(btrim(titulo)) between 1 and 200),
  nome           text not null check (char_length(btrim(nome)) between 1 and 120),
  setor          text not null check (char_length(btrim(setor)) between 1 and 120),
  email          text not null check (char_length(email) <= 254),
  data_atividade date,
  hora_atividade time,
  local          text check (local is null or char_length(local) <= 300),
  respostas      jsonb not null default '{}'::jsonb check (pg_column_size(respostas) <= 60000),
  campanha_id    uuid references public.campanhas(id) on delete set null,
  enviado_em     timestamptz not null default now(),
  status         text not null default 'nova'
                   check (status in ('nova', 'em_analise', 'encaminhada', 'convertida', 'arquivada')),
  responsavel_id uuid references public.profiles(id) on delete set null,
  orientacao     text check (orientacao is null or char_length(orientacao) <= 2000),
  pauta_id       uuid unique references public.pautas(id) on delete set null,
  submission_key uuid not null unique,
  visualizada_em timestamptz,
  updated_at     timestamptz not null default now()
);
create index if not exists pautas_recebidas_enviado_idx on public.pautas_recebidas (enviado_em desc);
create index if not exists pautas_recebidas_resp_idx on public.pautas_recebidas (responsavel_id);

create table if not exists public.pauta_recebida_eventos (
  id                uuid primary key default gen_random_uuid(),
  pauta_recebida_id uuid not null references public.pautas_recebidas(id) on delete cascade,
  actor_id          uuid references auth.users(id) on delete set null,
  actor_nome        text,
  acao              text not null check (acao in ('recebida', 'status', 'encaminhada', 'convertida', 'nota', 'complemento_solicitado')),
  detalhe           text check (detalhe is null or char_length(detalhe) <= 2000),
  metadados         jsonb not null default '{}'::jsonb,
  created_at        timestamptz not null default now()
);
create index if not exists pauta_recebida_eventos_idx on public.pauta_recebida_eventos (pauta_recebida_id, created_at);

-- Limite de envios por origem (só o hash diário do IP; apagado após 1 dia)
create table if not exists public.submissao_limites (
  id         bigint generated always as identity primary key,
  ip_hash    text not null,
  created_at timestamptz not null default now()
);
create index if not exists submissao_limites_idx on public.submissao_limites (ip_hash, created_at);

-- 6. updated_at automático -------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = public as $$
begin new.updated_at := now(); return new; end $$;

do $$ declare t text; begin
  foreach t in array array['contatos', 'campanhas', 'envios', 'pautas_recebidas'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_touch', t);
    execute format('create trigger %I before update on public.%I for each row execute function public.touch_updated_at()', t || '_touch', t);
  end loop;
end $$;

-- Normaliza e-mail de contatos
create or replace function public.normalize_contato()
returns trigger language plpgsql set search_path = public as $$
begin
  new.email := lower(btrim(new.email));
  new.nome := btrim(new.nome);
  new.setor := nullif(btrim(coalesce(new.setor, '')), '');
  return new;
end $$;
drop trigger if exists contatos_normalize on public.contatos;
create trigger contatos_normalize before insert or update on public.contatos
  for each row execute function public.normalize_contato();

-- 7. Permissões e RLS -------------------------------------------------------------
do $$ declare t text; begin
  foreach t in array array['setores', 'contatos', 'contato_grupos', 'contato_grupo_membros', 'campanhas',
                           'campanha_destinatarios', 'campanha_execucoes', 'envios', 'pautas_recebidas',
                           'pauta_recebida_eventos', 'submissao_limites'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;
grant usage, select on all sequences in schema public to service_role;

-- Administração (tabelas de cadastro e campanhas): só administradores
grant select, insert, update, delete on public.setores, public.contatos, public.contato_grupos,
  public.contato_grupo_membros, public.campanhas, public.campanha_destinatarios to authenticated;
grant select on public.campanha_execucoes, public.envios, public.pauta_recebida_eventos to authenticated;
grant select on public.pautas_recebidas to authenticated;

do $$ declare t text; begin
  foreach t in array array['setores', 'contatos', 'contato_grupos', 'contato_grupo_membros', 'campanhas', 'campanha_destinatarios'] loop
    execute format('drop policy if exists %I on public.%I', t || '_admin_all', t);
    execute format('create policy %I on public.%I for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()))', t || '_admin_all', t);
  end loop;
  foreach t in array array['campanha_execucoes', 'envios', 'pauta_recebida_eventos'] loop
    execute format('drop policy if exists %I on public.%I', t || '_admin_select', t);
    execute format('create policy %I on public.%I for select to authenticated using ((select public.is_admin()))', t || '_admin_select', t);
  end loop;
end $$;

drop policy if exists pautas_recebidas_select on public.pautas_recebidas;
create policy pautas_recebidas_select on public.pautas_recebidas for select to authenticated
  using ((select public.is_admin()) or (responsavel_id = (select auth.uid()) and (select public.is_member())));
-- (sem políticas de INSERT/UPDATE/DELETE: alterações só pelas funções abaixo)

-- 8. Funções de tratamento das respostas (RPC) --------------------------------------
create or replace function public._actor_nome()
returns text language sql stable security definer set search_path = public as $$
  select coalesce((select nome from public.profiles where id = auth.uid()), 'Sistema')
$$;

create or replace function public.pauta_recebida_status(p_id uuid, p_status text, p_nota text default null)
returns void language plpgsql security definer set search_path = public as $$
declare r public.pautas_recebidas;
begin
  if not public.is_admin() then raise exception 'Somente administradores com 2FA podem alterar respostas.' using errcode = '42501'; end if;
  if p_status not in ('nova', 'em_analise', 'arquivada') then raise exception 'Status inválido.' using errcode = '22023'; end if;
  select * into r from public.pautas_recebidas where id = p_id for update;
  if not found then raise exception 'Resposta não encontrada.' using errcode = 'P0002'; end if;
  if r.status = 'convertida' then raise exception 'Esta resposta já foi convertida em pauta.' using errcode = '22023'; end if;
  update public.pautas_recebidas set status = p_status, visualizada_em = coalesce(visualizada_em, now()) where id = p_id;
  insert into public.pauta_recebida_eventos (pauta_recebida_id, actor_id, actor_nome, acao, detalhe, metadados)
  values (p_id, auth.uid(), public._actor_nome(), 'status', left(nullif(btrim(coalesce(p_nota, '')), ''), 2000),
          jsonb_build_object('de', r.status, 'para', p_status));
  perform public.log_event('SUGESTÃO', format('Resposta do portal "%s" marcada como %s.', r.titulo,
    case p_status when 'em_analise' then 'em análise' when 'arquivada' then 'arquivada' else 'nova' end));
end $$;

create or replace function public.pauta_recebida_nota(p_id uuid, p_texto text, p_acao text default 'nota')
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Somente administradores com 2FA.' using errcode = '42501'; end if;
  if p_acao not in ('nota', 'complemento_solicitado') then raise exception 'Ação inválida.' using errcode = '22023'; end if;
  if char_length(btrim(coalesce(p_texto, ''))) = 0 then raise exception 'Escreva a anotação.' using errcode = '22023'; end if;
  if not exists (select 1 from public.pautas_recebidas where id = p_id) then raise exception 'Resposta não encontrada.' using errcode = 'P0002'; end if;
  insert into public.pauta_recebida_eventos (pauta_recebida_id, actor_id, actor_nome, acao, detalhe)
  values (p_id, auth.uid(), public._actor_nome(), p_acao, left(btrim(p_texto), 2000));
  update public.pautas_recebidas set visualizada_em = coalesce(visualizada_em, now()) where id = p_id;
end $$;

create or replace function public.pauta_recebida_visualizar(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then return; end if;
  update public.pautas_recebidas set visualizada_em = now() where id = p_id and visualizada_em is null;
end $$;

create or replace function public.pauta_recebida_encaminhar(p_id uuid, p_responsavel uuid, p_orientacao text)
returns void language plpgsql security definer set search_path = public as $$
declare r public.pautas_recebidas; v_nome text;
begin
  if not public.is_admin() then raise exception 'Somente administradores com 2FA podem encaminhar.' using errcode = '42501'; end if;
  select nome into v_nome from public.profiles where id = p_responsavel and ativo;
  if v_nome is null then raise exception 'Escolha um usuário ativo do sistema.' using errcode = '22023'; end if;
  select * into r from public.pautas_recebidas where id = p_id for update;
  if not found then raise exception 'Resposta não encontrada.' using errcode = 'P0002'; end if;
  if r.status = 'convertida' then raise exception 'Esta resposta já foi convertida em pauta.' using errcode = '22023'; end if;
  update public.pautas_recebidas
     set status = 'encaminhada', responsavel_id = p_responsavel,
         orientacao = left(nullif(btrim(coalesce(p_orientacao, '')), ''), 2000),
         visualizada_em = coalesce(visualizada_em, now())
   where id = p_id;
  insert into public.pauta_recebida_eventos (pauta_recebida_id, actor_id, actor_nome, acao, detalhe, metadados)
  values (p_id, auth.uid(), public._actor_nome(), 'encaminhada', left(nullif(btrim(coalesce(p_orientacao, '')), ''), 2000),
          jsonb_build_object('responsavel_id', p_responsavel, 'responsavel_nome', v_nome));
  perform public.log_event('SUGESTÃO', format('Resposta do portal "%s" encaminhada para %s.', r.titulo, v_nome));
end $$;

-- Conversão atômica: cria a pauta e vincula à resposta (uma única vez)
create or replace function public.pauta_recebida_converter(
  p_id uuid, p_titulo text, p_data date, p_tipo text, p_nivel text, p_status text,
  p_responsaveis text[], p_formato text, p_editoria text, p_descricao text)
returns uuid language plpgsql security definer set search_path = public as $$
declare r public.pautas_recebidas; v_pauta uuid;
begin
  if not public.is_admin() then raise exception 'Somente administradores com 2FA podem converter respostas.' using errcode = '42501'; end if;
  select * into r from public.pautas_recebidas where id = p_id for update;
  if not found then raise exception 'Resposta não encontrada.' using errcode = 'P0002'; end if;
  if r.pauta_id is not null or r.status = 'convertida' then
    raise exception 'Esta resposta já foi convertida em pauta.' using errcode = '23505';
  end if;
  insert into public.pautas (titulo, data, tipo, nivel, status, responsaveis, formato, editoria, descricao)
  values (btrim(p_titulo), p_data, coalesce(p_tipo, 'FRIA'), coalesce(p_nivel, 'media'), coalesce(p_status, 'A Fazer'),
          coalesce(p_responsaveis, '{}'), nullif(btrim(coalesce(p_formato, '')), ''), coalesce(nullif(btrim(coalesce(p_editoria, '')), ''), 'Serviços'),
          nullif(btrim(coalesce(p_descricao, '')), ''))
  returning id into v_pauta;
  update public.pautas_recebidas set status = 'convertida', pauta_id = v_pauta, visualizada_em = coalesce(visualizada_em, now()) where id = p_id;
  insert into public.pauta_recebida_eventos (pauta_recebida_id, actor_id, actor_nome, acao, detalhe, metadados)
  values (p_id, auth.uid(), public._actor_nome(), 'convertida', format('Convertida na pauta "%s" (%s).', btrim(p_titulo), to_char(p_data, 'DD/MM/YYYY')),
          jsonb_build_object('pauta_id', v_pauta));
  perform public.log_event('SUGESTÃO', format('Resposta do portal "%s" convertida em pauta.', r.titulo));
  return v_pauta;
end $$;

-- 9. Funções do servidor de disparos (somente service_role) -------------------------
-- Reserva atômica de uma execução: impede envio duplicado mesmo com chamadas simultâneas
create or replace function public.disparos_reservar(
  p_campanha uuid, p_agendada timestamptz, p_proxima timestamptz, p_tipo text default 'agendada', p_criado_por uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare c public.campanhas; v uuid; n int;
begin
  select * into c from public.campanhas where id = p_campanha for update;
  if not found then return null; end if;
  if p_tipo = 'agendada' and (c.status <> 'ativa' or c.next_run_at is distinct from p_agendada) then return null; end if;
  insert into public.campanha_execucoes (campanha_id, agendada_para, tipo, status, criado_por)
  values (p_campanha, p_agendada, p_tipo, 'processando', p_criado_por)
  on conflict (campanha_id, agendada_para, tipo) do nothing
  returning id into v;
  if v is null then return null; end if;

  -- Fotografia dos destinatários no momento do envio (contatos ativos, diretos + grupos)
  insert into public.envios (execucao_id, contato_id, email, nome)
  select v, ct.id, ct.email, ct.nome
    from public.contatos ct
   where ct.ativo
     and (ct.id in (select d.contato_id from public.campanha_destinatarios d where d.campanha_id = p_campanha and d.contato_id is not null)
          or ct.id in (select m.contato_id from public.contato_grupo_membros m
                         join public.campanha_destinatarios d on d.grupo_id = m.grupo_id
                        where d.campanha_id = p_campanha))
  on conflict (execucao_id, email) do nothing;
  get diagnostics n = row_count;
  update public.campanha_execucoes set total = n,
         status = case when n = 0 then 'erro' else 'processando' end,
         erro = case when n = 0 then 'Nenhum destinatário ativo nesta campanha.' else null end,
         concluida_em = case when n = 0 then now() else null end
   where id = v;

  if p_tipo in ('agendada', 'manual') then
    update public.campanhas
       set last_run_at = now(),
           next_run_at = case when p_tipo = 'agendada' then p_proxima else next_run_at end,
           status = case
             when p_tipo = 'agendada' and p_proxima is null then 'concluida'
             when p_tipo = 'manual' and c.tipo_agenda = 'agora' then 'concluida'
             else status end
     where id = p_campanha;
  end if;
  return v;
end $$;

-- Ocorrência perdida (servidor fora do ar no horário): registra e não dispara atrasado
create or replace function public.disparos_registrar_perdida(p_campanha uuid, p_agendada timestamptz, p_proxima timestamptz)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.campanhas
     set next_run_at = p_proxima,
         status = case when p_proxima is null then 'concluida' else status end,
         aviso = format('Envio de %s não foi feito no horário (servidor indisponível). Por segurança, não foi disparado atrasado; envie manualmente se ainda fizer sentido.',
                        to_char(p_agendada at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI'))
   where id = p_campanha and next_run_at = p_agendada;
  insert into public.campanha_execucoes (campanha_id, agendada_para, tipo, status, erro, concluida_em)
  values (p_campanha, p_agendada, 'agendada', 'ignorada', 'Ocorrência perdida: não enviada automaticamente fora do horário.', now())
  on conflict do nothing;
end $$;

-- Cron: confere o segredo guardado no Vault
create or replace function public.disparos_verificar_cron(p_segredo text)
returns boolean language sql stable security definer set search_path = public, vault as $$
  select coalesce((select decrypted_secret = p_segredo from vault.decrypted_secrets where name = 'disparos_cron_secret' limit 1), false)
$$;

-- 10. Execução das funções --------------------------------------------------------
revoke execute on function public.touch_updated_at(), public.normalize_contato(), public._actor_nome(),
  public.pauta_recebida_status(uuid, text, text), public.pauta_recebida_nota(uuid, text, text),
  public.pauta_recebida_visualizar(uuid), public.pauta_recebida_encaminhar(uuid, uuid, text),
  public.pauta_recebida_converter(uuid, text, date, text, text, text, text[], text, text, text),
  public.disparos_reservar(uuid, timestamptz, timestamptz, text, uuid),
  public.disparos_registrar_perdida(uuid, timestamptz, timestamptz),
  public.disparos_verificar_cron(text)
  from public, anon, authenticated;

grant execute on function public.pauta_recebida_status(uuid, text, text), public.pauta_recebida_nota(uuid, text, text),
  public.pauta_recebida_visualizar(uuid), public.pauta_recebida_encaminhar(uuid, uuid, text),
  public.pauta_recebida_converter(uuid, text, date, text, text, text, text[], text, text, text)
  to authenticated;

grant execute on function public.disparos_reservar(uuid, timestamptz, timestamptz, text, uuid),
  public.disparos_registrar_perdida(uuid, timestamptz, timestamptz),
  public.disparos_verificar_cron(text), public._actor_nome()
  to service_role;

-- 11. Atualização automática do painel (sem indicador "ao vivo") -------------------
do $$ declare t text; begin
  foreach t in array array['pautas_recebidas', 'campanhas', 'campanha_execucoes'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
exception when undefined_object then null;
end $$;
-- =============================================================================
-- 006 — Fila de envios: snapshot do conteúdo, reserva concorrente segura,
--        recuperação de envios interrompidos e fechamento das execuções.
-- Aditiva: não apaga dados. Rollback: drop das funções e colunas abaixo.
-- =============================================================================

-- O histórico guarda o assunto/corpo exatamente como foram enviados
-- (editar a campanha afeta só as próximas ocorrências).
alter table public.campanha_execucoes add column if not exists assunto text;
alter table public.campanha_execucoes add column if not exists corpo text;
alter table public.campanha_execucoes add column if not exists public_token text;

create or replace function public.disparos_reservar(
  p_campanha uuid, p_agendada timestamptz, p_proxima timestamptz, p_tipo text default 'agendada', p_criado_por uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare c public.campanhas; v uuid; n int;
begin
  select * into c from public.campanhas where id = p_campanha for update;
  if not found then return null; end if;
  if c.status = 'cancelada' then return null; end if;
  if p_tipo = 'agendada' and (c.status <> 'ativa' or c.next_run_at is distinct from p_agendada) then return null; end if;
  insert into public.campanha_execucoes (campanha_id, agendada_para, tipo, status, criado_por, assunto, corpo, public_token)
  values (p_campanha, p_agendada, p_tipo, 'processando', p_criado_por, c.assunto, c.corpo, c.public_token)
  on conflict (campanha_id, agendada_para, tipo) do nothing
  returning id into v;
  if v is null then return null; end if;

  -- snapshot dos destinatários ATIVOS no momento da execução (contatos + grupos, sem duplicatas)
  insert into public.envios (execucao_id, contato_id, email, nome)
  select v, ct.id, ct.email, ct.nome
    from public.contatos ct
   where ct.ativo
     and (ct.id in (select d.contato_id from public.campanha_destinatarios d where d.campanha_id = p_campanha and d.contato_id is not null)
          or ct.id in (select m.contato_id from public.contato_grupo_membros m
                         join public.campanha_destinatarios d on d.grupo_id = m.grupo_id
                        where d.campanha_id = p_campanha))
  on conflict (execucao_id, email) do nothing;
  get diagnostics n = row_count;
  update public.campanha_execucoes set total = n,
         status = case when n = 0 then 'erro' else 'processando' end,
         erro = case when n = 0 then 'Nenhum destinatário ativo nesta campanha.' else null end,
         concluida_em = case when n = 0 then now() else null end
   where id = v;

  if p_tipo in ('agendada', 'manual') then
    update public.campanhas
       set last_run_at = now(), aviso = null,
           next_run_at = case when p_tipo = 'agendada' then p_proxima else next_run_at end,
           status = case
             when p_tipo = 'agendada' and p_proxima is null then 'concluida'
             when p_tipo = 'manual' and c.tipo_agenda = 'agora' then 'concluida'
             else status end
     where id = p_campanha;
  end if;
  return v;
end $$;

-- Reivindica um lote de envios (pendentes ou com falha temporária vencida).
-- FOR UPDATE SKIP LOCKED: duas execuções simultâneas do agendador nunca pegam o mesmo envio.
create or replace function public.disparos_reivindicar(p_limite int default 40, p_execucao uuid default null)
returns table (id uuid, execucao_id uuid, email text, nome text, tentativas smallint,
               assunto text, corpo text, public_token text, tipo text)
language plpgsql security definer set search_path = public as $$
begin
  return query
  with alvo as (
    select e.id from public.envios e
     where e.status in ('pendente', 'falha') and e.proxima_tentativa <= now() and e.tentativas < 3
       and (p_execucao is null or e.execucao_id = p_execucao)
     order by e.proxima_tentativa
     limit greatest(1, least(p_limite, 100))
     for update skip locked
  ), upd as (
    update public.envios e set status = 'enviando', tentativas = e.tentativas + 1
      from alvo where e.id = alvo.id
    returning e.id, e.execucao_id, e.email, e.nome, e.tentativas
  )
  select upd.id, upd.execucao_id, upd.email, upd.nome, upd.tentativas,
         x.assunto, x.corpo, x.public_token, x.tipo
    from upd join public.campanha_execucoes x on x.id = upd.execucao_id;
end $$;

-- Envio que ficou "enviando" (função interrompida no meio) vira "incerto":
-- não é reenviado às cegas; o administrador decide no histórico.
create or replace function public.disparos_marcar_incertos()
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.envios set status = 'incerto',
         erro = 'Envio interrompido: não foi possível confirmar se o provedor recebeu. Verifique antes de reenviar.'
   where status = 'enviando' and updated_at < now() - interval '15 minutes';
  get diagnostics n = row_count;
  return n;
end $$;

-- Recalcula contadores e fecha a execução quando não há mais nada a tentar.
create or replace function public.disparos_finalizar(p_execucao uuid)
returns text language plpgsql security definer set search_path = public as $$
declare a int; f int; i int; abertos int; st text;
begin
  select count(*) filter (where status = 'aceito'),
         count(*) filter (where status = 'falha_definitiva' or (status = 'falha' and tentativas >= 3)),
         count(*) filter (where status = 'incerto'),
         count(*) filter (where status in ('pendente', 'enviando') or (status = 'falha' and tentativas < 3))
    into a, f, i, abertos
    from public.envios where execucao_id = p_execucao;
  if abertos > 0 then
    update public.campanha_execucoes set aceitos = a, falhas = f + i where id = p_execucao;
    return 'processando';
  end if;
  st := case when f + i = 0 then 'concluida' when a > 0 then 'parcial' else 'erro' end;
  update public.campanha_execucoes
     set aceitos = a, falhas = f + i, status = st, concluida_em = coalesce(concluida_em, now()),
         erro = case when st = 'concluida' then null
                     else format('%s envio(s) com falha%s.', f + i, case when i > 0 then format(' (%s com status incerto)', i) else '' end) end
   where id = p_execucao and status <> 'ignorada';
  return st;
end $$;

-- Reabre apenas os envios com falha de uma execução (reenvio confirmado pelo admin).
create or replace function public.disparos_reabrir_falhas(p_execucao uuid, p_incluir_incertos boolean default false)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.envios set status = 'pendente', tentativas = 0, proxima_tentativa = now(), erro = null
   where execucao_id = p_execucao
     and (status in ('falha', 'falha_definitiva') or (p_incluir_incertos and status = 'incerto'));
  get diagnostics n = row_count;
  if n > 0 then
    update public.campanha_execucoes set status = 'processando', concluida_em = null where id = p_execucao;
  end if;
  return n;
end $$;

revoke execute on function public.disparos_reivindicar(int, uuid), public.disparos_marcar_incertos(),
  public.disparos_finalizar(uuid), public.disparos_reabrir_falhas(uuid, boolean),
  public.disparos_reservar(uuid, timestamptz, timestamptz, text, uuid)
  from public, anon, authenticated;
grant execute on function public.disparos_reivindicar(int, uuid), public.disparos_marcar_incertos(),
  public.disparos_finalizar(uuid), public.disparos_reabrir_falhas(uuid, boolean),
  public.disparos_reservar(uuid, timestamptz, timestamptz, text, uuid)
  to service_role;

-- Checagem de papel para a Edge Function "disparos" (usa o JWT de quem chama)
grant execute on function public.is_admin() to authenticated;
-- =============================================================================
-- 007 — Agendador real (pg_cron + pg_net) da Edge Function "disparos"
-- O segredo é gerado DENTRO do banco e guardado no Vault (nunca sai do servidor).
-- Rollback: select cron.unschedule('disparos-tick');
-- =============================================================================
create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$ begin
  if not exists (select 1 from vault.secrets where name = 'disparos_cron_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'disparos_cron_secret', 'Segredo do agendador de disparos (pg_cron -> Edge Function disparos)');
  end if;
end $$;

-- Ajuste a URL se o projeto Supabase mudar.
create or replace function public.disparos_cron_tick()
returns bigint language plpgsql security definer set search_path = public, vault, net as $$
declare s text; rid bigint;
begin
  select decrypted_secret into s from vault.decrypted_secrets where name = 'disparos_cron_secret' limit 1;
  if s is null then raise exception 'Segredo do agendador ausente.'; end if;
  select net.http_post(
    url := 'https://vavexyomolwoljlsobeb.supabase.co/functions/v1/disparos',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', s),
    body := jsonb_build_object('action', 'tick'),
    timeout_milliseconds := 55000
  ) into rid;
  return rid;
end $$;
revoke execute on function public.disparos_cron_tick() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'disparos-tick';
select cron.schedule('disparos-tick', '*/5 * * * *', $$select public.disparos_cron_tick()$$);

-- =============================================================================
-- 008 — Lista de gerências do formulário (a mesma do Google Forms) e setores
-- sugeridos por quem preenche ("adicionar meu setor"), aguardando aprovação.
-- =============================================================================
alter table public.setores add column if not exists sugerido boolean not null default false;

insert into public.setores (nome) values
 ('Presidência'),('Gabinete da Presidência'),('Vice-Presidência'),('Assessoria de Comunicação Social (ASCOM)'),
 ('Assessoria de Inovação'),('Diretoria de Habitação'),('Diretoria Administrativa'),('Diretoria de Engenharia e Desenvolvimento'),
 ('Procuradoria Jurídica'),('Tratamento de Dados Pessoais (LGPD)'),('Auditoria Interna'),('Escritório de Governança e Integridade'),
 ('Escritório de Projetos Estratégicos'),('Escritório de Processos e Indicadores'),('Gerência de Atração de Investimentos e Novos Negócios'),
 ('Gerência de Pessoas e Recursos Humanos'),('Gerência de Finanças'),('Gerência de Engenharia'),('Gerência de Patrimônio'),
 ('Gerência de Regularização'),('Gerência de Administração'),('Gerência de Contratos Habitacionais'),('Gerência de Gestão de Ativos'),
 ('Escritório de Atendimento Regional')
on conflict (nome) do nothing;
-- =============================================================================
-- 009 • Envio coletivo, cópia (CC) e "Responder para" (Reply-To)
-- - config_envio: uma linha só, editada pelos administradores no painel
--   (Envios › Configurações). Padrão: CC e Reply-To = acs@cohab.mg.gov.br,
--   envio coletivo ligado (um único e-mail com todos os destinatários).
-- - campanha_execucoes guarda como cada disparo saiu (modo, CC, Reply-To),
--   para o histórico mostrar exatamente o que foi usado.
-- =============================================================================

create table if not exists public.config_envio (
  id          smallint primary key default 1 check (id = 1),
  cc          text[]   not null default array['acs@cohab.mg.gov.br']::text[]
                check (cardinality(cc) <= 10),
  reply_to    text     default 'acs@cohab.mg.gov.br'
                check (reply_to is null or (char_length(reply_to) <= 254 and reply_to ~ '^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$')),
  coletivo    boolean  not null default true,
  updated_at  timestamptz not null default now(),
  updated_by  uuid references auth.users(id) on delete set null default auth.uid()
);
insert into public.config_envio (id) values (1) on conflict (id) do nothing;

alter table public.config_envio enable row level security;
grant select, update on public.config_envio to authenticated;
drop policy if exists config_envio_admin_select on public.config_envio;
create policy config_envio_admin_select on public.config_envio for select to authenticated
  using ((select public.is_admin()));
drop policy if exists config_envio_admin_update on public.config_envio;
create policy config_envio_admin_update on public.config_envio for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

create or replace function public.config_envio_touch()
returns trigger language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  -- normaliza a lista de cópia: minúsculas, sem espaços, sem repetidos, só endereços válidos
  new.cc := coalesce((select array_agg(distinct e order by e) from (
              select lower(btrim(x)) e from unnest(new.cc) x) s
            where e ~ '^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$'), array[]::text[]);
  new.reply_to := nullif(lower(btrim(coalesce(new.reply_to, ''))), '');
  return new;
end $$;
drop trigger if exists config_envio_touch on public.config_envio;
create trigger config_envio_touch before update on public.config_envio
  for each row execute function public.config_envio_touch();

alter table public.campanha_execucoes
  add column if not exists modo     text check (modo is null or modo in ('coletivo', 'individual')),
  add column if not exists cc       text[],
  add column if not exists reply_to text check (reply_to is null or char_length(reply_to) <= 254);

-- =============================================================================
-- 010 • pg_net registrada no schema "extensions" (recomendação do Supabase)
-- pg_net não aceita "alter extension ... set schema": recria a extensão.
-- As funções continuam em net.* (net.http_post), então o agendador não muda.
-- =============================================================================
drop extension if exists pg_net;
create extension if not exists pg_net with schema extensions;


-- =============================================================================
-- MIGRAÇÃO 011 (v3.2) — canais, prioridade automática, lixeira, Formulários, domínio
-- =============================================================================
-- =============================================================================
-- 011 • Canal de destino, prioridade automática, lixeira, formulários e domínio
--  01  pautas.canais / sugestoes.canais (catálogo de canais fica no front)
--  03  prioridade calculada pelos dias restantes (config_prioridade, editável)
--  07  exclusão lógica (deleted_*), lixeira e restauração pelo dono (RPC)
--  08  respostas do formulário visíveis à equipe; "Tornar sugestão";
--      mover pauta do calendário para Sugestões sem duplicar
--  10  e-mail restrito ao domínio exato @cohab.mg.gov.br (auth + RLS)
-- Idempotente: pode ser executada de novo sem efeito colateral.
-- =============================================================================

-- ---------------------------------------------------------------- 01 canais
alter table public.pautas    add column if not exists canais text[] not null default '{}';
alter table public.sugestoes add column if not exists canais text[] not null default '{}';
do $$ begin
  alter table public.pautas add constraint pautas_canais_check
    check (cardinality(canais) <= 12 and array_position(canais, null) is null);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.sugestoes add constraint sugestoes_canais_check
    check (cardinality(canais) <= 12 and array_position(canais, null) is null);
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------- 03 prioridade automática
create table if not exists public.config_prioridade (
  id          smallint primary key default 1 check (id = 1),
  urgente_ate integer not null default 1 check (urgente_ate between 0 and 60),
  alta_ate    integer not null default 3 check (alta_ate between 1 and 90),
  media_ate   integer not null default 7 check (media_ate between 2 and 180),
  updated_at  timestamptz not null default now(),
  updated_by  uuid references auth.users(id) on delete set null,
  check (urgente_ate < alta_ate and alta_ate < media_ate)
);
insert into public.config_prioridade (id) values (1) on conflict (id) do nothing;
alter table public.config_prioridade enable row level security;
grant select, update on public.config_prioridade to authenticated;
drop policy if exists config_prioridade_select on public.config_prioridade;
create policy config_prioridade_select on public.config_prioridade for select to authenticated
  using ((select public.is_member()));
drop policy if exists config_prioridade_update on public.config_prioridade;
create policy config_prioridade_update on public.config_prioridade for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

create or replace function public.config_prioridade_touch()
returns trigger language plpgsql set search_path = public as $$
begin new.updated_at := now(); new.updated_by := auth.uid(); return new; end $$;
drop trigger if exists config_prioridade_touch on public.config_prioridade;
create trigger config_prioridade_touch before update on public.config_prioridade
  for each row execute function public.config_prioridade_touch();

-- Dias restantes contados no fuso de Brasília (atrasada = negativo → urgente)
create or replace function public.prioridade_por_data(p_data date)
returns text language sql stable security definer set search_path = public as $$
  select case
    when p_data is null then 'media'
    when p_data - (now() at time zone 'America/Sao_Paulo')::date <= c.urgente_ate then 'urgente'
    when p_data - (now() at time zone 'America/Sao_Paulo')::date <= c.alta_ate then 'alta'
    when p_data - (now() at time zone 'America/Sao_Paulo')::date <= c.media_ate then 'media'
    else 'baixa' end
  from (select coalesce((select urgente_ate from public.config_prioridade where id = 1), 1) urgente_ate,
               coalesce((select alta_ate from public.config_prioridade where id = 1), 3) alta_ate,
               coalesce((select media_ate from public.config_prioridade where id = 1), 7) media_ate) c
$$;

-- ---------------------------------------------------------------- 07 exclusão lógica
alter table public.pautas
  add column if not exists deleted_at      timestamptz,
  add column if not exists deleted_by      uuid references auth.users(id) on delete set null,
  add column if not exists deleted_by_nome text,
  add column if not exists delete_motivo   text check (delete_motivo is null or char_length(delete_motivo) <= 300),
  add column if not exists criado_por_nome text;
create index if not exists pautas_deleted_idx on public.pautas (deleted_at) where deleted_at is not null;

-- Dono original preservado mesmo se o usuário for removido depois
update public.pautas p set criado_por_nome = pr.nome
  from public.profiles pr where pr.id = p.created_by and p.criado_por_nome is null;

create or replace function public.stamp_pautas()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.titulo := btrim(new.titulo);
  new.canais := coalesce((select array_agg(distinct c order by c) from unnest(coalesce(new.canais, '{}')) c
                           where c is not null and char_length(btrim(c)) between 1 and 40), '{}');
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    new.created_at := now();
    new.criado_por_nome := (select nome from public.profiles where id = auth.uid());
    new.deleted_at := null; new.deleted_by := null; new.deleted_by_nome := null; new.delete_motivo := null;
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    new.criado_por_nome := coalesce(old.criado_por_nome, new.criado_por_nome);
    -- exclusão/restauração (feitas só pelas funções) não contam como edição
    if new.deleted_at is distinct from old.deleted_at then
      new.updated_by := old.updated_by;
      new.updated_at := old.updated_at;
      new.nivel := public.prioridade_por_data(new.data);
      return new;
    end if;
  end if;
  new.nivel := public.prioridade_por_data(new.data);
  new.updated_by := auth.uid();
  new.updated_at := now();
  return new;
end $$;

create or replace function public.audit_pautas()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform public.log_event('CRIAÇÃO', format('Nova pauta criada: "%s" (%s).', new.titulo, to_char(new.data, 'DD/MM/YYYY')));
  elsif tg_op = 'UPDATE' then
    if new.deleted_at is distinct from old.deleted_at then
      return new; -- registrado pelas funções de exclusão/restauração
    end if;
    if new.status is distinct from old.status then
      perform public.log_event('STATUS', format('Status de "%s" alterado de "%s" para "%s".', new.titulo, old.status, new.status));
    end if;
    if (new.titulo, new.data, new.tipo, new.responsaveis, new.formato, new.editoria, new.descricao, new.canais)
       is distinct from
       (old.titulo, old.data, old.tipo, old.responsaveis, old.formato, old.editoria, old.descricao, old.canais) then
      perform public.log_event('EDIÇÃO', format('Pauta "%s" atualizada.', new.titulo));
    end if;
  elsif tg_op = 'DELETE' then
    perform public.log_event('EXCLUSÃO', format('Pauta apagada definitivamente: "%s".', old.titulo));
  end if;
  return coalesce(new, old);
end $$;

-- Ações novas no histórico
do $$ declare c text; begin
  select conname into c from pg_constraint where conrelid = 'public.logs'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%acao%';
  if c is not null then execute format('alter table public.logs drop constraint %I', c); end if;
  alter table public.logs add constraint logs_acao_check check (acao in
    ('CRIAÇÃO','EDIÇÃO','EXCLUSÃO','RESTAURAÇÃO','STATUS','HIERARQUIA','SUGESTÃO','NOTA','USUÁRIO','ACESSO'));
end $$;

-- Leitura: só pautas ativas; edição: só pautas ativas; sem exclusão física pelo app
drop policy if exists pautas_select on public.pautas;
create policy pautas_select on public.pautas for select to authenticated
  using ((select public.is_member()) and deleted_at is null);
drop policy if exists pautas_update on public.pautas;
create policy pautas_update on public.pautas for update to authenticated
  using ((select public.can_edit()) and deleted_at is null)
  with check ((select public.can_edit()) and deleted_at is null);
drop policy if exists pautas_delete on public.pautas;

-- Mover para a lixeira: qualquer pessoa da equipe com permissão de edição, inclusive pautas de colegas
create or replace function public.pauta_excluir(p_id uuid, p_motivo text default null)
returns void language plpgsql security definer set search_path = public as $$
declare p public.pautas; v_nome text := public._actor_nome();
begin
  if not public.can_edit() then raise exception 'Seu perfil não permite excluir pautas.' using errcode = '42501'; end if;
  select * into p from public.pautas where id = p_id for update;
  if not found then raise exception 'Pauta não encontrada.' using errcode = 'P0002'; end if;
  if p.deleted_at is not null then return; end if; -- já está na lixeira: nada a fazer
  update public.pautas set deleted_at = now(), deleted_by = auth.uid(), deleted_by_nome = v_nome,
         delete_motivo = left(nullif(btrim(coalesce(p_motivo, '')), ''), 300)
   where id = p_id;
  perform public.log_event('EXCLUSÃO', format('Pauta "%s" (%s) movida para a lixeira por %s. Dona/dono: %s.%s',
    p.titulo, to_char(p.data, 'DD/MM/YYYY'), v_nome, coalesce(p.criado_por_nome, 'não identificado'),
    case when nullif(btrim(coalesce(p_motivo, '')), '') is not null then ' Motivo: ' || left(btrim(p_motivo), 200) else '' end));
end $$;

-- Restaurar: só quem criou a pauta (ou administrador com 2FA). Mesma linha → sem duplicar.
create or replace function public.pauta_restaurar(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare p public.pautas; v_sug int;
begin
  if not public.is_member() then raise exception 'Acesso negado.' using errcode = '42501'; end if;
  select * into p from public.pautas where id = p_id for update;
  if not found then raise exception 'Pauta não encontrada.' using errcode = 'P0002'; end if;
  if p.deleted_at is null then raise exception 'Esta pauta já foi restaurada.' using errcode = '23505'; end if;
  if not (p.created_by = auth.uid() or public.is_admin()) then
    raise exception 'Só quem criou a pauta pode restaurá-la.' using errcode = '42501';
  end if;
  -- se tinha ido para Sugestões, a sugestão gerada sai (a pauta volta ao calendário uma vez só)
  delete from public.sugestoes where origem_pauta_id = p_id;
  get diagnostics v_sug = row_count;
  update public.pautas set deleted_at = null, deleted_by = null, deleted_by_nome = null, delete_motivo = null where id = p_id;
  perform public.log_event('RESTAURAÇÃO', format('Pauta "%s" (%s) restaurada da lixeira por %s.%s',
    p.titulo, to_char(p.data, 'DD/MM/YYYY'), public._actor_nome(),
    case when v_sug > 0 then ' A sugestão criada a partir dela foi retirada.' else '' end));
end $$;

-- Lixeira (aparece no Histórico)
create or replace function public.pautas_lixeira()
returns table (id uuid, titulo text, data date, status text, editoria text, criado_por_nome text,
               deleted_at timestamptz, deleted_by_nome text, delete_motivo text, pode_restaurar boolean)
language sql stable security definer set search_path = public as $$
  select p.id, p.titulo, p.data, p.status, p.editoria, coalesce(p.criado_por_nome, pr.nome, 'Não identificado'),
         p.deleted_at, p.deleted_by_nome, p.delete_motivo,
         (p.created_by = auth.uid() or public.is_admin())
    from public.pautas p left join public.profiles pr on pr.id = p.created_by
   where p.deleted_at is not null and public.is_member()
   order by p.deleted_at desc
   limit 300
$$;

-- ---------------------------------------------------------------- 08 sugestões a partir de pauta/resposta
alter table public.sugestoes
  add column if not exists origem_pauta_id    uuid unique references public.pautas(id) on delete set null,
  add column if not exists origem_resposta_id uuid unique references public.pautas_recebidas(id) on delete set null;

create or replace function public.pauta_para_sugestao(p_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare p public.pautas; v uuid;
begin
  if not public.can_edit() then raise exception 'Seu perfil não permite mover pautas.' using errcode = '42501'; end if;
  select * into p from public.pautas where id = p_id for update;
  if not found or p.deleted_at is not null then raise exception 'Pauta não encontrada.' using errcode = 'P0002'; end if;
  insert into public.sugestoes (titulo, tipo, formato, editoria, descricao, canais, origem_pauta_id)
  values (p.titulo, p.tipo, p.formato, p.editoria, p.descricao, p.canais, p.id)
  on conflict (origem_pauta_id) do nothing
  returning id into v;
  if v is null then select id into v from public.sugestoes where origem_pauta_id = p_id; end if;
  update public.pautas set deleted_at = now(), deleted_by = auth.uid(), deleted_by_nome = public._actor_nome(),
         delete_motivo = 'Movida para Sugestões' where id = p_id;
  perform public.log_event('SUGESTÃO', format('Pauta "%s" (%s) saiu do calendário e foi para Sugestões (por %s).',
    p.titulo, to_char(p.data, 'DD/MM/YYYY'), public._actor_nome()));
  return v;
end $$;

-- Respostas do formulário: status "sugestao"
do $$ declare c text; begin
  select conname into c from pg_constraint where conrelid = 'public.pautas_recebidas'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%status%';
  if c is not null then execute format('alter table public.pautas_recebidas drop constraint %I', c); end if;
  alter table public.pautas_recebidas add constraint pautas_recebidas_status_check
    check (status in ('nova', 'em_analise', 'encaminhada', 'convertida', 'arquivada', 'sugestao'));
  select conname into c from pg_constraint where conrelid = 'public.pauta_recebida_eventos'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%acao%';
  if c is not null then execute format('alter table public.pauta_recebida_eventos drop constraint %I', c); end if;
  alter table public.pauta_recebida_eventos add constraint pauta_recebida_eventos_acao_check
    check (acao in ('recebida', 'status', 'encaminhada', 'convertida', 'nota', 'complemento_solicitado', 'sugestao'));
end $$;

-- Toda a equipe vê todas as respostas e o histórico delas
drop policy if exists pautas_recebidas_select on public.pautas_recebidas;
create policy pautas_recebidas_select on public.pautas_recebidas for select to authenticated
  using ((select public.is_member()));
drop policy if exists pauta_recebida_eventos_admin_select on public.pauta_recebida_eventos;
drop policy if exists pauta_recebida_eventos_select on public.pauta_recebida_eventos;
create policy pauta_recebida_eventos_select on public.pauta_recebida_eventos for select to authenticated
  using ((select public.is_member()));

-- Ações nas respostas: quem edita pautas (editor ou administrador)
create or replace function public.pauta_recebida_status(p_id uuid, p_status text, p_nota text default null)
returns void language plpgsql security definer set search_path = public as $$
declare r public.pautas_recebidas;
begin
  if not public.can_edit() then raise exception 'Seu perfil não permite alterar respostas.' using errcode = '42501'; end if;
  if p_status not in ('nova', 'em_analise', 'arquivada') then raise exception 'Status inválido.' using errcode = '22023'; end if;
  select * into r from public.pautas_recebidas where id = p_id for update;
  if not found then raise exception 'Resposta não encontrada.' using errcode = 'P0002'; end if;
  if r.status in ('convertida', 'sugestao') then raise exception 'Esta resposta já foi transformada em pauta ou sugestão.' using errcode = '22023'; end if;
  if r.status = p_status then return; end if;
  update public.pautas_recebidas set status = p_status, visualizada_em = coalesce(visualizada_em, now()) where id = p_id;
  insert into public.pauta_recebida_eventos (pauta_recebida_id, actor_id, actor_nome, acao, detalhe, metadados)
  values (p_id, auth.uid(), public._actor_nome(), 'status', left(nullif(btrim(coalesce(p_nota, '')), ''), 2000),
          jsonb_build_object('de', r.status, 'para', p_status));
  perform public.log_event('SUGESTÃO', format('Resposta do formulário "%s" marcada como %s.', r.titulo,
    case p_status when 'em_analise' then 'em análise' when 'arquivada' then 'arquivada' else 'nova' end));
end $$;

create or replace function public.pauta_recebida_visualizar(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member() then return; end if;
  update public.pautas_recebidas set visualizada_em = now() where id = p_id and visualizada_em is null;
end $$;

create or replace function public.pauta_recebida_nota(p_id uuid, p_texto text, p_acao text default 'nota')
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_edit() then raise exception 'Seu perfil não permite anotar.' using errcode = '42501'; end if;
  if p_acao not in ('nota', 'complemento_solicitado') then raise exception 'Ação inválida.' using errcode = '22023'; end if;
  if char_length(btrim(coalesce(p_texto, ''))) = 0 then raise exception 'Escreva a anotação.' using errcode = '22023'; end if;
  if not exists (select 1 from public.pautas_recebidas where id = p_id) then raise exception 'Resposta não encontrada.' using errcode = 'P0002'; end if;
  insert into public.pauta_recebida_eventos (pauta_recebida_id, actor_id, actor_nome, acao, detalhe)
  values (p_id, auth.uid(), public._actor_nome(), p_acao, left(btrim(p_texto), 2000));
  update public.pautas_recebidas set visualizada_em = coalesce(visualizada_em, now()) where id = p_id;
end $$;

-- Tornar sugestão (uma vez só por resposta)
create or replace function public.pauta_recebida_sugestao(p_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare r public.pautas_recebidas; v uuid; v_desc text;
begin
  if not public.can_edit() then raise exception 'Seu perfil não permite criar sugestões.' using errcode = '42501'; end if;
  select * into r from public.pautas_recebidas where id = p_id for update;
  if not found then raise exception 'Resposta não encontrada.' using errcode = 'P0002'; end if;
  if r.status = 'convertida' then raise exception 'Esta resposta já foi convertida em pauta.' using errcode = '23505'; end if;
  select id into v from public.sugestoes where origem_resposta_id = p_id;
  if v is not null or r.status = 'sugestao' then raise exception 'Esta resposta já virou sugestão.' using errcode = '23505'; end if;
  select left(concat_ws(E'\n',
           format('Enviada por %s (%s) em %s.', r.nome, r.setor, to_char(r.enviado_em at time zone 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI')),
           case when r.data_atividade is not null then 'Data da atividade: ' || to_char(r.data_atividade, 'DD/MM/YYYY') end,
           case when r.local is not null then 'Local: ' || r.local end,
           (select string_agg(coalesce(c->>'pergunta', '') || ': ' || coalesce(c->>'resposta', ''), E'\n')
              from jsonb_each(coalesce(r.respostas->'campos', '{}'::jsonb)) e(k, c))), 5000)
    into v_desc;
  insert into public.sugestoes (titulo, tipo, editoria, descricao, origem_resposta_id)
  values (left(btrim(r.titulo), 200), 'FRIA', 'Serviços', v_desc, p_id)
  returning id into v;
  update public.pautas_recebidas set status = 'sugestao', visualizada_em = coalesce(visualizada_em, now()) where id = p_id;
  insert into public.pauta_recebida_eventos (pauta_recebida_id, actor_id, actor_nome, acao, detalhe, metadados)
  values (p_id, auth.uid(), public._actor_nome(), 'sugestao', 'Transformada em sugestão no Banco de ideias.', jsonb_build_object('sugestao_id', v));
  perform public.log_event('SUGESTÃO', format('Resposta do formulário "%s" virou sugestão.', r.titulo));
  return v;
end $$;

-- Conversão em pauta: agora com canais; quem edita pode converter
drop function if exists public.pauta_recebida_converter(uuid, text, date, text, text, text, text[], text, text, text);
create or replace function public.pauta_recebida_converter(
  p_id uuid, p_titulo text, p_data date, p_tipo text, p_nivel text, p_status text,
  p_responsaveis text[], p_formato text, p_editoria text, p_descricao text, p_canais text[] default '{}')
returns uuid language plpgsql security definer set search_path = public as $$
declare r public.pautas_recebidas; v_pauta uuid;
begin
  if not public.can_edit() then raise exception 'Seu perfil não permite converter respostas.' using errcode = '42501'; end if;
  select * into r from public.pautas_recebidas where id = p_id for update;
  if not found then raise exception 'Resposta não encontrada.' using errcode = 'P0002'; end if;
  if r.pauta_id is not null or r.status = 'convertida' then
    raise exception 'Esta resposta já foi convertida em pauta.' using errcode = '23505';
  end if;
  if r.status = 'sugestao' then raise exception 'Esta resposta já virou sugestão. Agende a sugestão no Banco de ideias.' using errcode = '23505'; end if;
  insert into public.pautas (titulo, data, tipo, status, responsaveis, formato, editoria, descricao, canais)
  values (btrim(p_titulo), p_data, coalesce(p_tipo, 'FRIA'), coalesce(p_status, 'A Fazer'),
          coalesce(p_responsaveis, '{}'), nullif(btrim(coalesce(p_formato, '')), ''), coalesce(nullif(btrim(coalesce(p_editoria, '')), ''), 'Serviços'),
          nullif(btrim(coalesce(p_descricao, '')), ''), coalesce(p_canais, '{}'))
  returning id into v_pauta;
  update public.pautas_recebidas set status = 'convertida', pauta_id = v_pauta, visualizada_em = coalesce(visualizada_em, now()) where id = p_id;
  insert into public.pauta_recebida_eventos (pauta_recebida_id, actor_id, actor_nome, acao, detalhe, metadados)
  values (p_id, auth.uid(), public._actor_nome(), 'convertida', format('Convertida na pauta "%s" (%s).', btrim(p_titulo), to_char(p_data, 'DD/MM/YYYY')),
          jsonb_build_object('pauta_id', v_pauta));
  perform public.log_event('SUGESTÃO', format('Resposta do formulário "%s" convertida em pauta.', r.titulo));
  return v_pauta;
end $$;

-- ---------------------------------------------------------------- 10 domínio @cohab.mg.gov.br
create or replace function public.email_institucional(p_email text)
returns boolean language sql immutable set search_path = public as $$
  select coalesce(lower(btrim(p_email)) ~ '^[a-z0-9._%+-]+@cohab\.mg\.gov\.br$', false)
$$;

-- Bloqueia criação de conta e troca de e-mail para fora do domínio exato
create or replace function public.auth_exige_dominio()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.email is not null and not public.email_institucional(new.email) then
    raise exception 'Somente e-mails @cohab.mg.gov.br podem acessar o sistema.' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists auth_exige_dominio on auth.users;
create trigger auth_exige_dominio before insert or update of email on auth.users
  for each row execute function public.auth_exige_dominio();

-- Mesmo com sessão válida, só e-mail institucional tem papel no app (RLS inteira depende disto)
create or replace function public.current_app_role()
returns public.app_role
language sql stable security definer set search_path = public as $$
  select p.role from public.profiles p join auth.users u on u.id = p.id
   where p.id = auth.uid() and p.ativo and public.email_institucional(u.email)
$$;

-- ---------------------------------------------------------------- permissões das funções
revoke execute on function public.pauta_excluir(uuid, text), public.pauta_restaurar(uuid), public.pautas_lixeira(),
  public.pauta_para_sugestao(uuid), public.pauta_recebida_sugestao(uuid),
  public.pauta_recebida_converter(uuid, text, date, text, text, text, text[], text, text, text, text[]),
  public.prioridade_por_data(date), public.auth_exige_dominio()
  from public, anon;
grant execute on function public.pauta_excluir(uuid, text), public.pauta_restaurar(uuid), public.pautas_lixeira(),
  public.pauta_para_sugestao(uuid), public.pauta_recebida_sugestao(uuid),
  public.pauta_recebida_converter(uuid, text, date, text, text, text, text[], text, text, text, text[]),
  public.prioridade_por_data(date)
  to authenticated;
revoke execute on function public.auth_exige_dominio() from authenticated;

-- Recalcula a prioridade guardada das pautas ativas pela regra nova (sem registrar como edição)
alter table public.pautas disable trigger pautas_audit;
alter table public.pautas disable trigger pautas_stamp;
update public.pautas set nivel = public.prioridade_por_data(data) where status <> 'Publicado';
alter table public.pautas enable trigger pautas_stamp;
alter table public.pautas enable trigger pautas_audit;


-- =============================================================================
-- MIGRAÇÃO 012 (v3.2.1) — excluir respostas recebidas pelo formulário
-- =============================================================================
-- =============================================================================
-- 012 • Excluir respostas recebidas pelo formulário (Sugestões › Formulários)
-- Exclusão lógica: a resposta some da lista da equipe, mas fica guardada no
-- banco com quem excluiu e quando, e o histórico do sistema registra a ação.
-- Idempotente.
-- =============================================================================
alter table public.pautas_recebidas
  add column if not exists excluida_em       timestamptz,
  add column if not exists excluida_por      uuid references auth.users(id) on delete set null,
  add column if not exists excluida_por_nome text;

drop policy if exists pautas_recebidas_select on public.pautas_recebidas;
create policy pautas_recebidas_select on public.pautas_recebidas for select to authenticated
  using ((select public.is_member()) and excluida_em is null);

create or replace function public.pauta_recebida_excluir(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r public.pautas_recebidas;
begin
  if not public.can_edit() then raise exception 'Seu perfil não permite excluir respostas.' using errcode = '42501'; end if;
  select * into r from public.pautas_recebidas where id = p_id for update;
  if not found then raise exception 'Resposta não encontrada.' using errcode = 'P0002'; end if;
  if r.excluida_em is not null then return; end if;
  update public.pautas_recebidas
     set excluida_em = now(), excluida_por = auth.uid(), excluida_por_nome = public._actor_nome()
   where id = p_id;
  perform public.log_event('SUGESTÃO', format('Resposta do formulário "%s" (enviada por %s) excluída por %s.',
    r.titulo, coalesce(r.nome, 'não informado'), public._actor_nome()));
end $$;

revoke execute on function public.pauta_recebida_excluir(uuid) from public, anon;
grant execute on function public.pauta_recebida_excluir(uuid) to authenticated;


-- =============================================================================
-- MIGRAÇÃO 013 (v3.2.2) — formatos de conteúdo por destino
-- =============================================================================
-- =============================================================================
-- 013 • Formatos de conteúdo por destino, numa única demanda
--  pautas.formatos / sugestoes.formatos: { "instagram": ["Reels","Carrossel"], "youtube": ["Vídeo"] }
--  pautas.formato continua como resumo em texto (relatórios e telas antigas), agora até 300 caracteres.
-- Idempotente.
-- =============================================================================
alter table public.pautas    add column if not exists formatos jsonb not null default '{}'::jsonb;
alter table public.sugestoes add column if not exists formatos jsonb not null default '{}'::jsonb;

do $$ declare t text; c text; begin
  foreach t in array array['pautas', 'sugestoes'] loop
    for c in select conname from pg_constraint
              where conrelid = format('public.%I', t)::regclass and contype = 'c'
                and pg_get_constraintdef(oid) ilike '%char_length(formato)%' loop
      execute format('alter table public.%I drop constraint %I', t, c);
    end loop;
    execute format('alter table public.%I add constraint %I check (formato is null or char_length(formato) <= 300)', t, t || '_formato_check');
    begin
      execute format('alter table public.%I add constraint %I check (jsonb_typeof(formatos) = ''object'' and pg_column_size(formatos) <= 4000)', t, t || '_formatos_check');
    exception when duplicate_object then null; end;
  end loop;
end $$;

-- Alterar os formatos também conta como edição no histórico
create or replace function public.audit_pautas()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform public.log_event('CRIAÇÃO', format('Nova pauta criada: "%s" (%s).', new.titulo, to_char(new.data, 'DD/MM/YYYY')));
  elsif tg_op = 'UPDATE' then
    if new.deleted_at is distinct from old.deleted_at then
      return new; -- registrado pelas funções de exclusão/restauração
    end if;
    if new.status is distinct from old.status then
      perform public.log_event('STATUS', format('Status de "%s" alterado de "%s" para "%s".', new.titulo, old.status, new.status));
    end if;
    if (new.titulo, new.data, new.tipo, new.responsaveis, new.formato, new.editoria, new.descricao, new.canais, new.formatos)
       is distinct from
       (old.titulo, old.data, old.tipo, old.responsaveis, old.formato, old.editoria, old.descricao, old.canais, old.formatos) then
      perform public.log_event('EDIÇÃO', format('Pauta "%s" atualizada.', new.titulo));
    end if;
  elsif tg_op = 'DELETE' then
    perform public.log_event('EXCLUSÃO', format('Pauta apagada definitivamente: "%s".', old.titulo));
  end if;
  return coalesce(new, old);
end $$;

-- Mover para Sugestões leva os formatos junto
create or replace function public.pauta_para_sugestao(p_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare p public.pautas; v uuid;
begin
  if not public.can_edit() then raise exception 'Seu perfil não permite mover pautas.' using errcode = '42501'; end if;
  select * into p from public.pautas where id = p_id for update;
  if not found or p.deleted_at is not null then raise exception 'Pauta não encontrada.' using errcode = 'P0002'; end if;
  insert into public.sugestoes (titulo, tipo, formato, formatos, editoria, descricao, canais, origem_pauta_id)
  values (p.titulo, p.tipo, p.formato, p.formatos, p.editoria, p.descricao, p.canais, p.id)
  on conflict (origem_pauta_id) do nothing
  returning id into v;
  if v is null then select id into v from public.sugestoes where origem_pauta_id = p_id; end if;
  update public.pautas set deleted_at = now(), deleted_by = auth.uid(), deleted_by_nome = public._actor_nome(),
         delete_motivo = 'Movida para Sugestões' where id = p_id;
  perform public.log_event('SUGESTÃO', format('Pauta "%s" (%s) saiu do calendário e foi para Sugestões (por %s).',
    p.titulo, to_char(p.data, 'DD/MM/YYYY'), public._actor_nome()));
  return v;
end $$;


-- =============================================================================
-- MIGRAÇÃO 014 (v3.2.6) — destinos e formatos cadastrados pela equipe
-- =============================================================================
-- =============================================================================
-- 014 • Destinos e formatos de conteúdo cadastrados pela equipe
--  canais_personalizados: destinos novos (id estável "c-…", nome exibido)
--  formatos_personalizados: formatos novos ligados a um destino (padrão ou novo)
--  Leitura: toda a equipe. Cadastro: editor ou administrador. Remoção: administrador.
-- Idempotente.
-- =============================================================================
create table if not exists public.canais_personalizados (
  id          text primary key check (id ~ '^c-[a-z0-9]+(-[a-z0-9]+)*$' and char_length(id) between 3 and 40),
  nome        text not null check (char_length(btrim(nome)) between 1 and 40),
  created_by  uuid references auth.users(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now()
);
create unique index if not exists canais_personalizados_nome_uidx on public.canais_personalizados (lower(btrim(nome)));

create table if not exists public.formatos_personalizados (
  id          uuid primary key default gen_random_uuid(),
  canal       text not null check (char_length(canal) between 1 and 40),
  nome        text not null check (char_length(btrim(nome)) between 1 and 40),
  created_by  uuid references auth.users(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now()
);
create unique index if not exists formatos_personalizados_uidx on public.formatos_personalizados (canal, lower(btrim(nome)));

alter table public.canais_personalizados  enable row level security;
alter table public.formatos_personalizados enable row level security;
grant select, insert, delete on public.canais_personalizados  to authenticated;
grant select, insert, delete on public.formatos_personalizados to authenticated;

drop policy if exists canais_personalizados_select on public.canais_personalizados;
create policy canais_personalizados_select on public.canais_personalizados for select to authenticated using ((select public.is_member()));
drop policy if exists canais_personalizados_insert on public.canais_personalizados;
create policy canais_personalizados_insert on public.canais_personalizados for insert to authenticated with check ((select public.can_edit()));
drop policy if exists canais_personalizados_delete on public.canais_personalizados;
create policy canais_personalizados_delete on public.canais_personalizados for delete to authenticated using ((select public.is_admin()));

drop policy if exists formatos_personalizados_select on public.formatos_personalizados;
create policy formatos_personalizados_select on public.formatos_personalizados for select to authenticated using ((select public.is_member()));
drop policy if exists formatos_personalizados_insert on public.formatos_personalizados;
create policy formatos_personalizados_insert on public.formatos_personalizados for insert to authenticated with check ((select public.can_edit()));
drop policy if exists formatos_personalizados_delete on public.formatos_personalizados;
create policy formatos_personalizados_delete on public.formatos_personalizados for delete to authenticated using ((select public.is_admin()));

-- Quem cadastrou e quando (o cliente não escolhe), e registro no histórico
create or replace function public.personalizados_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.created_by := auth.uid();
  new.created_at := now();
  new.nome := regexp_replace(btrim(new.nome), '\s+', ' ', 'g');
  if tg_table_name = 'canais_personalizados' then
    perform public.log_event('NOTA', format('Novo destino cadastrado: "%s".', new.nome));
  else
    perform public.log_event('NOTA', format('Novo formato "%s" cadastrado para o destino %s.', new.nome, new.canal));
  end if;
  return new;
end $$;
drop trigger if exists canais_personalizados_stamp on public.canais_personalizados;
create trigger canais_personalizados_stamp before insert on public.canais_personalizados for each row execute function public.personalizados_stamp();
drop trigger if exists formatos_personalizados_stamp on public.formatos_personalizados;
create trigger formatos_personalizados_stamp before insert on public.formatos_personalizados for each row execute function public.personalizados_stamp();

-- =============================================================================
-- 015 • Sugestões de categorização (histórico do preenchimento automático)
--  Destinos e formatos digitados pelo "+" ficam só na demanda; estas tabelas guardam
--  apenas os nomes já usados, que aparecem como sugestão ao digitar (Tab completa).
--  Excluir uma sugestão só a tira do preenchimento automático: a linha fica marcada
--  como removida (o nome do destino continua aparecendo nas demandas antigas).
--  Registrar: editor ou administrador. Excluir: administrador.
-- Idempotente.
-- =============================================================================
alter table public.canais_personalizados
  add column if not exists removida_em  timestamptz,
  add column if not exists removida_por uuid references auth.users(id) on delete set null;
alter table public.formatos_personalizados
  add column if not exists removida_em  timestamptz,
  add column if not exists removida_por uuid references auth.users(id) on delete set null;

-- Remoção física desativada: só pela função abaixo (preserva o nome nas demandas antigas)
revoke delete on public.canais_personalizados  from authenticated;
revoke delete on public.formatos_personalizados from authenticated;

-- Registra um nome usado (ou reativa um que tinha sido excluído). Sem erro se já existir.
create or replace function public.sugestao_registrar(p_tipo text, p_nome text, p_id text default null, p_canal text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_nome text := regexp_replace(btrim(coalesce(p_nome, '')), '\s+', ' ', 'g');
begin
  if not public.can_edit() then raise exception 'Sem permissão para registrar sugestões.' using errcode = '42501'; end if;
  if char_length(v_nome) not between 1 and 40 then raise exception 'Nome inválido.' using errcode = '22023'; end if;

  if p_tipo = 'destino' then
    if p_id is null or p_id !~ '^c-[a-z0-9]+(-[a-z0-9]+)*$' or char_length(p_id) not between 3 and 40 then
      raise exception 'Identificador de destino inválido.' using errcode = '22023';
    end if;
    update public.canais_personalizados set removida_em = null, removida_por = null
      where (id = p_id or lower(btrim(nome)) = lower(v_nome)) and removida_em is not null;
    if found then
      perform public.log_event('NOTA', format('Sugestão de destino reativada: "%s".', v_nome));
      return;
    end if;
    if exists (select 1 from public.canais_personalizados where id = p_id or lower(btrim(nome)) = lower(v_nome)) then return; end if;
    insert into public.canais_personalizados (id, nome) values (p_id, v_nome);
  elsif p_tipo = 'formato' then
    if char_length(coalesce(p_canal, '')) not between 1 and 40 then raise exception 'Destino inválido.' using errcode = '22023'; end if;
    update public.formatos_personalizados set removida_em = null, removida_por = null
      where canal = p_canal and lower(btrim(nome)) = lower(v_nome) and removida_em is not null;
    if found then
      perform public.log_event('NOTA', format('Sugestão de formato reativada: "%s" (%s).', v_nome, p_canal));
      return;
    end if;
    if exists (select 1 from public.formatos_personalizados where canal = p_canal and lower(btrim(nome)) = lower(v_nome)) then return; end if;
    insert into public.formatos_personalizados (canal, nome) values (p_canal, v_nome);
  else
    raise exception 'Tipo inválido.' using errcode = '22023';
  end if;
end $$;

-- Exclui uma sugestão do preenchimento automático (não mexe nas demandas)
create or replace function public.sugestao_excluir(p_tipo text, p_ref text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_nome text; v_canal text;
begin
  if not public.is_admin() then raise exception 'Somente administradores podem excluir sugestões.' using errcode = '42501'; end if;
  if p_tipo = 'destino' then
    update public.canais_personalizados set removida_em = now(), removida_por = auth.uid()
      where id = p_ref and removida_em is null returning nome into v_nome;
    if v_nome is null then raise exception 'Sugestão não encontrada.' using errcode = 'P0002'; end if;
    perform public.log_event('EXCLUSÃO', format('Sugestão de destino excluída do preenchimento automático: "%s".', v_nome));
  elsif p_tipo = 'formato' then
    update public.formatos_personalizados set removida_em = now(), removida_por = auth.uid()
      where id::text = p_ref and removida_em is null returning nome, canal into v_nome, v_canal;
    if v_nome is null then raise exception 'Sugestão não encontrada.' using errcode = 'P0002'; end if;
    perform public.log_event('EXCLUSÃO', format('Sugestão de formato excluída do preenchimento automático: "%s" (%s).', v_nome, v_canal));
  else
    raise exception 'Tipo inválido.' using errcode = '22023';
  end if;
end $$;

revoke all on function public.sugestao_registrar(text, text, text, text) from public, anon;
revoke all on function public.sugestao_excluir(text, text) from public, anon;
grant execute on function public.sugestao_registrar(text, text, text, text) to authenticated;
grant execute on function public.sugestao_excluir(text, text) to authenticated;

-- =============================================================================
-- 016 • Sugestões de categorização: editores e administradores podem excluir
--  A exclusão só tira o nome do preenchimento automático (não mexe nas demandas)
--  e fica registrada no histórico, por isso segue a mesma regra de quem cadastra.
-- Idempotente.
-- =============================================================================
create or replace function public.sugestao_excluir(p_tipo text, p_ref text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_nome text; v_canal text;
begin
  if not public.can_edit() then raise exception 'Sem permissão para excluir sugestões.' using errcode = '42501'; end if;
  if p_tipo = 'destino' then
    update public.canais_personalizados set removida_em = now(), removida_por = auth.uid()
      where id = p_ref and removida_em is null returning nome into v_nome;
    if v_nome is null then raise exception 'Sugestão não encontrada.' using errcode = 'P0002'; end if;
    perform public.log_event('EXCLUSÃO', format('Sugestão de destino excluída do preenchimento automático: "%s".', v_nome));
  elsif p_tipo = 'formato' then
    update public.formatos_personalizados set removida_em = now(), removida_por = auth.uid()
      where id::text = p_ref and removida_em is null returning nome, canal into v_nome, v_canal;
    if v_nome is null then raise exception 'Sugestão não encontrada.' using errcode = 'P0002'; end if;
    perform public.log_event('EXCLUSÃO', format('Sugestão de formato excluída do preenchimento automático: "%s" (%s).', v_nome, v_canal));
  else
    raise exception 'Tipo inválido.' using errcode = '22023';
  end if;
end $$;
revoke all on function public.sugestao_excluir(text, text) from public, anon;
grant execute on function public.sugestao_excluir(text, text) to authenticated;

-- =============================================================================
-- 017 - Prioridades configuráveis e ações rápidas (duplicar / mover)
--
--  config_prioridade.regras (jsonb) guarda a configuração feita pelos administradores:
--    niveis      [{id, nome, cor, icone, descricao, ate_dias}]  do mais urgente ao menos urgente;
--                ate_dias = até quantos dias antes da data prevista (atrasada conta como 0);
--                o último nível não tem limite (vale para os demais prazos)
--    usar_prazo, usar_classificacao, usar_manual   critérios ligados
--    quente_nivel, fria_nivel                       nível pela classificação (null = não define)
--    precedencia  'mais_urgente' | 'ordem'          quando mais de um critério se aplica
--    ordem        ['manual','classificacao','prazo'] ordem usada em 'ordem'
--    padrao       nível quando nenhum critério define
--  regras = null significa a configuração original (1, 3 e 7 dias, só pelo prazo).
--
--  pautas.nivel_manual: nível escolhido na pauta (só vale com usar_manual).
--  Funções: prioridade_calcular, prioridade_config_salvar, prioridade_config_restaurar,
--           pauta_duplicar, pauta_mover.
-- Idempotente.
-- =============================================================================

-- ---------------------------------------------------------------- colunas
alter table public.config_prioridade add column if not exists regras jsonb;
alter table public.pautas add column if not exists nivel_manual text;
do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid = 'public.pautas'::regclass and contype = 'c'
            and pg_get_constraintdef(oid) ilike '%nivel%' loop
    execute format('alter table public.pautas drop constraint %I', c);
  end loop;
  alter table public.pautas add constraint pautas_nivel_check
    check (char_length(nivel) between 1 and 40 and (nivel_manual is null or char_length(nivel_manual) between 1 and 40));
end $$;

-- ---------------------------------------------------------------- configuração original
create or replace function public.prioridade_regras_padrao()
returns jsonb language sql immutable set search_path = public as $$
  select jsonb_build_object(
    'niveis', jsonb_build_array(
      jsonb_build_object('id','urgente','nome','Urgente','cor','#B91C1C','icone','alerta',  'descricao','Para hoje, amanhã ou com prazo vencido','ate_dias',1),
      jsonb_build_object('id','alta',   'nome','Alta',   'cor','#EA580C','icone','barras-3','descricao','Prazo curto','ate_dias',3),
      jsonb_build_object('id','media',  'nome','Média',  'cor','#EAB308','icone','barras-2','descricao','Prazo moderado','ate_dias',7),
      jsonb_build_object('id','baixa',  'nome','Baixa',  'cor','#1D4ED8','icone','barras-1','descricao','Prazo folgado','ate_dias',null)),
    'usar_prazo', true, 'usar_classificacao', false, 'usar_manual', false,
    'quente_nivel', null, 'fria_nivel', null,
    'precedencia', 'mais_urgente', 'ordem', jsonb_build_array('manual','classificacao','prazo'),
    'padrao', 'media')
$$;

create or replace function public.prioridade_regras()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce((select regras from public.config_prioridade where id = 1), public.prioridade_regras_padrao())
$$;

-- ---------------------------------------------------------------- cálculo (igual ao do app)
create or replace function public.prioridade_calcular(p_data date, p_tipo text, p_manual text)
returns text language plpgsql stable security definer set search_path = public as $$
declare
  r jsonb := public.prioridade_regras();
  niveis jsonb := r -> 'niveis';
  ids text[] := array(select x ->> 'id' from jsonb_array_elements(niveis) x);
  dias int; cand_prazo text; cand_class text; cand_manual text; crit text; melhor int; i int; n jsonb;
begin
  if coalesce((r ->> 'usar_prazo')::boolean, false) and p_data is not null then
    dias := greatest(p_data - (now() at time zone 'America/Sao_Paulo')::date, 0);
    for n in select x from jsonb_array_elements(niveis) x loop
      if n -> 'ate_dias' is null or jsonb_typeof(n -> 'ate_dias') = 'null' or dias <= (n ->> 'ate_dias')::int then
        cand_prazo := n ->> 'id'; exit;
      end if;
    end loop;
  end if;
  if coalesce((r ->> 'usar_classificacao')::boolean, false) then
    cand_class := case when p_tipo = 'QUENTE' then r ->> 'quente_nivel' when p_tipo = 'FRIA' then r ->> 'fria_nivel' end;
    if not (cand_class = any(ids)) then cand_class := null; end if;
  end if;
  if coalesce((r ->> 'usar_manual')::boolean, false) and p_manual = any(ids) then cand_manual := p_manual; end if;

  if coalesce(r ->> 'precedencia', 'mais_urgente') = 'ordem' then
    for crit in select jsonb_array_elements_text(coalesce(r -> 'ordem', '["manual","classificacao","prazo"]'::jsonb)) loop
      if crit = 'manual' and cand_manual is not null then return cand_manual; end if;
      if crit = 'classificacao' and cand_class is not null then return cand_class; end if;
      if crit = 'prazo' and cand_prazo is not null then return cand_prazo; end if;
    end loop;
  else
    melhor := null;
    foreach crit in array array[cand_manual, cand_class, cand_prazo] loop
      if crit is not null then
        i := array_position(ids, crit);
        if melhor is null or i < melhor then melhor := i; end if;
      end if;
    end loop;
    if melhor is not null then return ids[melhor]; end if;
  end if;
  return coalesce(nullif(r ->> 'padrao', ''), ids[array_length(ids, 1)], 'media');
end $$;

-- compatibilidade: chamadas antigas pela data usam a mesma regra
create or replace function public.prioridade_por_data(p_data date)
returns text language sql stable security definer set search_path = public as $$
  select public.prioridade_calcular(p_data, null, null)
$$;

-- ---------------------------------------------------------------- carimbo da pauta
create or replace function public.stamp_pautas()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.titulo := btrim(new.titulo);
  new.canais := coalesce((select array_agg(distinct c order by c) from unnest(coalesce(new.canais, '{}')) c
                           where c is not null and char_length(btrim(c)) between 1 and 40), '{}');
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    new.created_at := now();
    new.criado_por_nome := (select nome from public.profiles where id = auth.uid());
    new.deleted_at := null; new.deleted_by := null; new.deleted_by_nome := null; new.delete_motivo := null;
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    new.criado_por_nome := coalesce(old.criado_por_nome, new.criado_por_nome);
    -- exclusão/restauração e recálculo de prioridades não contam como edição
    if new.deleted_at is distinct from old.deleted_at or current_setting('app.recalculo_prioridade', true) = '1' then
      new.updated_by := old.updated_by;
      new.updated_at := old.updated_at;
      new.nivel := public.prioridade_calcular(new.data, new.tipo, new.nivel_manual);
      return new;
    end if;
  end if;
  new.nivel := public.prioridade_calcular(new.data, new.tipo, new.nivel_manual);
  new.updated_by := auth.uid();
  new.updated_at := now();
  return new;
end $$;

-- ---------------------------------------------------------------- histórico das pautas
-- Duplicar, mover e recalcular registram a própria mensagem
create or replace function public.audit_pautas()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if current_setting('app.acao_rapida', true) = '1' or current_setting('app.recalculo_prioridade', true) = '1' then
    return coalesce(new, old);
  end if;
  if tg_op = 'INSERT' then
    perform public.log_event('CRIAÇÃO', format('Nova pauta criada: "%s" (%s).', new.titulo, to_char(new.data, 'DD/MM/YYYY')));
  elsif tg_op = 'UPDATE' then
    if new.deleted_at is distinct from old.deleted_at then
      return new; -- registrado pelas funções de exclusão/restauração
    end if;
    if new.status is distinct from old.status then
      perform public.log_event('STATUS', format('Status de "%s" alterado de "%s" para "%s".', new.titulo, old.status, new.status));
    end if;
    if (new.titulo, new.data, new.tipo, new.responsaveis, new.formato, new.editoria, new.descricao, new.canais, new.formatos, new.nivel_manual)
       is distinct from
       (old.titulo, old.data, old.tipo, old.responsaveis, old.formato, old.editoria, old.descricao, old.canais, old.formatos, old.nivel_manual) then
      perform public.log_event('EDIÇÃO', format('Pauta "%s" atualizada.', new.titulo));
    end if;
  elsif tg_op = 'DELETE' then
    perform public.log_event('EXCLUSÃO', format('Pauta apagada definitivamente: "%s".', old.titulo));
  end if;
  return coalesce(new, old);
end $$;

-- ---------------------------------------------------------------- recálculo
create or replace function public._prioridade_recalcular()
returns void language plpgsql security definer set search_path = public as $$
begin
  perform set_config('app.recalculo_prioridade', '1', true);
  update public.pautas set nivel = nivel where deleted_at is null and status <> 'Publicado';
  perform set_config('app.recalculo_prioridade', '0', true);
end $$;

-- ---------------------------------------------------------------- salvar / restaurar (só administradores)
create or replace function public.prioridade_config_salvar(p_regras jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  n jsonb; ids text[] := '{}'; ant int := -1; qtd int; pos int := 0; r jsonb;
  icones text[] := array['alerta','barras-1','barras-2','barras-3','flag','bolt','fire','clock','arrow-up','arrow-down','star','circle'];
  ordem jsonb;
begin
  if not public.is_admin() then raise exception 'Somente administradores alteram as prioridades.' using errcode = '42501'; end if;
  if jsonb_typeof(p_regras -> 'niveis') <> 'array' then raise exception 'Níveis inválidos.' using errcode = '22023'; end if;
  qtd := jsonb_array_length(p_regras -> 'niveis');
  if qtd not between 2 and 8 then raise exception 'Use de 2 a 8 níveis de prioridade.' using errcode = '22023'; end if;

  for n in select x from jsonb_array_elements(p_regras -> 'niveis') x loop
    pos := pos + 1;
    if coalesce(n ->> 'id', '') !~ '^[a-z0-9][a-z0-9-]{0,39}$' or (n ->> 'id') = any(ids) then
      raise exception 'Identificador de nível inválido ou repetido.' using errcode = '22023'; end if;
    if char_length(btrim(coalesce(n ->> 'nome', ''))) not between 1 and 30 then
      raise exception 'Cada nível precisa de um nome com até 30 caracteres.' using errcode = '22023'; end if;
    if coalesce(n ->> 'cor', '') !~ '^#[0-9A-Fa-f]{6}$' then raise exception 'Cor inválida no nível "%".', n ->> 'nome' using errcode = '22023'; end if;
    if not (coalesce(n ->> 'icone', '') = any(icones)) then raise exception 'Ícone inválido no nível "%".', n ->> 'nome' using errcode = '22023'; end if;
    if char_length(coalesce(n ->> 'descricao', '')) > 200 then raise exception 'Descrição longa demais no nível "%".', n ->> 'nome' using errcode = '22023'; end if;
    if pos < qtd then
      if jsonb_typeof(n -> 'ate_dias') <> 'number' or (n ->> 'ate_dias')::numeric <> trunc((n ->> 'ate_dias')::numeric)
         or (n ->> 'ate_dias')::int not between 0 and 365 or (n ->> 'ate_dias')::int <= ant then
        raise exception 'Os dias precisam crescer do nível mais urgente para o menos urgente (0 a 365).' using errcode = '22023';
      end if;
      ant := (n ->> 'ate_dias')::int;
    end if;
    ids := ids || (n ->> 'id');
  end loop;

  if not (coalesce((p_regras ->> 'usar_prazo')::boolean, false) or coalesce((p_regras ->> 'usar_classificacao')::boolean, false)
          or coalesce((p_regras ->> 'usar_manual')::boolean, false)) then
    raise exception 'Escolha pelo menos um critério.' using errcode = '22023';
  end if;
  if p_regras ->> 'quente_nivel' is not null and not ((p_regras ->> 'quente_nivel') = any(ids)) then raise exception 'Nível da pauta quente inválido.' using errcode = '22023'; end if;
  if p_regras ->> 'fria_nivel'   is not null and not ((p_regras ->> 'fria_nivel') = any(ids))   then raise exception 'Nível da pauta fria inválido.' using errcode = '22023'; end if;
  if not (coalesce(p_regras ->> 'padrao', '') = any(ids)) then raise exception 'Nível padrão inválido.' using errcode = '22023'; end if;
  if coalesce(p_regras ->> 'precedencia', '') not in ('mais_urgente', 'ordem') then raise exception 'Regra de precedência inválida.' using errcode = '22023'; end if;
  ordem := coalesce(p_regras -> 'ordem', '[]'::jsonb);
  if jsonb_typeof(ordem) <> 'array' or jsonb_array_length(ordem) <> 3
     or not (ordem @> '["manual","classificacao","prazo"]'::jsonb) then
    raise exception 'Ordem dos critérios inválida.' using errcode = '22023';
  end if;

  r := jsonb_build_object(
    'niveis', (select jsonb_agg(jsonb_build_object('id', x ->> 'id', 'nome', btrim(x ->> 'nome'), 'cor', upper(x ->> 'cor'),
                 'icone', x ->> 'icone', 'descricao', btrim(coalesce(x ->> 'descricao', '')),
                 'ate_dias', case when ord < qtd then (x ->> 'ate_dias')::int end) order by ord)
               from jsonb_array_elements(p_regras -> 'niveis') with ordinality t(x, ord)),
    'usar_prazo', coalesce((p_regras ->> 'usar_prazo')::boolean, false),
    'usar_classificacao', coalesce((p_regras ->> 'usar_classificacao')::boolean, false),
    'usar_manual', coalesce((p_regras ->> 'usar_manual')::boolean, false),
    'quente_nivel', p_regras -> 'quente_nivel', 'fria_nivel', p_regras -> 'fria_nivel',
    'precedencia', p_regras ->> 'precedencia', 'ordem', ordem, 'padrao', p_regras ->> 'padrao');

  update public.config_prioridade set regras = r where id = 1;
  if not found then insert into public.config_prioridade (id, regras) values (1, r); end if;

  -- nível manual que deixou de existir volta para o automático
  perform set_config('app.recalculo_prioridade', '1', true);
  update public.pautas set nivel_manual = null where nivel_manual is not null and not (nivel_manual = any(ids));
  perform public._prioridade_recalcular();

  perform public.log_event('HIERARQUIA', format('Configuração de prioridades alterada por %s: níveis %s; critérios: %s.',
    public._actor_nome(),
    (select string_agg(x ->> 'nome', ', ' order by ord) from jsonb_array_elements(r -> 'niveis') with ordinality t(x, ord)),
    concat_ws(', ', case when (r ->> 'usar_prazo')::boolean then 'prazo' end,
                    case when (r ->> 'usar_classificacao')::boolean then 'classificação' end,
                    case when (r ->> 'usar_manual')::boolean then 'manual' end)));
  return r;
end $$;

create or replace function public.prioridade_config_restaurar()
returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Somente administradores alteram as prioridades.' using errcode = '42501'; end if;
  update public.config_prioridade set regras = null, urgente_ate = 1, alta_ate = 3, media_ate = 7 where id = 1;
  perform public._prioridade_recalcular();
  perform public.log_event('HIERARQUIA', format('Configuração de prioridades restaurada para o padrão do sistema por %s.', public._actor_nome()));
  return public.prioridade_regras_padrao();
end $$;

-- ---------------------------------------------------------------- ações rápidas (menu do botão direito)
create or replace function public.pauta_duplicar(p_id uuid, p_data date)
returns uuid
language plpgsql security definer set search_path = public as $$
declare p public.pautas; v uuid;
begin
  if not public.can_edit() then raise exception 'Seu perfil não permite duplicar pautas.' using errcode = '42501'; end if;
  if p_data is null then raise exception 'Escolha a data da cópia.' using errcode = '22023'; end if;
  select * into p from public.pautas where id = p_id and deleted_at is null;
  if not found then raise exception 'Pauta não encontrada.' using errcode = 'P0002'; end if;
  perform set_config('app.acao_rapida', '1', true);
  insert into public.pautas (titulo, data, tipo, prioridade, status, responsaveis, formato, editoria, descricao, canais, formatos, nivel_manual)
  values (p.titulo, p_data, p.tipo, p.prioridade, case when p.status = 'Publicado' then 'A Fazer' else p.status end,
          p.responsaveis, p.formato, p.editoria, p.descricao, p.canais, p.formatos, p.nivel_manual)
  returning id into v;
  perform set_config('app.acao_rapida', '0', true);
  perform public.log_event('CRIAÇÃO', format('Pauta "%s" duplicada de %s para %s.', p.titulo, to_char(p.data, 'DD/MM/YYYY'), to_char(p_data, 'DD/MM/YYYY')));
  return v;
end $$;

create or replace function public.pauta_mover(p_id uuid, p_data date)
returns void
language plpgsql security definer set search_path = public as $$
declare p public.pautas;
begin
  if not public.can_edit() then raise exception 'Seu perfil não permite mover pautas.' using errcode = '42501'; end if;
  if p_data is null then raise exception 'Escolha a nova data.' using errcode = '22023'; end if;
  select * into p from public.pautas where id = p_id and deleted_at is null for update;
  if not found then raise exception 'Pauta não encontrada.' using errcode = 'P0002'; end if;
  if p.data = p_data then return; end if;
  perform set_config('app.acao_rapida', '1', true);
  update public.pautas set data = p_data where id = p_id;
  perform set_config('app.acao_rapida', '0', true);
  perform public.log_event('EDIÇÃO', format('Pauta "%s" movida de %s para %s.', p.titulo, to_char(p.data, 'DD/MM/YYYY'), to_char(p_data, 'DD/MM/YYYY')));
end $$;

-- ---------------------------------------------------------------- permissões
revoke all on function public.prioridade_regras_padrao() from public, anon;
revoke all on function public.prioridade_regras() from public, anon;
revoke all on function public.prioridade_calcular(date, text, text) from public, anon;
revoke all on function public._prioridade_recalcular() from public, anon, authenticated;
revoke all on function public.prioridade_config_salvar(jsonb) from public, anon;
revoke all on function public.prioridade_config_restaurar() from public, anon;
revoke all on function public.pauta_duplicar(uuid, date) from public, anon;
revoke all on function public.pauta_mover(uuid, date) from public, anon;
grant execute on function public.prioridade_regras_padrao() to authenticated;
grant execute on function public.prioridade_regras() to authenticated;
grant execute on function public.prioridade_calcular(date, text, text) to authenticated;
grant execute on function public.prioridade_config_salvar(jsonb) to authenticated;
grant execute on function public.prioridade_config_restaurar() to authenticated;
grant execute on function public.pauta_duplicar(uuid, date) to authenticated;
grant execute on function public.pauta_mover(uuid, date) to authenticated;

-- a equipe vê a mudança na hora
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'config_prioridade') then
    alter publication supabase_realtime add table public.config_prioridade;
  end if;
exception when undefined_object then null;
end $$;

select public._prioridade_recalcular();
