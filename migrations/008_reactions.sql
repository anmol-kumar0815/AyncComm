-- 008_reactions.sql
-- Emoji reactions, WhatsApp style: everyone in the chat can put one emoji on a message. Picking
-- another replaces it; picking the same one again takes it off. Run after 007 (always run all
-- files in order, see README).

-- What counts as a reaction: a short run of emoji, so not text. One rule, used by the table and the
-- function. (Digits are allowed for keycap emoji like 1️⃣; it must contain something non-ASCII.)
create or replace function public.is_reaction_emoji(p text)
returns boolean
language sql immutable
as $$
  select coalesce(char_length(p) between 1 and 16 and p !~ '[A-Za-z[:space:]]' and p ~ '[^\x01-\x7f]', false)
$$;

create table if not exists public.message_reactions (
  message_id       uuid not null references public.messages(id) on delete cascade,
  user_id          uuid not null references public.profiles(id) on delete cascade,
  -- copied from the message, so the access rule and the realtime filter need no join
  conversation_id  uuid not null references public.conversations(id) on delete cascade,
  -- NULL = taken off. The row stays, so taking a reaction off is an UPDATE: Realtime checks RLS
  -- for inserts and updates, but would send a DELETE to every subscriber of the table.
  emoji            text,
  reacted_at       timestamptz not null default now(),
  primary key (message_id, user_id)
);
create index if not exists message_reactions_conversation_idx on public.message_reactions (conversation_id);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'message_reactions_emoji_chk') then
    alter table public.message_reactions
      add constraint message_reactions_emoji_chk check (emoji is null or public.is_reaction_emoji(emoji));
  end if;
end $$;

-- Read: the people in the conversation. Write: only through react_to_message().
alter table public.message_reactions enable row level security;
drop policy if exists message_reactions_select on public.message_reactions;
create policy message_reactions_select on public.message_reactions
  for select to authenticated using (public.is_conversation_member(conversation_id));
revoke all on public.message_reactions from anon, authenticated;
grant select on public.message_reactions to authenticated;

-- Put my reaction on a message (replacing my previous one), or take it off with NULL / ''.
-- Errors: message_not_found | not_reactable (deleted) | invalid_reaction
create or replace function public.react_to_message(p_message_id uuid, p_emoji text)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  m public.messages;
  e text := nullif(btrim(coalesce(p_emoji, '')), '');
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into m from public.messages where id = p_message_id;
  if not found or not public.is_conversation_member(m.conversation_id) then
    raise exception 'message_not_found' using errcode = 'P0002';
  end if;

  if e is null then -- taking it off; nothing to do if there isn't one
    update public.message_reactions set emoji = null, reacted_at = now()
    where message_id = m.id and user_id = auth.uid() and emoji is not null;
    return;
  end if;

  if m.deleted_at is not null then raise exception 'not_reactable' using errcode = '22023'; end if;
  if not public.is_reaction_emoji(e) then raise exception 'invalid_reaction' using errcode = '22023'; end if;

  insert into public.message_reactions (message_id, user_id, conversation_id, emoji)
  values (m.id, auth.uid(), m.conversation_id, e)
  on conflict (message_id, user_id) do update
    set emoji = excluded.emoji, reacted_at = now()
    where message_reactions.emoji is distinct from excluded.emoji; -- same emoji again: no change, no event
end;
$$;
revoke execute on function public.react_to_message(uuid, text) from public, anon;
grant execute on function public.react_to_message(uuid, text) to authenticated;

-- Delete for everyone: as in 007 (content, media and quote go), and its reactions come off too.
create or replace function public.delete_message(p_message_id uuid)
returns text
language plpgsql security definer
set search_path = public
as $$
declare m public.messages;
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  select * into m from public.messages where id = p_message_id and sender_id = auth.uid() for update;
  if not found then raise exception 'message_not_found' using errcode = 'P0002'; end if;
  if m.deleted_at is not null then return null; end if;

  update public.messages
  set deleted_at = now(), content = null, media_path = null, media_mime = null,
      media_duration_ms = null, media_width = null, media_height = null, reply_to_id = null
  where id = m.id;
  update public.message_reactions set emoji = null, reacted_at = now()
  where message_id = m.id and emoji is not null;
  return m.media_path;
end;
$$;
revoke execute on function public.delete_message(uuid) from public, anon;
grant execute on function public.delete_message(uuid) to authenticated;

-- Realtime: reactions appear on the other person's screen as they're added or taken off.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'message_reactions') then
    alter publication supabase_realtime add table public.message_reactions;
  end if;
end $$;
