-- Canvases go into folders like pages: the same composite key keeps a canvas in its owner's folders.
alter table public.wc_canvases add column folder_id uuid;
alter table public.wc_canvases add constraint wc_canvases_folder
  foreign key (folder_id, owner) references public.wc_folders(id, owner) on delete set null (folder_id);
create index wc_canvases_folder on public.wc_canvases(folder_id) where folder_id is not null;
grant update (folder_id) on public.wc_canvases to authenticated;

-- Removing a folder moves its pages, canvases and folders up one level.
create or replace function public.wc_remove_folder(folder uuid)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  parent uuid;
begin
  select f.parent_id into parent from public.wc_folders f where f.id = folder;
  if not found then raise exception 'Folder not found.'; end if;
  update public.wc_library set folder_id = parent where folder_id = folder;
  update public.wc_canvases set folder_id = parent where folder_id = folder;
  update public.wc_folders set parent_id = parent where parent_id = folder;
  delete from public.wc_folders where id = folder;
end;
$$;
