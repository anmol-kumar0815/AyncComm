import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { supabase } from '../lib/supabase'
import { clearChat as clearChatApi, deleteMessage as deleteMessageApi, editMessage as editMessageApi, fetchMessage, hideMessage as hideMessageApi, fetchMessages, fetchMessagesByIds, fetchReactions, insertMessage, reactToMessage as reactToMessageApi, uploadChatMedia } from '../lib/api/messages'
import { isClearedBy, mergeCatchUp, mergeMessages, micros } from '../lib/messages'
import { applyReactions, nextReaction } from '../lib/reactions'

const TYPING_TIMEOUT_MS = 5000 // forget "typing…" if we stop hearing from them

const emptyRow = {
  content: '', media_type: 'text', media_path: null, media_mime: null,
  media_duration_ms: null, media_width: null, media_height: null, reply_to_id: null,
}

/**
 * Everything about one open conversation: history, live updates, and sending.
 *
 * Sending is optimistic: the message appears immediately (pending), gets a
 * client-generated id, and is later replaced by the server copy. Realtime also
 * echoes our own insert back; matching ids make that a no-op instead of a duplicate.
 *
 * A reply stores only the id of the message it quotes. The quote is drawn from that message: from
 * the list when it's loaded, otherwise from `originals`, which fetches the ones older than the
 * loaded history (id -> row, or null when I can't see it because I deleted it for me).
 *
 * Reactions live beside the messages (`reactions`: messageId -> { userId: { emoji, at } }), loaded
 * with each page of history and kept live; `react(id, emoji)` follows WhatsApp's rule (the same
 * emoji again takes it off).
 *
 * `clearChat()` empties the conversation for me only: everything leaves the screen first, then the
 * server stores my cut-off (nothing is deleted there). A clear from another tab arrives live.
 */
export function useMessages(conversationId, userId) {
  const [messages, setMessages] = useState([])
  const [status, setStatus] = useState('loading') // loading | ready | error
  const [error, setError] = useState('')
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [friendTyping, setFriendTyping] = useState(false)
  const typingTimer = useRef(null)
  const channelRef = useRef(null)
  const joined = useRef(false)
  const drafts = useRef(new Map()) // id -> { row, upload? } for retry
  const blobUrls = useRef(new Set())
  // Messages I deleted "for me". Remembered so a late realtime echo or a stale fetch can't bring one back.
  const hidden = useRef(new Set())
  // My "clear chat" cut-off (server timestamp, null = never cleared this session): same idea, for
  // everything sent at or before it.
  const clearedAt = useRef(null)
  const notHidden = useCallback((rows) => rows.filter((r) => !hidden.current.has(r.id) && !isClearedBy(r, clearedAt.current)), [])
  const merge = useCallback((rows) => setMessages((prev) => mergeMessages(prev, notHidden(rows))), [notHidden])
  const shown = useRef([]) // latest rendered list, readable from async callbacks
  const hasMoreNow = useRef(false)
  useEffect(() => { shown.current = messages; hasMoreNow.current = hasMore })

  // ---- quoted messages that aren't in the loaded history ----
  const [originals, setOriginals] = useState(() => new Map())
  const originalsNow = useRef(originals)
  useEffect(() => { originalsNow.current = originals })
  const requested = useRef(new Set()) // fetched, being fetched, or known to be gone: never ask twice
  // I deleted it for me: replies quoting it say "Message unavailable" and it is never fetched back.
  const forget = useCallback((id) => {
    requested.current.add(id)
    setOriginals((prev) => new Map(prev).set(id, null))
  }, [])
  useEffect(() => {
    const loaded = new Set(messages.map((x) => x.id))
    const missing = [...new Set(messages.map((x) => x.reply_to_id))].filter((id) => id && !loaded.has(id) && !requested.current.has(id))
    if (missing.length === 0) return
    missing.forEach((id) => requested.current.add(id))
    fetchMessagesByIds(missing)
      .then((rows) => setOriginals((prev) => {
        const next = new Map(prev)
        missing.forEach((id) => next.set(id, null)) // not returned = not visible to me
        notHidden(rows).forEach((r) => next.set(r.id, r))
        return next
      }))
      .catch(() => missing.forEach((id) => requested.current.delete(id))) // try again the next time the list changes
  }, [messages, notHidden])

  // ---- reactions ----
  const [reactions, setReactions] = useState(() => new Map())
  const reactionsNow = useRef(reactions)
  useEffect(() => { reactionsNow.current = reactions })
  // Each change to a message's reactions (mine, or one arriving live) is counted, so a fetch that
  // started before the change can't put the old state back when it lands.
  const changes = useRef(new Map())
  const applyChange = useCallback((rows) => {
    rows.forEach((r) => changes.current.set(r.message_id, (changes.current.get(r.message_id) ?? 0) + 1))
    setReactions((prev) => applyReactions(prev, rows))
  }, [])
  const loadReactions = useCallback((ids) => {
    if (ids.length === 0) return
    const seen = new Map(ids.map((id) => [id, changes.current.get(id) ?? 0]))
    fetchReactions(ids)
      .then((rows) => {
        const untouched = new Set(ids.filter((id) => (changes.current.get(id) ?? 0) === seen.get(id)))
        setReactions((prev) => applyReactions(prev, rows.filter((r) => untouched.has(r.message_id)), [...untouched]))
      })
      .catch((e) => console.warn("couldn't load reactions", e)) // the messages still show; reactions are extra
  }, [])

  // ---- clear chat ----
  // Drop everything sent at or before `cut` (a later cut-off only; an older one changes nothing).
  const applyCut = useCallback((cut) => {
    if (clearedAt.current != null && micros(cut) <= micros(clearedAt.current)) return
    clearedAt.current = cut
    if (shown.current.some((m) => isClearedBy(m, cut))) setHasMore(false) // nothing older is visible to me any more
    setMessages((prev) => prev.filter((m) => !isClearedBy(m, cut)))
    // replies quoting a cleared message say "Message unavailable", like ones quoting a deleted-for-me one
    setOriginals((prev) => {
      if (![...prev.values()].some((r) => r && isClearedBy(r, cut))) return prev
      return new Map([...prev].map(([id, r]) => [id, r && isClearedBy(r, cut) ? null : r]))
    })
  }, [])

  // ---- history + live updates ----
  const loadLatest = useCallback(async ({ initial }) => {
    try {
      const { messages: rows, hasMore: more } = await fetchMessages(conversationId)
      loadReactions(rows.map((r) => r.id)) // also picks up reactions missed while we were away
      if (initial) {
        merge(rows)
        setHasMore(more)
        setStatus('ready')
        setError('')
      } else {
        // Catching up after being away: make sure we don't leave a hole in the history.
        // (functional update so a message queued in the same tick isn't lost; the flag only
        //  depends on confirmed messages, which the snapshot has)
        const fresh = notHidden(rows)
        setMessages((prev) => mergeCatchUp(prev, fresh, more).messages)
        const { hasMore: gap } = mergeCatchUp(shown.current, fresh, more)
        if (gap !== null) setHasMore(gap)
      }
    } catch (e) {
      if (initial) { setStatus('error'); setError(e.message) }
      else console.warn('catch-up failed', e)
    }
  }, [conversationId, merge, notHidden, loadReactions])

  useEffect(() => {
    loadLatest({ initial: true }) // eslint-disable-line react-hooks/set-state-in-effect -- fetching external data on mount
    let first = true
    const channel = supabase
      .channel(`chat:${conversationId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages', filter: `conversation_id=eq.${conversationId}` },
        ({ new: row }) => {
          merge([row])
          if (row.sender_id !== userId) { clearTimeout(typingTimer.current); setFriendTyping(false) } // they sent it, so they're done typing
        },
      )
      // edits, deletes and receipts (delivered / read) all arrive as updates of the same row
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'messages', filter: `conversation_id=eq.${conversationId}` },
        ({ new: row }) => {
          merge([row])
          setOriginals((prev) => (prev.get(row.id) ? new Map(prev).set(row.id, row) : prev)) // a quoted message was edited/deleted
        },
      )
      .on('broadcast', { event: 'typing' }, ({ payload }) => {
        if (payload?.userId === userId) return
        clearTimeout(typingTimer.current)
        setFriendTyping(Boolean(payload?.typing))
        if (payload?.typing) typingTimer.current = setTimeout(() => setFriendTyping(false), TYPING_TIMEOUT_MS)
      })
      // Deleted-for-me in another tab of this account: drop it here too.
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'message_hidden' }, ({ new: r }) => {
        const id = r.message_id
        setOriginals((prev) => (prev.get(id) ? new Map(prev).set(id, null) : prev)) // an older message only replies here quote
        if (!shown.current.some((m) => m.id === id)) return
        hidden.current.add(id)
        forget(id)
        setMessages((prev) => prev.filter((m) => m.id !== id))
      })
      // Reactions added, changed or taken off (taking off is an update to emoji = null, see migration 008).
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'message_reactions', filter: `conversation_id=eq.${conversationId}` }, ({ new: r }) => applyChange([r]))
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'message_reactions', filter: `conversation_id=eq.${conversationId}` }, ({ new: r }) => applyChange([r]))
      // Cleared in another tab or device of this account (only my own clears reach me, see migration 011).
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'conversation_clears', filter: `conversation_id=eq.${conversationId}` }, ({ new: r }) => {
        if (r.user_id === userId) applyCut(r.cleared_at)
      })
      .subscribe((s) => {
        joined.current = s === 'SUBSCRIBED'
        if (s !== 'SUBSCRIBED') return
        if (first) first = false
        else loadLatest({ initial: false }) // reconnected: fetch what we missed
      })
    channelRef.current = channel
    const catchUp = () => document.visibilityState === 'visible' && loadLatest({ initial: false })
    document.addEventListener('visibilitychange', catchUp)
    window.addEventListener('online', catchUp)
    const urls = blobUrls.current
    return () => {
      clearTimeout(typingTimer.current)
      joined.current = false
      channelRef.current = null
      document.removeEventListener('visibilitychange', catchUp)
      window.removeEventListener('online', catchUp)
      supabase.removeChannel(channel)
      urls.forEach((u) => URL.revokeObjectURL(u))
      urls.clear()
    }
  }, [conversationId, userId, loadLatest, merge, forget, applyChange, applyCut])

  const loadEarlier = useCallback(async () => {
    const oldest = messages.find((m) => !m.pending && !m.failed)
    if (!oldest || loadingMore) return
    setLoadingMore(true)
    try {
      const { messages: rows, hasMore: more } = await fetchMessages(conversationId, { before: oldest.created_at })
      loadReactions(rows.map((r) => r.id))
      merge(rows)
      setHasMore(more)
    } catch (e) {
      setError(e.message)
    } finally {
      setLoadingMore(false)
    }
  }, [conversationId, messages, loadingMore, merge, loadReactions])

  // ---- sending ----
  const patch = useCallback((id, changes) => {
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, ...changes } : m)))
  }, [])

  // Restore a message exactly as it was (a spread-merge can't remove keys the optimistic patch added).
  const replace = useCallback((id, message) => {
    setMessages((prev) => prev.map((m) => (m.id === id ? message : m)))
  }, [])

  const deliver = useCallback(async (id) => {
    const draft = drafts.current.get(id)
    if (!draft) return
    patch(id, { pending: true, failed: false, error: null })
    try {
      if (draft.upload && !draft.row.media_path) {
        draft.row.media_path = await uploadChatMedia(conversationId, draft.upload.blob, draft.upload.mime)
      }
      let saved
      try {
        saved = await insertMessage(draft.row)
      } catch (e) {
        // Unique violation = an earlier attempt actually landed and we lost the response.
        if (e.code === '23505') saved = await fetchMessage(id)
        else throw e
      }
      drafts.current.delete(id)
      merge([saved])
    } catch (e) {
      patch(id, { pending: false, failed: true, error: e.message })
    }
  }, [conversationId, merge, patch])

  const enqueue = useCallback((fields, { upload, localUrl } = {}) => {
    const id = crypto.randomUUID()
    const row = { id, conversation_id: conversationId, sender_id: userId, ...emptyRow, ...fields }
    drafts.current.set(id, { row, upload })
    if (localUrl) blobUrls.current.add(localUrl)
    setMessages((prev) =>
      mergeMessages(prev, [{ ...row, created_at: new Date().toISOString(), pending: true, localUrl }]),
    )
    deliver(id)
    return id
  }, [conversationId, userId, deliver])

  // Every kind of message can be a reply: pass { replyToId } with the id of the message it quotes.
  const sendText = useCallback((text, { replyToId = null } = {}) => (
    enqueue({ content: text, media_type: 'text', reply_to_id: replyToId })
  ), [enqueue])

  const sendImage = useCallback(({ blob, width, height, mime }, caption = '', { replyToId = null } = {}) => {
    const localUrl = URL.createObjectURL(blob)
    return enqueue(
      { content: caption, media_type: 'image', media_mime: mime, media_width: width, media_height: height, reply_to_id: replyToId },
      { upload: { blob, mime }, localUrl },
    )
  }, [enqueue])

  const sendAudio = useCallback(({ blob, mime, durationMs }, { replyToId = null } = {}) => {
    const localUrl = URL.createObjectURL(blob)
    return enqueue(
      { media_type: 'audio', media_mime: mime, media_duration_ms: durationMs, reply_to_id: replyToId },
      { upload: { blob, mime }, localUrl },
    )
  }, [enqueue])

  // Tell the other person we're typing (or stopped). Fire-and-forget: it's cosmetic.
  const notifyTyping = useCallback((typing) => {
    if (!joined.current) return
    channelRef.current?.send({ type: 'broadcast', event: 'typing', payload: { userId, typing } })
  }, [userId])

  // Edit / delete are optimistic: the bubble changes at once and is put back if the server says no.
  const editMessage = useCallback(async (id, text) => {
    const before = shown.current.find((m) => m.id === id)
    if (!before) return
    patch(id, { content: text, edited_at: new Date().toISOString() })
    try {
      merge([await editMessageApi(id, text)])
    } catch (e) {
      replace(id, before)
      throw e
    }
  }, [merge, patch, replace])

  const deleteMessage = useCallback(async (id) => {
    const before = shown.current.find((m) => m.id === id)
    if (!before) return
    patch(id, { deleted_at: new Date().toISOString(), content: null, media_path: null, localUrl: null, reply_to_id: null })
    try {
      await deleteMessageApi(id)
    } catch (e) {
      replace(id, before)
      throw e
    }
  }, [patch, replace])

  // Delete for me: gone at once; if the server refuses, it comes back.
  const hideMessage = useCallback(async (id) => {
    const before = shown.current.find((m) => m.id === id)
    if (!before) return
    hidden.current.add(id)
    forget(id)
    setMessages((prev) => prev.filter((m) => m.id !== id))
    try {
      await hideMessageApi(id)
    } catch (e) {
      hidden.current.delete(id)
      merge([before]) // back in the list, so quotes read it from there again
      throw e
    }
  }, [merge, forget])

  // Clear chat, for me only. The screen empties first: flushSync puts the change in the DOM before the
  // request is even sent. Until the server answers, the cut-off is the newest message on screen (a
  // server time); then it's the server's. Messages still sending stay: the server decides about
  // them. Failed ones go (they were never sent). If the server says no, everything comes back.
  const clearChat = useCallback(async () => {
    const before = { messages: shown.current, cut: clearedAt.current, hasMore: hasMoreNow.current, originals: originalsNow.current }
    const localCut = before.messages
      .filter((m) => !m.pending && !m.failed)
      .reduce((cut, m) => (cut == null || micros(m.created_at) > micros(cut) ? m.created_at : cut), before.cut)
    flushSync(() => {
      setMessages((prev) => prev.filter((m) => m.pending))
      if (localCut != null) applyCut(localCut)
      setHasMore(false)
    })
    try {
      applyCut(await clearChatApi(conversationId))
      before.messages.filter((m) => m.failed).forEach((m) => drafts.current.delete(m.id))
    } catch (e) {
      clearedAt.current = before.cut
      setMessages((prev) => mergeMessages(prev, before.messages.filter((m) => !m.pending)))
      setHasMore(before.hasMore)
      setOriginals((prev) => {
        const next = new Map(prev)
        before.originals.forEach((r, id) => { if (r) next.set(id, r) })
        return next
      })
      throw e
    }
  }, [conversationId, applyCut])

  // React (or take my reaction off with null). Optimistic: it shows at once and is put back if the server says no.
  const react = useCallback(async (id, emoji) => {
    const before = reactionsNow.current.get(id)?.[userId] ?? null
    const next = nextReaction(before?.emoji ?? null, emoji)
    if (next === (before?.emoji ?? null)) return
    applyChange([{ message_id: id, user_id: userId, emoji: next, reacted_at: new Date().toISOString() }])
    try {
      await reactToMessageApi(id, next)
    } catch (e) {
      applyChange([{ message_id: id, user_id: userId, emoji: before?.emoji ?? null, reacted_at: before?.at }])
      throw e
    }
  }, [userId, applyChange])

  const retry = useCallback((id) => deliver(id), [deliver])
  const discard = useCallback((id) => {
    drafts.current.delete(id)
    setMessages((prev) => prev.filter((m) => m.id !== id))
  }, [])

  return { messages, originals, reactions, react, status, error, hasMore, loadingMore, loadEarlier, reload: () => loadLatest({ initial: true }), sendText, sendImage, sendAudio, retry, discard, editMessage, deleteMessage, hideMessage, clearChat, notifyTyping, friendTyping }
}
