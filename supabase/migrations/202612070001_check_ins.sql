begin;

create table public.check_ins (
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null check (id <> ''),
  entry jsonb,
  deleted boolean not null default false,
  primary key (owner_id, id),
  check (
    (deleted and entry is null)
    or (not deleted and entry is not null and jsonb_typeof(entry) = 'object'
        and entry ? 'id' and entry -> 'id' = to_jsonb(id))
  )
);

alter table public.check_ins enable row level security;
revoke all on public.check_ins from public, anon, authenticated;
grant select, insert on public.check_ins to authenticated;
grant update (entry, deleted) on public.check_ins to authenticated;

create policy "Read own check-ins" on public.check_ins
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "Insert own check-ins" on public.check_ins
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "Remove own check-in content" on public.check_ins
  for update to authenticated
  using (owner_id = (select auth.uid()) and not deleted)
  with check (owner_id = (select auth.uid()) and deleted and entry is null);

commit;
