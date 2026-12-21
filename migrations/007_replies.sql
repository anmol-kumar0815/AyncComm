-- 007_replies.sql
-- Replies: a message can quote an earlier message from the same conversation (swipe right on a
-- message, or Reply in its options). Run after 006 (always run all files in order, see README).

-- The reply stores a pointer, never a copy of the quoted text: the quote is read from the original
-- itself, so it shows an edit, and "Delete for everyone" leaves nothing of the original behind in
-- the replies. If the original row is ever removed outright, the reply stays and loses its quote.
alter table public.messages
  add column if not exists reply_to_id uuid references public.messages(id) on delete set null;
create index if not exists messages_reply_to_idx
  on public.messages (reply_to_id) where reply_to_id is not null;

-- Only a message from the same conversation can be quoted. A missing id and a message from another
-- chat fail with the same error, so a reply can't be used to probe for message ids elsewhere.
-- (BEFORE trigger: it runs ahead of the foreign key check, whose error would tell them apart.)
-- Quoting a message that has since been deleted is allowed: it can be deleted while you type, and
-- the quote then just reads "This message was deleted".
create or replace function public.check_reply_target()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if new.reply_to_id is not null and not exists (
    select 1 from public.messages where id = new.reply_to_id and conversation_id = new.conversation_id
  ) then
    raise exception 'invalid_reply' using errcode = '23503';
  end if;
  return new;
end;
$$;

drop trigger if exists messages_reply_target on public.messages;
create trigger messages_reply_target
  before insert on public.messages
  for each row execute function public.check_reply_target();

-- Clients may set the quote when they send (004 limits inserts to an explicit column list).
grant insert (reply_to_id) on public.messages to authenticated;

-- Delete for everyone: as in 004, plus the tombstone drops its quote too (it keeps nothing).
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
  return m.media_path;
end;
$$;
revoke execute on function public.delete_message(uuid) from public, anon;
grant execute on function public.delete_message(uuid) to authenticated;
