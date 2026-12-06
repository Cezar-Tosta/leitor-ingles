-- Leitor de Inglês — atualização 2: classe gramatical e frases criadas nos exercícios.
-- Pode ser executado mais de uma vez sem problemas. Não altera nada fora das tabelas ingles_*.

alter table public.ingles_palavras add column if not exists pos text not null default '';

create table if not exists public.ingles_frases (
  id         bigint generated always as identity primary key,
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  palavra_id bigint not null references public.ingles_palavras(id) on delete cascade,
  frase      text not null,
  traducao   text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists ingles_frases_palavra on public.ingles_frases (palavra_id);

alter table public.ingles_frases enable row level security;
revoke all on public.ingles_frases from anon;
grant select, insert, update, delete on public.ingles_frases to authenticated;

drop policy if exists "dono" on public.ingles_frases;
create policy "dono" on public.ingles_frases
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
