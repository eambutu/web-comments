-- Page summaries. When a person shares a page link with their AI assistant, the assistant
-- writes a summary first (from the account's summary prompt), then replies to comments.
-- The summary shows in its own tab, and people comment on it like on the page: a thread
-- with summary_id quotes the summary text instead of the saved page.

create table public.wc_summaries (
  id uuid primary key default gen_random_uuid(),
  page_id uuid not null references public.wc_pages(id) on delete cascade,
  version_id uuid not null references public.wc_versions(id),
  review_id uuid not null unique references public.wc_reviews(id),
  body text not null check (length(btrim(body)) between 1 and 20000),
  -- The prompt the assistant was given, so a later prompt edit does not rewrite history.
  prompt text not null check (length(prompt) between 1 and 4000),
  agent text check (agent is null or length(btrim(agent)) between 1 and 60),
  chat_url text check (chat_url is null or (chat_url ~ '^https://' and length(chat_url) <= 2048)),
  created_at timestamptz not null default now()
);
create index on public.wc_summaries(page_id, created_at desc);
alter table public.wc_summaries enable row level security;
revoke all on public.wc_summaries from public, anon, authenticated;
grant select on public.wc_summaries to authenticated;
create policy wc_owner_summary on public.wc_summaries for select to authenticated using
  (exists (select from public.wc_pages p where p.id = page_id));

-- A custom summary prompt per account. No row means the built-in default (shared/summary-prompt.ts).
create table public.wc_summary_settings (
  owner uuid primary key references auth.users(id) on delete cascade,
  prompt text not null check (length(btrim(prompt)) between 1 and 4000),
  updated_at timestamptz not null default now()
);
alter table public.wc_summary_settings enable row level security;
revoke all on public.wc_summary_settings from public, anon, authenticated;
grant select on public.wc_summary_settings to authenticated;
create policy wc_own_summary_settings on public.wc_summary_settings for select to authenticated
  using (owner = (select auth.uid()));

-- A page wants a summary when it has none, or when the person asked for a new one after the latest.
alter table public.wc_pages add column summary_requested_at timestamptz;
alter table public.wc_threads add column summary_id uuid references public.wc_summaries(id) on delete cascade;
create index on public.wc_threads(summary_id) where summary_id is not null;

alter publication supabase_realtime add table public.wc_summaries;

-- Saves the account's prompt. An empty prompt restores the default.
create function public.wc_set_summary_prompt(prompt text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or auth.jwt() ? 'client_id' then raise exception 'Extension session required'; end if;
  if prompt is null or btrim(prompt) = '' then
    delete from public.wc_summary_settings where owner = auth.uid();
    return;
  end if;
  if length(btrim(prompt)) > 4000 then raise exception 'Use at most 4000 characters for the summary prompt.'; end if;
  insert into public.wc_summary_settings(owner, prompt) values(auth.uid(), btrim(prompt))
  on conflict(owner) do update set prompt = excluded.prompt, updated_at = now();
end;
$$;

-- "Ask for a new summary": the next review writes one again.
create function public.wc_request_summary(page uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or auth.jwt() ? 'client_id' then raise exception 'Extension session required'; end if;
  update public.wc_pages set summary_requested_at = now() where id = page and owner = auth.uid();
  if not found then raise exception 'Page not found'; end if;
end;
$$;

-- Starts a comment thread on a passage of a summary.
create function public.wc_add_summary_comment(page uuid, summary uuid, selection jsonb, message text, message_id uuid,
  ask_ai boolean default true)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  target uuid;
  pinned uuid;
begin
  if auth.uid() is null or auth.jwt() ? 'client_id' then raise exception 'Extension session required'; end if;
  perform 1 from public.wc_pages where id = page and owner = auth.uid() for update;
  if not found then raise exception 'Page not found'; end if;
  if exists (select from public.wc_messages where id = message_id and page_id = page) then return message_id; end if;
  select version_id into pinned from public.wc_summaries where id = summary and page_id = page;
  if not found then raise exception 'Summary not found'; end if;
  if selection is null or selection->>'kind' <> 'html'
    or coalesce(length(selection->>'exact'), 0) not between 1 and 6000
    or octet_length(selection::text) > 32000
  then raise exception 'Invalid selection'; end if;
  insert into public.wc_threads(page_id, version_id, anchor, seen_at, summary_id)
    values(page, pinned, selection, now(), summary) returning id into target;
  insert into public.wc_messages(id, page_id, thread_id, body, role, question)
    values(message_id, page, target, message, 'user', coalesce(ask_ai, true));
  return message_id;
end;
$$;

revoke all on function public.wc_set_summary_prompt(text), public.wc_request_summary(uuid),
  public.wc_add_summary_comment(uuid,uuid,jsonb,text,uuid,boolean) from public, anon;
grant execute on function public.wc_set_summary_prompt(text), public.wc_request_summary(uuid),
  public.wc_add_summary_comment(uuid,uuid,jsonb,text,uuid,boolean) to authenticated;

-- What the assistant needs to know about the summary at the start of a review.
-- prompt is null when the account uses the default prompt.
create function wc_review_api.summary_state(p_review uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  account uuid := wc_review_api.account_id();
  result jsonb;
begin
  select jsonb_build_object(
    'summary_pending', s.id is null or coalesce(p.summary_requested_at > s.created_at, false),
    'custom_prompt', (select prompt from public.wc_summary_settings where owner = account),
    'current_summary', case when s.id is not null then jsonb_build_object(
      'summary_id', s.id, 'body', s.body, 'agent', s.agent, 'created_at', s.created_at, 'version_id', s.version_id) end)
  into result
  from public.wc_reviews r join public.wc_pages p on p.id = r.page_id and p.owner = account
  left join lateral (select * from public.wc_summaries x where x.page_id = p.id order by x.created_at desc, x.id desc limit 1) s on true
  where r.id = p_review;
  if result is null then raise exception 'Review not found.'; end if;
  return result;
end;
$$;

-- Saves the summary for a review after the whole document was read. One summary per review:
-- a retry returns the saved one.
create function wc_review_api.post_summary(p_review uuid, p_body text, p_prompt text, p_agent text, p_chat_url text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  review public.wc_reviews := wc_review_api.lock_review(p_review);
  saved public.wc_summaries;
begin
  if not review.content_done then
    raise exception 'Read the complete document before posting a summary.';
  end if;
  if p_body is null or length(btrim(p_body)) not between 1 and 20000 then
    raise exception 'Use between 1 and 20000 characters for a summary.';
  end if;
  if p_agent is not null and length(btrim(p_agent)) not between 1 and 60 then
    raise exception 'Use between 1 and 60 characters for the agent name.';
  end if;
  if p_chat_url is not null and (p_chat_url !~ '^https://' or length(p_chat_url) > 2048) then
    raise exception 'Use an https chat URL of at most 2048 characters, or leave it out.';
  end if;
  insert into public.wc_summaries(page_id, version_id, review_id, body, prompt, agent, chat_url)
  values(review.page_id, review.version_id, review.id, btrim(p_body), left(p_prompt, 4000), nullif(btrim(p_agent), ''), p_chat_url)
  on conflict(review_id) do nothing returning * into saved;
  if found then
    return jsonb_build_object('summary_id', saved.id, 'already_saved', false);
  end if;
  select * into saved from public.wc_summaries where review_id = review.id;
  return jsonb_build_object('summary_id', saved.id, 'already_saved', true);
end;
$$;

revoke all on function wc_review_api.summary_state(uuid),
  wc_review_api.post_summary(uuid, text, text, text, text) from public;
grant execute on function wc_review_api.summary_state(uuid),
  wc_review_api.post_summary(uuid, text, text, text, text) to authenticated;

create function public.wc_review_summary_state(p_review uuid)
returns jsonb language sql stable set search_path = '' as $$ select wc_review_api.summary_state(p_review) $$;
create function public.wc_post_review_summary(p_review uuid, p_body text, p_prompt text,
  p_agent text default null, p_chat_url text default null)
returns jsonb language sql set search_path = '' as $$
  select wc_review_api.post_summary(p_review, p_body, p_prompt, p_agent, p_chat_url) $$;
revoke all on function public.wc_review_summary_state(uuid),
  public.wc_post_review_summary(uuid, text, text, text, text) from public, anon;
grant execute on function public.wc_review_summary_state(uuid),
  public.wc_post_review_summary(uuid, text, text, text, text) to authenticated;
