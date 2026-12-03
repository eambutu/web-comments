-- Folders group a person's saved documents in the My Pages drawer. Folders can hold other
-- folders. A folder belongs to one account and can only hold that account's documents: the
-- composite key below makes a document and its folder share an owner. Other file types (a
-- canvas, later) get their own folder_id column with the same composite key.

create table public.wc_folders (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references auth.users(id) on delete cascade,
  parent_id uuid,
  name text not null check (char_length(btrim(name)) between 1 and 120 and name = btrim(name)),
  created_at timestamptz not null default now(),
  unique (id, owner),
  foreign key (parent_id, owner) references public.wc_folders(id, owner) on delete cascade,
  check (parent_id is null or parent_id <> id)
);
create index wc_folders_owner on public.wc_folders(owner, parent_id);
alter table public.wc_folders enable row level security;
revoke all on public.wc_folders from public, anon, authenticated;
grant select, insert, delete on public.wc_folders to authenticated;
grant update (name, parent_id) on public.wc_folders to authenticated;

-- Folders are the signed-in person's own. Assistants connected over MCP cannot change them.
create policy wc_read_own_folders on public.wc_folders for select to authenticated
  using (owner = (select auth.uid()));
create policy wc_add_own_folders on public.wc_folders for insert to authenticated
  with check (owner = (select auth.uid()) and not ((select auth.jwt()) ? 'client_id'));
create policy wc_change_own_folders on public.wc_folders for update to authenticated
  using (owner = (select auth.uid()) and not ((select auth.jwt()) ? 'client_id'))
  with check (owner = (select auth.uid()));
create policy wc_remove_own_folders on public.wc_folders for delete to authenticated
  using (owner = (select auth.uid()) and not ((select auth.jwt()) ? 'client_id'));

-- A folder cannot move into itself or into a folder inside it.
create function wc_library_api.check_folder_cycle() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.parent_id is not null and exists (
    with recursive up(id, parent_id) as (
      select f.id, f.parent_id from public.wc_folders f where f.id = new.parent_id
      union all
      select f.id, f.parent_id from public.wc_folders f join up on f.id = up.parent_id
    ) select from up where up.id = new.id
  ) then raise exception 'A folder cannot move inside itself.'; end if;
  return new;
end;
$$;
create trigger wc_folders_no_cycle before insert or update of parent_id on public.wc_folders
  for each row execute function wc_library_api.check_folder_cycle();

-- A document sits at the top level (null) or in one of its owner's folders.
alter table public.wc_library add column folder_id uuid;
alter table public.wc_library add constraint wc_library_folder
  foreign key (folder_id, owner) references public.wc_folders(id, owner) on delete set null (folder_id);
create index wc_library_folder on public.wc_library(folder_id) where folder_id is not null;
grant update (folder_id) on public.wc_library to authenticated;

-- Deleting a folder keeps what was in it: its documents and folders move up one level.
create function public.wc_remove_folder(folder uuid)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  parent uuid;
begin
  select f.parent_id into parent from public.wc_folders f where f.id = folder;
  if not found then raise exception 'Folder not found.'; end if;
  update public.wc_library set folder_id = parent where folder_id = folder;
  update public.wc_folders set parent_id = parent where parent_id = folder;
  delete from public.wc_folders where id = folder;
end;
$$;
revoke all on function public.wc_remove_folder(uuid) from public, anon, authenticated;
grant execute on function public.wc_remove_folder(uuid) to authenticated;
