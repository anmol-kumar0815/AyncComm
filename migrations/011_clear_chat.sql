-- 011_clear_chat.sql
-- "Clear chat": the red button in the chat header empties a conversation for *you*, in one tap.
-- The other person keeps every message.
--
-- Nothing is deleted. Each person has a cut-off per conversation
-- (conversation_participants.cleared_at); messages sent at or before it are hidden from them,
-- everywhere: history, realtime, quotes, the chat list and its unread count. Every clear is also
-- written to conversation_clears, so a developer can roll it back:
--
--   select restore_cleared_chat('<user id>', '<conversation id>');        -- every clear undone
--   select restore_cleared_chat('<user id>', '<conversation id>', true);  -- only the latest one
--
-- Run after 010 (always run all files in order, see README). Idempotent.

alter table public.conversation_participants add column if not exists cleared_at timestamptz;

-- Audit trail: one row per tap of the button, kept for rollbacks. Each person can read only their
-- own rows (that is what tells their other tabs and devices to clear, over realtime); nobody can
-- write it except clear_conversation / restore_cleared_chat.
create table if not exists public.conversation_clears (
  id                  uuid primary key default gen_random_uuid(),
  conversation_id     uuid not null references public.conversations(id) on delete cascade,
  user_id             uuid not null references public.profiles(id) on delete cascade,
  cleared_at          timestamptz not null default now(),
  previous_cleared_at timestamptz, -- the cut-off before this clear (null = had never cleared)
  restored_at         timestamptz  -- set when a developer rolled this clear back
);
create index if not exists conversation_clears_lookup_idx
  on public.conversation_clears (user_id, conversation_id, cleared_at desc);
alter table public.conversation_clears enable row level security;
drop policy if exists conversation_clears_select_own on public.conversation_clears;
create policy conversation_clears_select_own on public.conversation_clears
  for select to authenticated using (user_id = auth.uid());
revoke all on public.conversation_clears from anon, authenticated;
grant select on public.conversation_clears to authenticated;

-- My cut-off for a conversation; -infinity when I never cleared it (or I'm not in it).
create or replace function public.my_cleared_at(p_conversation_id uuid)
returns timestamptz
language sql stable security definer
set search_path = public
as $$
  select coalesce(
    (select cp.cleared_at from public.conversation_participants cp
     where cp.conversation_id = p_conversation_id and cp.user_id = auth.uid()),
    '-infinity'::timestamptz
  )
$$;
revoke execute on function public.my_cleared_at(uuid) from public, anon;
grant execute on function public.my_cleared_at(uuid) to authenticated;

-- Same as 005, plus: nothing from before my cut-off.
drop policy if exists messages_select on public.messages;
create policy messages_select on public.messages
  for select to authenticated
  using (
    public.is_conversation_member(conversation_id)
    and created_at > public.my_cleared_at(conversation_id)
    and not exists (
      select 1 from public.message_hidden h
      where h.message_id = messages.id and h.user_id = auth.uid()
    )
  );

-- The button. Hides everything up to now from me, logs it, and returns the new cut-off.
create or replace function public.clear_conversation(p_conversation_id uuid)
returns timestamptz
language plpgsql security definer
set search_path = public
as $$
declare
  prev timestamptz;
  cut  timestamptz := now();
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select cp.cleared_at into prev
  from public.conversation_participants cp
  where cp.conversation_id = p_conversation_id and cp.user_id = auth.uid()
  for update;
  if not found then raise exception 'conversation_not_found' using errcode = 'P0002'; end if;
  cut := greatest(cut, prev); -- never moves backwards
  update public.conversation_participants
  set cleared_at = cut
  where conversation_id = p_conversation_id and user_id = auth.uid();
  insert into public.conversation_clears (conversation_id, user_id, cleared_at, previous_cleared_at)
  values (p_conversation_id, auth.uid(), cut, prev);
  return cut;
end;
$$;
revoke execute on function public.clear_conversation(uuid) from public, anon;
grant execute on function public.clear_conversation(uuid) to authenticated;

-- Developer rollback, never callable from the app. Brings the messages back exactly as they are
-- (anything the person deleted "for me" one by one stays hidden; that is a separate thing).
-- p_latest_only: undo just the most recent clear that hasn't been rolled back yet, instead of all.
-- Returns how many clears were undone.
create or replace function public.restore_cleared_chat(p_user_id uuid, p_conversation_id uuid, p_latest_only boolean default false)
returns integer
language plpgsql security definer
set search_path = public
as $$
declare
  latest public.conversation_clears;
  n      integer;
begin
  perform 1 from public.conversation_participants
  where conversation_id = p_conversation_id and user_id = p_user_id
  for update;
  if not found then raise exception 'participant_not_found' using errcode = 'P0002'; end if;

  if p_latest_only then
    select * into latest from public.conversation_clears
    where conversation_id = p_conversation_id and user_id = p_user_id and restored_at is null
    order by cleared_at desc, id desc
    limit 1;
    if not found then return 0; end if;
    update public.conversation_participants set cleared_at = latest.previous_cleared_at
    where conversation_id = p_conversation_id and user_id = p_user_id;
    update public.conversation_clears set restored_at = now() where id = latest.id;
    return 1;
  end if;

  update public.conversation_participants set cleared_at = null
  where conversation_id = p_conversation_id and user_id = p_user_id;
  update public.conversation_clears set restored_at = now()
  where conversation_id = p_conversation_id and user_id = p_user_id and restored_at is null;
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke execute on function public.restore_cleared_chat(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.restore_cleared_chat(uuid, uuid, boolean) to service_role;

-- The chat list (SECURITY DEFINER, so it bypasses RLS) has to apply the cut-off itself, for the
-- last message and for the unread count. Otherwise the same as in 010.
drop function if exists public.get_chat_list();
create function public.get_chat_list()
returns table (
  friend_id                uuid,
  friend_email             text,
  friend_name              text,
  conversation_id          uuid,
  last_message_id          uuid,
  last_message_type        text,
  last_message_content     text,
  last_message_sender_id   uuid,
  last_message_duration_ms integer,
  last_message_at          timestamptz,
  unread_count             integer,
  friend_last_seen_at      timestamptz,
  last_message_deleted     boolean,
  friend_nickname          text,
  friend_profile_name      text
)
language sql stable security definer
set search_path = public
as $$
  with me as (select auth.uid() as id),
  friend_ids as (
    select case when f.user_id = me.id then f.friend_id else f.user_id end as fid
    from public.friends f, me
    where me.id is not null and (f.user_id = me.id or f.friend_id = me.id)
  )
  select
    p.id,
    p.email,
    coalesce(n.nickname, nullif(p.display_name, ''), split_part(p.email, '@', 1)),
    conv.conversation_id,
    lm.id,
    lm.media_type,
    left(lm.content, 200),
    lm.sender_id,
    lm.media_duration_ms,
    lm.created_at,
    coalesce(un.cnt, 0)::integer,
    p.last_seen_at,
    coalesce(lm.deleted_at is not null, false),
    n.nickname,
    coalesce(nullif(p.display_name, ''), split_part(p.email, '@', 1))
  from friend_ids fi
  join public.profiles p on p.id = fi.fid
  cross join me
  left join public.contact_nicknames n on n.owner_id = me.id and n.contact_id = p.id
  left join lateral (
    select cp.conversation_id, cp.last_read_at, coalesce(cp.cleared_at, '-infinity'::timestamptz) as cleared_at
    from public.conversation_participants cp
    join public.conversation_participants cp2
      on cp2.conversation_id = cp.conversation_id and cp2.user_id = p.id
    join public.conversations c on c.id = cp.conversation_id
    where cp.user_id = me.id
    order by c.created_at, c.id
    limit 1
  ) conv on true
  left join lateral (
    select m.id, m.media_type, m.content, m.sender_id, m.media_duration_ms, m.created_at, m.deleted_at
    from public.messages m
    where m.conversation_id = conv.conversation_id
      and m.created_at > conv.cleared_at
      and not exists (select 1 from public.message_hidden h where h.message_id = m.id and h.user_id = me.id)
    order by m.created_at desc, m.id desc
    limit 1
  ) lm on true
  left join lateral (
    select count(*) as cnt
    from public.messages m
    where m.conversation_id = conv.conversation_id
      and m.sender_id <> me.id
      and m.deleted_at is null
      and m.created_at > conv.last_read_at
      and m.created_at > conv.cleared_at
      and not exists (select 1 from public.message_hidden h where h.message_id = m.id and h.user_id = me.id)
  ) un on true
  order by lm.created_at desc nulls last, lower(coalesce(n.nickname, nullif(p.display_name, ''), p.email))
$$;
revoke execute on function public.get_chat_list() from public, anon;
grant execute on function public.get_chat_list() to authenticated;

-- Realtime: clearing in one tab or device empties the chat in all your others at once.
-- (The log table carries this, not conversation_participants: that one has no primary key, and a
--  published table without one can't be updated at all, which would break marking chats read.)
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'conversation_clears') then
    alter publication supabase_realtime add table public.conversation_clears;
  end if;
end $$;
