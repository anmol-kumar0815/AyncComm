import { supabase } from '../supabase'
import { apiError, friendlyError } from './errors'
import { baseMime, createUrlCache, extFromMime } from '../media'

export const PAGE_SIZE = 40
export const BUCKET = 'chat-media'
const COLUMNS =
  'id, conversation_id, sender_id, content, media_type, media_path, media_mime, media_duration_ms, media_width, media_height, created_at, delivered_at, read_at, edited_at, deleted_at, reply_to_id'

/** Newest `limit` messages (optionally older than `before`), returned oldest-first. */
export async function fetchMessages(conversationId, { before, limit = PAGE_SIZE } = {}) {
  let q = supabase
    .from('messages')
    .select(COLUMNS)
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(limit)
  if (before) q = q.lt('created_at', before)
  const { data, error } = await q
  if (error) throw new Error(friendlyError(error, "Couldn't load messages."))
  return { messages: (data ?? []).reverse(), hasMore: (data ?? []).length === limit }
}

/** Insert with a client-generated id so the realtime echo can be matched to the optimistic copy. */
export async function insertMessage(message) {
  const { data, error } = await supabase.from('messages').insert(message).select(COLUMNS).single()
  if (error) throw apiError(error, "Message couldn't be sent.")
  return data
}

/** Upload a Blob to the private bucket; returns the object path. */
export async function uploadChatMedia(conversationId, blob, mime) {
  const type = baseMime(mime || blob.type)
  const path = `${conversationId}/${crypto.randomUUID()}.${extFromMime(type)}`
  const { error } = await supabase.storage.from(BUCKET).upload(path, blob, {
    contentType: type,
    cacheControl: '31536000', // objects are immutable (random path)
    upsert: false,
  })
  if (error) throw new Error(friendlyError(error, "Couldn't upload the file."))
  return path
}

const urlCache = createUrlCache({
  sign: async (path) => {
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(path, 60 * 60)
    if (error) throw new Error(friendlyError(error, "Couldn't load the file."))
    return data.signedUrl
  },
})
export const getMediaUrl = (path) => urlCache.get(path)
export const peekMediaUrl = (path) => urlCache.peek(path)
export const clearMediaUrls = () => urlCache.clear()

/** One message by id (used to confirm a send whose response we never saw). */
export async function fetchMessage(id) {
  const { data, error } = await supabase.from('messages').select(COLUMNS).eq('id', id).maybeSingle()
  if (error) throw new Error(friendlyError(error))
  return data
}

/**
 * Several messages by id: the originals that replies quote when they're older than what's loaded.
 * RLS applies, so one I deleted "for me" just isn't returned.
 */
export async function fetchMessagesByIds(ids) {
  if (ids.length === 0) return []
  const { data, error } = await supabase.from('messages').select(COLUMNS).in('id', ids)
  if (error) throw new Error(friendlyError(error, "Couldn't load the quoted message."))
  return data ?? []
}

const REACTION_COLUMNS = 'message_id, user_id, emoji, reacted_at'

/** The reactions on these messages (ones that were taken off are left out). */
export async function fetchReactions(messageIds) {
  if (messageIds.length === 0) return []
  const { data, error } = await supabase
    .from('message_reactions')
    .select(REACTION_COLUMNS)
    .in('message_id', messageIds)
    .not('emoji', 'is', null)
  if (error) throw new Error(friendlyError(error, "Couldn't load reactions."))
  return data ?? []
}

/** Put my reaction on a message (replacing my previous one), or take it off with null. */
export async function reactToMessage(id, emoji) {
  const { error } = await supabase.rpc('react_to_message', { p_message_id: id, p_emoji: emoji })
  if (error) throw new Error(friendlyError(error, "Couldn't react to the message."))
}

/** Edit your own text message (server enforces the 15-minute window). Returns the updated row. */
export async function editMessage(id, content) {
  const { data, error } = await supabase.rpc('edit_message', { p_message_id: id, p_content: content })
  if (error) throw new Error(friendlyError(error, "Couldn't edit the message."))
  return data
}

/** Delete for me: hide a message (yours or theirs) from my view only. The other person keeps it. */
export async function hideMessage(id) {
  const { error } = await supabase.rpc('hide_message', { p_message_id: id })
  if (error) throw new Error(friendlyError(error, "Couldn't delete the message."))
}

/**
 * Clear chat: hide every message so far from me only (the other person keeps them). Nothing is
 * deleted, so a developer can roll it back. Returns my new cut-off (a server timestamp).
 */
export async function clearChat(conversationId) {
  const { data, error } = await supabase.rpc('clear_conversation', { p_conversation_id: conversationId })
  if (error) throw new Error(friendlyError(error, "Couldn't clear the chat."))
  return data
}

/** Delete for everyone, then remove the photo/voice file if there was one. */
export async function deleteMessage(id) {
  const { data: path, error } = await supabase.rpc('delete_message', { p_message_id: id })
  if (error) throw new Error(friendlyError(error, "Couldn't delete the message."))
  if (path) await supabase.storage.from(BUCKET).remove([path]).catch(() => {}) // orphaned file at worst
}
