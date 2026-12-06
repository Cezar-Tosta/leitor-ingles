-- Leitor de Inglês: tabelas (prefixo ingles_) e regras de acesso.
-- Cada usuário só enxerga e altera as próprias linhas (Row Level Security).
-- Pode ser executado mais de uma vez sem problemas.

create table if not exists public.ingles_textos (
  id         bigint generated always as identity primary key,
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  num        integer not null,
  titulo     text not null,
  conteudo   text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.ingles_palavras (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  term        text not null,
  translation text not null default '',
  meaning     text not null default '',
  notes       text not null default '',
  learned     boolean not null default false,
  reviews     integer not null default 0,
  correct     integer not null default 0,
  last_review timestamptz,
  created_at  timestamptz not null default now()
);
create unique index if not exists ingles_palavras_user_term
  on public.ingles_palavras (user_id, lower(term));

create table if not exists public.ingles_contextos (
  id         bigint generated always as identity primary key,
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  palavra_id bigint not null references public.ingles_palavras(id) on delete cascade,
  sentence   text not null,
  source     text not null default '',
  created_at timestamptz not null default now(),
  unique (palavra_id, sentence)
);
create index if not exists ingles_contextos_palavra on public.ingles_contextos (palavra_id);

-- Segurança
alter table public.ingles_textos    enable row level security;
alter table public.ingles_palavras  enable row level security;
alter table public.ingles_contextos enable row level security;

revoke all on public.ingles_textos, public.ingles_palavras, public.ingles_contextos from anon;
grant select, insert, update, delete
  on public.ingles_textos, public.ingles_palavras, public.ingles_contextos to authenticated;

drop policy if exists "dono" on public.ingles_textos;
create policy "dono" on public.ingles_textos
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists "dono" on public.ingles_palavras;
create policy "dono" on public.ingles_palavras
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists "dono" on public.ingles_contextos;
create policy "dono" on public.ingles_contextos
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
