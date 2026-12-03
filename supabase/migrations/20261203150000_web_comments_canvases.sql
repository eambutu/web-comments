-- Canvases: tldraw drawings that live in the library next to saved pages.
-- The browser edits a canvas with the tldraw SDK and saves the store snapshot here.
-- An assistant connected over MCP reads and edits the same snapshot (server/canvas.ts),
-- so a person can ask Claude, ChatGPT or Gemini to draw on a canvas.
-- Every save bumps revision; a save that started from an older revision is refused,
-- and the writer merges the newer snapshot before trying again.

create table public.wc_canvases (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null default 'Untitled canvas'
    check (char_length(title) between 1 and 300 and title = btrim(title)),
  -- A tldraw store snapshot: {"store": {id: record}, "schema": {...}}. Null until first saved.
  document jsonb check (document is null or (jsonb_typeof(document) = 'object' and octet_length(document::text) <= 3000000)),
  revision integer not null default 0,
  -- The browser's latest picture of the canvas, so an assistant can look at it.
  preview text check (preview is null or (preview ~ '^data:image/(png|jpeg|webp);base64,' and octet_length(preview) <= 600000)),
  preview_revision integer,
  -- The assistant that made the latest edit, shown in the drawer until the person opens the canvas.
  ai_edited_by text check (ai_edited_by is null or char_length(ai_edited_by) between 1 and 60),
  ai_edited_at timestamptz,
  seen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index wc_canvases_owner_recent on public.wc_canvases(owner, updated_at desc, id);
alter table public.wc_canvases enable row level security;
revoke all on public.wc_canvases from public, anon, authenticated;
grant select, delete on public.wc_canvases to authenticated;
grant update (title) on public.wc_canvases to authenticated;
create policy wc_read_own_canvas on public.wc_canvases for select to authenticated
  using (owner = (select auth.uid()));
create policy wc_rename_own_canvas on public.wc_canvases for update to authenticated
  using (owner = (select auth.uid()) and not ((select auth.jwt()) ? 'client_id'))
  with check (owner = (select auth.uid()));
create policy wc_remove_own_canvas on public.wc_canvases for delete to authenticated
  using (owner = (select auth.uid()) and not ((select auth.jwt()) ? 'client_id'));

alter publication supabase_realtime add table public.wc_canvases;

create schema wc_canvas_api;
revoke all on schema wc_canvas_api from public;
grant usage on schema wc_canvas_api to authenticated;

-- Shared by the browser and assistant writers. Returns the new revision.
create function wc_canvas_api.write(p_account uuid, p_canvas uuid, p_document jsonb, p_base integer, p_agent text)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  current integer;
begin
  if p_document is null or jsonb_typeof(p_document) <> 'object' or jsonb_typeof(p_document->'store') <> 'object'
    or jsonb_typeof(p_document->'schema') <> 'object' then
    raise exception 'Invalid canvas document.';
  end if;
  if octet_length(p_document::text) > 3000000 then
    raise exception 'This canvas is too large to save (3 MB limit).';
  end if;
  select revision into current from public.wc_canvases where id = p_canvas and owner = p_account for update;
  if not found then raise exception 'Canvas not found.'; end if;
  if p_base is distinct from current then
    raise exception 'Canvas changed: revision % is newer than %.', current, p_base;
  end if;
  update public.wc_canvases set document = p_document, revision = current + 1, updated_at = now(),
    ai_edited_by = case when p_agent is null then ai_edited_by else p_agent end,
    ai_edited_at = case when p_agent is null then ai_edited_at else now() end
    where id = p_canvas;
  return current + 1;
end;
$$;
revoke all on function wc_canvas_api.write(uuid, uuid, jsonb, integer, text) from public;

-- Browser RPCs. OAuth (assistant) sessions use the review functions below instead.
create function public.wc_create_canvas(title text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  created uuid;
begin
  if auth.uid() is null or auth.jwt() ? 'client_id' then raise exception 'A signed-in account is required.'; end if;
  insert into public.wc_canvases(owner, title, seen_at)
    values (auth.uid(), coalesce(nullif(left(btrim(title), 300), ''), 'Untitled canvas'), now())
    returning id into created;
  return created;
end;
$$;

create function public.wc_save_canvas(canvas uuid, document jsonb, base_revision integer)
returns integer language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or auth.jwt() ? 'client_id' then raise exception 'A signed-in account is required.'; end if;
  return wc_canvas_api.write(auth.uid(), canvas, document, base_revision, null);
end;
$$;

create function public.wc_set_canvas_preview(canvas uuid, preview text, preview_revision integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or auth.jwt() ? 'client_id' then raise exception 'A signed-in account is required.'; end if;
  update public.wc_canvases c set preview = wc_set_canvas_preview.preview,
    preview_revision = wc_set_canvas_preview.preview_revision
    where c.id = canvas and c.owner = auth.uid()
      and wc_set_canvas_preview.preview_revision <= c.revision
      and (c.preview_revision is null or c.preview_revision <= wc_set_canvas_preview.preview_revision);
end;
$$;

-- Opening a canvas clears its "AI edited" dot.
create function public.wc_mark_canvas_seen(canvas uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or auth.jwt() ? 'client_id' then raise exception 'A signed-in account is required.'; end if;
  update public.wc_canvases set seen_at = now() where id = canvas and owner = auth.uid();
end;
$$;

revoke all on function public.wc_create_canvas(text), public.wc_save_canvas(uuid, jsonb, integer),
  public.wc_set_canvas_preview(uuid, text, integer), public.wc_mark_canvas_seen(uuid) from public, anon;
grant execute on function public.wc_create_canvas(text), public.wc_save_canvas(uuid, jsonb, integer),
  public.wc_set_canvas_preview(uuid, text, integer), public.wc_mark_canvas_seen(uuid) to authenticated;

-- Assistant (MCP) RPCs. wc_review_api.account_id() requires an OAuth session.
create function public.wc_review_list_canvases()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  account uuid := wc_review_api.account_id();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('canvas_id', id, 'title', title, 'revision', revision,
      'updated_at', updated_at) order by updated_at desc, id)
    from (select * from public.wc_canvases where owner = account order by updated_at desc, id limit 200) c), '[]'::jsonb);
end;
$$;

create function public.wc_review_read_canvas(p_canvas uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  account uuid := wc_review_api.account_id();
  result jsonb;
begin
  select jsonb_build_object('canvas_id', id, 'title', title, 'revision', revision, 'document', document,
      'preview', preview, 'preview_revision', preview_revision)
    into result from public.wc_canvases where id = p_canvas and owner = account;
  if result is null then raise exception 'Canvas not found.'; end if;
  return result;
end;
$$;

create function public.wc_review_write_canvas(p_canvas uuid, p_document jsonb, p_base_revision integer, p_agent text)
returns integer language plpgsql security definer set search_path = '' as $$
begin
  if p_agent is null or char_length(btrim(p_agent)) not between 1 and 60 then
    raise exception 'Use between 1 and 60 characters for the agent name.';
  end if;
  return wc_canvas_api.write(wc_review_api.account_id(), p_canvas, p_document, p_base_revision, btrim(p_agent));
end;
$$;

create function public.wc_review_create_canvas(p_title text, p_agent text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  account uuid := wc_review_api.account_id();
  created uuid;
begin
  if p_title is null or char_length(btrim(p_title)) not between 1 and 300 then
    raise exception 'Use between 1 and 300 characters for the canvas title.';
  end if;
  if p_agent is null or char_length(btrim(p_agent)) not between 1 and 60 then
    raise exception 'Use between 1 and 60 characters for the agent name.';
  end if;
  insert into public.wc_canvases(owner, title, ai_edited_by, ai_edited_at)
    values (account, btrim(p_title), btrim(p_agent), now()) returning id into created;
  return created;
end;
$$;

revoke all on function public.wc_review_list_canvases(), public.wc_review_read_canvas(uuid),
  public.wc_review_write_canvas(uuid, jsonb, integer, text), public.wc_review_create_canvas(text, text) from public, anon;
grant execute on function public.wc_review_list_canvases(), public.wc_review_read_canvas(uuid),
  public.wc_review_write_canvas(uuid, jsonb, integer, text), public.wc_review_create_canvas(text, text) to authenticated;
