-- Every comment asks for an AI reply by default. wc_messages.question now stores that
-- per-message request flag ("AI will reply here next time"), instead of an @AI text match.
-- A thread is pending when its latest message from a person still requests a reply, has no
-- reply yet, and the thread is open. AI replies name the assistant that wrote them and can link back to its chat.

alter table public.wc_threads
  add column ai_acknowledged_at timestamptz,
  add column seen_at timestamptz;
-- Replies written before this release count as seen, so the library starts calm.
update public.wc_threads set seen_at = now();

alter table public.wc_messages
  add column agent text check (agent is null or length(btrim(agent)) between 1 and 60),
  add column chat_url text check (chat_url is null or (chat_url ~ '^https://' and length(chat_url) <= 2048)),
  add constraint wc_messages_agent_role check (role = 'assistant' or (agent is null and chat_url is null));
comment on column public.wc_messages.question is
  'For a person''s message: whether it asks for an AI reply next time. Defaults to true in wc_add_message.';

drop function public.wc_add_message(uuid, uuid, uuid, jsonb, text, uuid);
create function public.wc_add_message(
  page uuid, version uuid, thread uuid, selection jsonb, message text, message_id uuid, ask_ai boolean default true
) returns uuid language plpgsql security definer set search_path = '' as $$
declare target uuid := thread;
begin
  if auth.uid() is null or auth.jwt() ? 'client_id' then raise exception 'Extension session required'; end if;
  perform 1 from public.wc_pages where id = page and owner = auth.uid() for update;
  if not found then raise exception 'Page not found'; end if;
  if exists (select from public.wc_messages where id = message_id and page_id = page) then return message_id; end if;
  if target is null then
    if not exists (select from public.wc_versions where id = version and page_id = page)
      or selection is null
      or coalesce(length(selection->>'exact'), 0) not between 1 and 6000
      or octet_length(selection::text) > 32000
    then raise exception 'Invalid selection'; end if;
    insert into public.wc_threads(page_id, version_id, anchor, seen_at) values(page, version, selection, now()) returning id into target;
  else
    update public.wc_threads set resolved = false where id = target and page_id = page;
    if not found then raise exception 'Thread not found'; end if;
  end if;
  insert into public.wc_messages(id, page_id, thread_id, body, role, question)
    values(message_id, page, target, message, 'user', coalesce(ask_ai, true));
  return message_id;
end;
$$;

-- The ghost row's × (false) and "Ask AI to reply" (true).
create function public.wc_set_ai_request(message uuid, state boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or auth.jwt() ? 'client_id' then raise exception 'Extension session required'; end if;
  update public.wc_messages m set question = coalesce(state, false)
    from public.wc_pages p where m.id = message and m.role = 'user' and m.page_id = p.id and p.owner = auth.uid();
  if not found then raise exception 'Comment not found'; end if;
end;
$$;

-- Opening a thread clears its "New AI reply" state.
create function public.wc_mark_thread_seen(thread uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or auth.jwt() ? 'client_id' then raise exception 'Extension session required'; end if;
  update public.wc_threads t set seen_at = now()
    from public.wc_pages p where t.id = thread and t.page_id = p.id and p.owner = auth.uid();
  if not found then raise exception 'Thread not found'; end if;
end;
$$;

-- One row per library document with threads. Row-level security limits it to the caller.
create function public.wc_library_activity()
returns table(page_id uuid, open_threads integer, pending_threads integer,
  waiting boolean, responding boolean, unseen_reply boolean)
language sql stable security invoker set search_path = '' as $$
  with latest as (
    select distinct on (m.thread_id) m.thread_id, m.question
      and not exists (select from public.wc_messages a where a.reply_to = m.id) as requested
    from public.wc_messages m where m.role = 'user' order by m.thread_id, m.created_at desc, m.id desc
  ), threads as (
    select t.page_id, t.resolved,
      not t.resolved and l.requested as pending,
      t.ai_acknowledged_at > now() - interval '10 minutes' as acknowledged,
      not t.resolved and exists (select from public.wc_messages a where a.thread_id = t.id and a.role = 'assistant'
        and a.created_at > coalesce(t.seen_at, '-infinity')) as unseen
    from public.wc_threads t join public.wc_library w on w.page_id = t.page_id
    left join latest l on l.thread_id = t.id
  )
  select page_id, (count(*) filter (where not resolved))::integer, (count(*) filter (where pending))::integer,
    coalesce(bool_or(pending and acknowledged is not true), false),
    coalesce(bool_or(pending and acknowledged), false),
    coalesce(bool_or(unseen), false)
  from threads group by page_id;
$$;

revoke all on function public.wc_add_message(uuid,uuid,uuid,jsonb,text,uuid,boolean),
  public.wc_set_ai_request(uuid,boolean), public.wc_mark_thread_seen(uuid), public.wc_library_activity() from public, anon;
grant execute on function public.wc_add_message(uuid,uuid,uuid,jsonb,text,uuid,boolean),
  public.wc_set_ai_request(uuid,boolean), public.wc_mark_thread_seen(uuid), public.wc_library_activity() to authenticated;

-- Review snapshots: pending follows the per-message request flag and the thread's latest person message.
create or replace function wc_review_api.start_review(p_page uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  account uuid := wc_review_api.account_id();
  result jsonb;
begin
  with page as materialized (
    select p.id, p.source_url, v.id as version_id, v.title, v.kind, v.content_hash,
      v.captured_at, v.complete as extraction_complete, v.extraction_note
    from public.wc_pages p join public.wc_versions v on v.id = p.latest_version
    where p.id = p_page and p.owner = account
  ), review as (
    insert into public.wc_reviews(page_id, version_id)
    select id, version_id from page returning id, created_at
  ), items as (
    select t.created_at as thread_time, t.id as thread_id, 0 as item_type,
      t.created_at as message_time, t.id as message_id, to_jsonb(t) || '{"type":"thread"}'::jsonb as item
    from public.wc_threads t join page on page.id = t.page_id
    union all
    select t.created_at, t.id, 1, m.created_at, m.id, to_jsonb(m) || jsonb_build_object(
      'type', 'message',
      'pending', m.role = 'user' and m.question and a.id is null and not t.resolved and not exists (
        select from public.wc_messages n where n.thread_id = m.thread_id and n.role = 'user'
          and (n.created_at, n.id) > (m.created_at, m.id)),
      'reviewed_version_id', ar.version_id)
    from page join public.wc_messages m on m.page_id = page.id join public.wc_threads t on t.id = m.thread_id
    left join public.wc_messages a on a.reply_to = m.id
    left join public.wc_reviews ar on ar.id = m.review_id
  ), snapshot as (
    insert into public.wc_review_items(review_id, position, item)
    select review.id, row_number() over (order by thread_time, thread_id, item_type, message_time, message_id) - 1, item
    from review cross join items
  )
  select to_jsonb(page) || jsonb_build_object('review_id', review.id, 'comment_snapshot_at', review.created_at)
  into result from page cross join review;
  if result is null then raise exception 'Page not found.'; end if;
  return result;
end;
$$;

create or replace function wc_review_api.read_comments(p_review uuid, p_cursor integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  review public.wc_reviews := wc_review_api.lock_review(p_review);
  items jsonb;
  pending jsonb;
  chunk_end integer;
  done boolean;
begin
  if p_cursor is null or p_cursor < 0 then raise exception 'Invalid comment cursor.'; end if;
  if p_cursor > review.comments_next then raise exception 'Fetch chunks in order.'; end if;
  with chunk as (
    select position, item from public.wc_review_items
    where review_id = review.id and position >= p_cursor order by position limit 3
  )
  select coalesce(jsonb_agg(item order by position) filter (where position < p_cursor::bigint + 2), '[]'),
    coalesce(jsonb_agg(item->'id' order by position)
      filter (where position < p_cursor::bigint + 2 and item->'pending' = 'true'), '[]'),
    count(*) <= 2
  into items, pending, done from chunk;
  chunk_end := p_cursor + jsonb_array_length(items);
  if p_cursor = review.comments_next then
    update public.wc_reviews set comments_next = chunk_end, comments_done = done where id = review.id;
  end if;
  return jsonb_build_object(
    'review_id', review.id, 'items', items, 'pending_comment_ids', pending,
    'next_cursor', case when not done then chunk_end end, 'complete', done
  );
end;
$$;

-- Marks threads as picked up, which shows "AI is responding" in the library for ten minutes
-- or until a reply lands. Idempotent: comments that are not pending are reported as ignored.
create function wc_review_api.acknowledge_threads(p_review uuid, p_comments uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  review public.wc_reviews := wc_review_api.lock_review(p_review);
  acknowledged uuid[];
begin
  if not review.content_done or not review.comments_done then
    raise exception 'Fetch both complete streams before acknowledging comments.';
  end if;
  if p_comments is null or cardinality(p_comments) not between 1 and 500 then
    raise exception 'Acknowledge between 1 and 500 pending comment IDs.';
  end if;
  select coalesce(array_agg(distinct (i.item->>'id')::uuid), '{}') into acknowledged
  from public.wc_review_items i
  where i.review_id = review.id and i.item->>'type' = 'message' and i.item->'pending' = 'true'
    and (i.item->>'id')::uuid = any(p_comments)
    and not exists (select from public.wc_messages a where a.reply_to = (i.item->>'id')::uuid);
  update public.wc_threads t set ai_acknowledged_at = now()
    from public.wc_messages m where m.id = any(acknowledged) and t.id = m.thread_id and t.page_id = review.page_id;
  return jsonb_build_object('review_id', review.id, 'acknowledged_comment_ids', to_jsonb(acknowledged),
    'ignored_comment_ids', to_jsonb(array(select unnest(p_comments) except select unnest(acknowledged))));
end;
$$;

drop function public.wc_post_review_reply(uuid, uuid, text);
drop function wc_review_api.post_reply(uuid, uuid, text);
create function wc_review_api.post_reply(p_review uuid, p_comment uuid, p_body text, p_agent text, p_chat_url text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  review public.wc_reviews := wc_review_api.lock_review(p_review);
  pending boolean;
  reply uuid;
  reviewed_version uuid;
  thread uuid;
begin
  if not (select complete from public.wc_versions where id = review.version_id) then
    raise exception 'Extraction is incomplete. Leave questions pending.';
  end if;
  if not review.content_done or not review.comments_done then
    raise exception 'Fetch both complete streams before posting replies.';
  end if;
  if p_body is null or length(btrim(p_body)) not between 1 and 12000 then
    raise exception 'Use between 1 and 12000 characters for a reply.';
  end if;
  if p_agent is not null and length(btrim(p_agent)) not between 1 and 60 then
    raise exception 'Use between 1 and 60 characters for the agent name.';
  end if;
  if p_chat_url is not null and (p_chat_url !~ '^https://' or length(p_chat_url) > 2048) then
    raise exception 'Use an https chat URL of at most 2048 characters, or leave it out.';
  end if;
  select exists (select from public.wc_review_items where review_id = review.id
    and item @> jsonb_build_object('id', p_comment::text, 'pending', true)) into pending;
  if pending then
    insert into public.wc_messages(page_id, thread_id, body, role, reply_to, review_id, agent, chat_url)
    select page_id, thread_id, p_body, 'assistant', id, review.id, nullif(btrim(p_agent), ''), p_chat_url
    from public.wc_messages
    where id = p_comment and page_id = review.page_id and role = 'user'
    on conflict(reply_to) do nothing returning id, thread_id into reply, thread;
    if found then
      update public.wc_threads set ai_acknowledged_at = null where id = thread;
      return jsonb_build_object('reply_id', reply, 'version_id', review.version_id, 'already_answered', false);
    end if;
  end if;

  select m.id, r.version_id into reply, reviewed_version
  from public.wc_messages m join public.wc_reviews r on r.id = m.review_id
  where m.reply_to = p_comment and m.page_id = review.page_id;
  if found then return jsonb_build_object('reply_id', reply, 'version_id', reviewed_version, 'already_answered', true); end if;
  if pending then raise exception 'Question no longer exists.'; end if;
  raise exception 'Question is not pending in this review snapshot.';
end;
$$;

revoke all on function wc_review_api.acknowledge_threads(uuid, uuid[]),
  wc_review_api.post_reply(uuid, uuid, text, text, text) from public;
grant execute on function wc_review_api.acknowledge_threads(uuid, uuid[]),
  wc_review_api.post_reply(uuid, uuid, text, text, text) to authenticated;

create function public.wc_acknowledge_review_threads(p_review uuid, p_comments uuid[])
returns jsonb language sql set search_path = '' as $$ select wc_review_api.acknowledge_threads(p_review, p_comments) $$;
create function public.wc_post_review_reply(p_review uuid, p_comment uuid, p_body text,
  p_agent text default null, p_chat_url text default null)
returns jsonb language sql set search_path = '' as $$
  select wc_review_api.post_reply(p_review, p_comment, p_body, p_agent, p_chat_url) $$;
revoke all on function public.wc_acknowledge_review_threads(uuid, uuid[]),
  public.wc_post_review_reply(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.wc_acknowledge_review_threads(uuid, uuid[]),
  public.wc_post_review_reply(uuid, uuid, text, text, text) to authenticated;

-- Lets an assistant start from "reply to my comments" without a link.
create function wc_review_api.list_pending()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  account uuid := wc_review_api.account_id();
  result jsonb;
begin
  with latest as (
    select distinct on (m.thread_id) m.thread_id, m.page_id, m.created_at,
      m.question and not exists (select from public.wc_messages a where a.reply_to = m.id) as requested
    from public.wc_messages m join public.wc_pages p on p.id = m.page_id
    where p.owner = account and m.role = 'user'
    order by m.thread_id, m.created_at desc, m.id desc
  ), pending as (
    select l.page_id, count(*) as comments, max(l.created_at) as latest
    from latest l join public.wc_threads t on t.id = l.thread_id
    where l.requested and not t.resolved group by l.page_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('page_id', p.id, 'title', v.title, 'source_url', p.source_url,
    'pending_comments', pending.comments, 'latest_comment_at', pending.latest) order by pending.latest desc), '[]')
  into result
  from (select * from pending order by latest desc limit 50) pending
  join public.wc_pages p on p.id = pending.page_id join public.wc_versions v on v.id = p.latest_version;
  return jsonb_build_object('pages', result);
end;
$$;
revoke all on function wc_review_api.list_pending() from public;
grant execute on function wc_review_api.list_pending() to authenticated;
create function public.wc_list_pending_reviews()
returns jsonb language sql stable set search_path = '' as $$ select wc_review_api.list_pending() $$;
revoke all on function public.wc_list_pending_reviews() from public, anon;
grant execute on function public.wc_list_pending_reviews() to authenticated;
