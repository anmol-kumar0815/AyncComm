-- 010_nicknames.sql
-- Nicknames: give a friend a name of your own. Only you see it, and your app shows it instead of
-- the name they chose, everywhere (chat list, chat header, replies, reactions, message info).
-- Run after 009 (always run all files in order, see README).

-- Its own table, not a column on friends: both people can read a friends row, so they would see
-- what you call them.
create table if not exists public.contact_nicknames (
  owner_id    uuid not null references public.profiles(id) on delete cascade, -- who gave the nickname
  contact_id  uuid not null references public.profiles(id) on delete cascade, -- the friend it's for
  -- NULL = removed. The row stays, so removing is an UPDATE: Realtime checks RLS for inserts and
  -- updates, but would send a DELETE to every subscriber of the table (same as message_reactions).
  nickname    text,
  updated_at  timestamptz not null default now(),
  primary key (owner_id, contact_id)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'contact_nicknames_nickname_chk') then
    alter table public.contact_nicknames
      add constraint contact_nicknames_nickname_chk
      check (nickname is null or (char_length(nickname) between 1 and 60 and nickname = btrim(nickname)));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'contact_nicknames_not_self_chk') then
    alter table public.contact_nicknames
      add constraint contact_nicknames_not_self_chk check (owner_id <> contact_id);
  end if;
end $$;

-- Read: only your own nicknames. Write: only through set_contact_nickname().
alter table public.contact_nicknames enable row level security;
drop policy if exists contact_nicknames_select_own on public.contact_nicknames;
create policy contact_nicknames_select_own on public.contact_nicknames
  for select to authenticated using (owner_id = auth.uid());
revoke all on public.contact_nicknames from anon, authenticated;
grant select on public.contact_nicknames to authenticated;

-- Sets (or, with NULL / blank, removes) your nickname for a friend. Runs of whitespace become one
-- space. Returns the nickname as saved, or NULL.
-- Errors are short codes the client turns into plain language: not_a_contact | invalid_nickname
create or replace function public.set_contact_nickname(p_contact_id uuid, p_nickname text)
returns text
language plpgsql security definer
set search_path = public
as $$
declare
  nick text := nullif(btrim(regexp_replace(coalesce(p_nickname, ''), '\s+', ' ', 'g')), '');
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if char_length(nick) > 60 then raise exception 'invalid_nickname' using errcode = '22023'; end if;
  if p_contact_id is null or not public.are_friends(auth.uid(), p_contact_id) then
    raise exception 'not_a_contact' using errcode = 'P0002';
  end if;

  insert into public.contact_nicknames (owner_id, contact_id, nickname, updated_at)
  values (auth.uid(), p_contact_id, nick, now())
  on conflict (owner_id, contact_id) do update set nickname = excluded.nickname, updated_at = excluded.updated_at;
  return nick;
end;
$$;
revoke execute on function public.set_contact_nickname(uuid, text) from public, anon;
grant execute on function public.set_contact_nickname(uuid, text) to authenticated;

-- The chat list now names each friend by your nickname for them, if you gave one. It also returns
-- the nickname and their own name separately, for the screen where you set it.
-- Otherwise the same as in 005.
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
    select cp.conversation_id, cp.last_read_at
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
      and not exists (select 1 from public.message_hidden h where h.message_id = m.id and h.user_id = me.id)
  ) un on true
  order by lm.created_at desc nulls last, lower(coalesce(n.nickname, nullif(p.display_name, ''), p.email))
$$;
revoke execute on function public.get_chat_list() from public, anon;
grant execute on function public.get_chat_list() to authenticated;

-- Realtime: your other tabs and devices pick up a new nickname straight away.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'contact_nicknames') then
    alter publication supabase_realtime add table public.contact_nicknames;
  end if;
end $$;
