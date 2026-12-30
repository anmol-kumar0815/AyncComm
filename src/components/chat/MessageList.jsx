import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown } from 'lucide-react'
import MessageBubble from './MessageBubble'
import TypingIndicator from './TypingIndicator'
import { Button } from '../ui/button'
import { Spinner } from '../ui/spinner'
import { buildTimeline, windowStart } from '../../lib/messages'
import { formatDayLabel, quoteSummary } from '../../lib/format'
import { summarizeReactions } from '../../lib/reactions'

const NEAR_BOTTOM_PX = 160
const FLASH_MS = 1600
const EMPTY = new Map()
const NO_QUOTE = { quote: null, onJumpToQuote: undefined }
// Every bubble on the page makes typing slower in Safari (each keystroke costs layout and paint time
// in proportion to them), and a long session keeps adding bubbles. So at the bottom of a long chat
// only the newest ones stay on the page; scrolling up brings the older loaded ones straight back.
const WINDOW = 50 // messages kept on the page at the bottom of a long chat
const SLACK = 30 // how far past WINDOW it may grow before being trimmed back (in one go, not per message)
const REVEAL_PX = 300 // this close to the top, the next older loaded messages come back
const JUMP_CONTEXT = 10 // messages shown above a quoted one brought back to jump to it
const windowFrom = (m) => ({ id: m.id, at: m.created_at })
const rowIn = (list, id) => list?.querySelector(`[data-message-id="${id}"]`)

/**
 * From useMessages: `originals` = quoted messages that aren't in `messages` (older than the loaded
 * history); `reactions` = messageId -> { userId: { emoji, at } }; `friendTyping` shows their typing
 * bubble at the bottom.
 */
export default function MessageList({ messages, originals = EMPTY, reactions = EMPTY, meId, friendName, status, error, hasMore, loadingMore, onLoadEarlier, onReload, onRetry, onDiscard, onOpenImage, onOpenActions, onReply, onOpenReactions, friendTyping = false }) {
  const listRef = useRef(null)
  const snapshot = useRef({ firstId: null, lastId: null, scrollHeight: 0 })
  const [unseen, setUnseen] = useState(0)
  const [flashId, setFlashId] = useState(null) // the original a reply's quote was just tapped on
  const flashTimer = useRef(null)
  const stickToBottom = useRef(true) // was the reader at the bottom before the last resize/scroll?
  const lastTop = useRef(0) // scrollTop as of the last scroll: taking messages away above may already have clamped the live one
  // The messages on the page: all loaded ones from `from` (the oldest shown, null = all) on.
  const [from, setFrom] = useState(null)
  const start = useMemo(() => windowStart(messages, from), [messages, from])
  const shown = useMemo(() => (start > 0 ? messages.slice(start) : messages), [messages, start])
  const messagesNow = useRef(messages)
  useEffect(() => { messagesNow.current = messages })
  const timeline = useMemo(() => buildTimeline(shown), [shown])
  const byId = useMemo(() => new Map(messages.map((x) => [x.id, x])), [messages])

  // Scroll management: stick to the bottom for new messages (unless the reader scrolled up), and
  // keep the viewport still when messages above it come or go (an older page, or the window moving).
  useLayoutEffect(() => {
    const el = listRef.current
    if (!el) return
    const prev = snapshot.current
    const first = shown[0]?.id ?? null
    const last = shown.at(-1)?.id ?? null

    if (prev.lastId === null && last) {
      el.scrollTop = el.scrollHeight // first paint of a conversation: jump to the latest
    } else if (first !== prev.firstId && last === prev.lastId) {
      // older messages added or taken away above: move by as much, so what's on screen stays put
      const delta = el.scrollHeight - prev.scrollHeight
      el.scrollTop = (delta < 0 ? lastTop.current : el.scrollTop) + delta
    } else if (last && last !== prev.lastId) { // (last is null when the list was just emptied, e.g. "delete for me" on the only message)
      const mine = shown.at(-1).sender_id === meId
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX
      if (mine || nearBottom) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
      else setUnseen((n) => n + 1)
    }
    snapshot.current = { firstId: first, lastId: last, scrollHeight: el.scrollHeight }
    lastTop.current = el.scrollTop
  }, [shown, meId])

  // When the list gets shorter (emoji panel opens, phone keyboard appears) keep the latest
  // messages visible instead of leaving them hidden below the fold.
  useEffect(() => {
    const el = listRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => { if (stickToBottom.current) el.scrollTop = el.scrollHeight })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // A quote fetched after the first paint can make a reply taller: don't let it push the latest message out of view.
  useLayoutEffect(() => {
    const el = listRef.current
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
  }, [originals])

  useEffect(() => () => clearTimeout(flashTimer.current), [])

  // Their typing bubble appears at the very bottom: bring it into view if the reader is down there,
  // but never pull someone who scrolled up to read back down. (When their message arrives the bubble
  // goes in the same update, and the new-message scrolling above takes over.)
  const typingShown = status === 'ready' && friendTyping
  useLayoutEffect(() => {
    const el = listRef.current
    if (typingShown && el && stickToBottom.current) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }, [typingShown])

  // Tapping a quote: bring the original into view and flash it, like WhatsApp. If it's loaded but
  // not on the page (above the window), it's put back first and the jump happens once it's there.
  const pendingJump = useRef(null)
  const flash = useCallback((el, id) => {
    const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    el.scrollIntoView?.({ block: 'center', behavior: smooth ? 'smooth' : 'auto' })
    setFlashId(id)
    clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => setFlashId(null), FLASH_MS)
  }, [])
  const jumpTo = useCallback((id) => {
    const el = rowIn(listRef.current, id)
    if (el) { flash(el, id); return }
    const all = messagesNow.current
    const i = all.findIndex((m) => m.id === id)
    if (i < 0) return
    pendingJump.current = id
    const s = Math.max(0, i - JUMP_CONTEXT)
    setFrom(s > 0 ? windowFrom(all[s]) : null)
  }, [flash])
  useLayoutEffect(() => {
    const id = pendingJump.current
    const el = id && rowIn(listRef.current, id)
    if (!el) return
    pendingJump.current = null
    flash(el, id)
  }, [shown, flash])

  // Bubbles are memoized, so everything handed to them must keep its identity until what it shows
  // changes. Otherwise every bubble in the chat redraws whenever anything at all changes: their
  // "typing…" coming and going, someone's online status, a new message.
  const parts = useMemo(() => bubbleParts({ meId, friendName }), [meId, friendName])

  const quoteFor = (message) => {
    const id = message.reply_to_id
    if (!id) return NO_QUOTE
    const original = byId.get(id) ?? originals.get(id) // undefined: still being fetched
    return {
      quote: parts.quote(original),
      onJumpToQuote: byId.has(id) ? jumpTo : undefined, // only what's loaded can be scrolled to
    }
  }

  const onScroll = () => {
    const el = listRef.current
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight
    lastTop.current = el.scrollTop
    stickToBottom.current = gap < NEAR_BOTTOM_PX
    if (unseen && gap < NEAR_BOTTOM_PX) setUnseen(0)
    // Right at the bottom (a scroll there has finished): drop what has piled up far above.
    if (gap < 2 && shown.length > WINDOW + SLACK) setFrom(windowFrom(messages[messages.length - WINDOW]))
    // Near the top of what's on the page: bring the next older loaded messages back.
    else if (start > 0 && el.scrollTop < REVEAL_PX) {
      const s = Math.max(0, start - WINDOW)
      setFrom(s > 0 ? windowFrom(messages[s]) : null)
    }
  }
  const jumpToLatest = () => {
    listRef.current.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' })
    setUnseen(0)
  }

  return (
    <div className="relative min-h-0 flex-1">
      {/* overscroll-contain: reaching the top or bottom of the chat mustn't start dragging the whole page around (iOS, keyboard up) */}
      <div ref={listRef} onScroll={onScroll} className="h-full overflow-y-auto overflow-x-hidden overscroll-contain scrollbar-thin px-3 py-4 md:px-6" role="log" aria-live="polite" aria-label={`Conversation with ${friendName}`}>
        {status === 'loading' && <div className="flex justify-center py-10"><Spinner className="h-6 w-6" label="Loading messages" /></div>}

        {status === 'error' && (
          <div className="py-10 text-center">
            <p className="text-gray-600">{error || "Couldn't load messages."}</p>
            <Button variant="outline" className="mt-3" onClick={onReload}>Try again</Button>
          </div>
        )}

        {status === 'ready' && hasMore && start === 0 && (
          <div className="mb-3 flex justify-center">
            <Button variant="secondary" size="sm" onClick={onLoadEarlier} disabled={loadingMore}>
              {loadingMore ? <Spinner className="h-4 w-4" /> : 'Load earlier messages'}
            </Button>
          </div>
        )}

        {status === 'ready' && messages.length === 0 && (
          <div className="mx-auto mt-16 max-w-xs rounded-2xl bg-white/80 px-5 py-6 text-center shadow-sm">
            <p className="text-3xl">👋</p>
            <p className="mt-2 font-medium text-gray-800">No messages yet</p>
            <p className="mt-1 text-sm text-gray-500">Say hi to {friendName}.</p>
          </div>
        )}

        {timeline.map((item) =>
          item.kind === 'day' ? (
            <div key={item.key} className="my-4 flex justify-center first:mt-0">
              <span className="rounded-full bg-white/90 px-3 py-1 text-xs font-medium text-gray-500 shadow-sm">{formatDayLabel(item.date)}</span>
            </div>
          ) : (
            <MessageBubble
              key={item.key}
              message={item.message}
              mine={item.message.sender_id === meId}
              startsRun={item.startsRun}
              endsRun={item.endsRun}
              onRetry={onRetry}
              onDiscard={onDiscard}
              onOpenImage={onOpenImage}
              onOpenActions={onOpenActions}
              onReply={onReply}
              reactions={parts.reactions(reactions.get(item.message.id))}
              onOpenReactions={onOpenReactions}
              highlighted={flashId === item.message.id}
              {...quoteFor(item.message)}
            />
          ),
        )}

        {typingShown && <TypingIndicator startsRun={!shown.length || shown.at(-1).sender_id === meId} />}
      </div>

      {unseen > 0 && (
        <button
          type="button"
          onClick={jumpToLatest}
          className="animate-pop-in absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-lg hover:bg-blue-700"
        >
          <ArrowDown className="h-4 w-4" /> {unseen} new message{unseen > 1 ? 's' : ''}
        </button>
      )}
    </div>
  )
}

/**
 * What the bubbles get, made once per thing it's made from: a quote per quoted row and a reactions
 * summary per message's reactions. (Rows and reaction entries are replaced when they change, never
 * edited in place, so an unchanged one is the same object.)
 */
function bubbleParts({ meId, friendName }) {
  const people = { meId, friendName }
  const quotes = new WeakMap()
  const loading = quoteSummary(undefined, people)
  const unavailable = quoteSummary(null, people)
  const summaries = new WeakMap()
  return {
    quote(original) {
      if (original === undefined) return loading
      if (original === null) return unavailable
      if (!quotes.has(original)) quotes.set(original, quoteSummary(original, people))
      return quotes.get(original)
    },
    reactions(byUser) {
      if (!byUser) return null
      if (!summaries.has(byUser)) summaries.set(byUser, summarizeReactions(byUser, people))
      return summaries.get(byUser)
    },
  }
}
