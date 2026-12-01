-- A person can rename a saved document. The library title overrides the captured title
-- and survives "Save a fresh copy", which replaces only the pinned version.
alter table public.wc_library add column title text
  check (title is null or (char_length(btrim(title)) between 1 and 300 and title = btrim(title)));

grant update (title) on public.wc_library to authenticated;
create policy wc_rename_own_library_source on public.wc_library
  for update to authenticated
  using (owner = (select auth.uid()) and not ((select auth.jwt()) ? 'client_id'))
  with check (owner = (select auth.uid()));
