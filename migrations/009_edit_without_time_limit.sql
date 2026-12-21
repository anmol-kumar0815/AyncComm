-- 009_edit_without_time_limit.sql
-- Editing no longer has a time limit: you can edit your own text message at any age. Redefines
-- edit_message from 004 without the 15-minute check. Run after 008 (always run all files in order,
-- see README).

-- Errors are short codes the client turns into plain language:
--   message_not_found | not_editable | invalid_content
create or replace function public.edit_message(p_message_id uuid, p_content text)
returns public.messages
language plpgsql security definer
set search_path = public
as $$
declare
  m   public.messages;
  txt text := btrim(coalesce(p_content, ''));
begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '28000'; end if;
  if txt = '' or length(txt) > 4000 then raise exception 'invalid_content' using errcode = '22023'; end if;

  select * into m from public.messages where id = p_message_id and sender_id = auth.uid() for update;
  if not found then raise exception 'message_not_found' using errcode = 'P0002'; end if;
  if m.deleted_at is not null or m.media_type <> 'text' then raise exception 'not_editable' using errcode = '22023'; end if;

  if txt = m.content then return m; end if;
  update public.messages set content = txt, edited_at = now() where id = m.id returning * into m;
  return m;
end;
$$;

revoke execute on function public.edit_message(uuid, text) from public, anon;
grant execute on function public.edit_message(uuid, text) to authenticated;
