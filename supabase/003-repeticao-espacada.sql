-- Leitor de Inglês — atualização 3: repetição espaçada, palavras conhecidas e dias de estudo.
-- Pode ser executado mais de uma vez sem problemas. Não altera nada fora das tabelas ingles_*.

-- Agendamento de cada palavra (algoritmo estilo Anki)
alter table public.ingles_palavras add column if not exists due           timestamptz not null default now();
alter table public.ingles_palavras add column if not exists interval_days real        not null default 0;
alter table public.ingles_palavras add column if not exists ease          real        not null default 2.5;
alter table public.ingles_palavras add column if not exists lapses        integer     not null default 0;

-- Palavras que você já conhece (para calcular quanto de cada texto você entende)
create table if not exists public.ingles_conhecidas (
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  palavra    text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, palavra)
);

-- Um registro por dia de estudo (meta diária e sequência de dias)
create table if not exists public.ingles_dias (
  user_id  uuid not null default auth.uid() references auth.users(id) on delete cascade,
  dia      date not null,
  revisoes integer not null default 0,
  acertos  integer not null default 0,
  primary key (user_id, dia)
);

alter table public.ingles_conhecidas enable row level security;
alter table public.ingles_dias       enable row level security;
revoke all on public.ingles_conhecidas, public.ingles_dias from anon;
grant select, insert, update, delete on public.ingles_conhecidas, public.ingles_dias to authenticated;

drop policy if exists "dono" on public.ingles_conhecidas;
create policy "dono" on public.ingles_conhecidas
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists "dono" on public.ingles_dias;
create policy "dono" on public.ingles_dias
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
