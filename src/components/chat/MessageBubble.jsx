import { memo } from 'react'
import { Ban, ChevronDown, Reply, SmilePlus } from 'lucide-react'
import { cn } from '../../lib/utils'
import { formatClock, isBigEmoji } from '../../lib/format'
import { canReact, canReply, receiptState } from '../../lib/receipts'
import { reactionsLabel } from '../../lib/reactions'
import { useMessageGestures } from '../../hooks/useMessageGestures'
import MessageMedia from './MessageMedia'
import QuotedMessage from './QuotedMessage'
import Ticks from './Ticks'

/**
 * One message. `quote` (from quoteSummary) is the message this one replies to; `onJumpToQuote(id)`
 * scrolls to it when it's loaded. `reactions` (from summarizeReactions) shows as a pill under the
 * bubble; tapping it calls `onOpenReactions`. `highlighted` flashes the row after jumping to it.
 *
 * Touch screens: swipe right calls `onReply`, a long press opens the options (`onOpenActions`).
 * With a mouse, hovering shows a React button and the options arrow instead.
 *
 * Memoized: a chat shows many of these, and they only need to redraw when their own props change
 * (MessageList and ChatThread keep the props' identities stable for that).
 */
function MessageBubble({ message, mine, startsRun, endsRun, onRetry, onDiscard, onOpenImage, onOpenActions, onReply, quote = null, onJumpToQuote, reactions = null, onOpenReactions, highlighted = false }) {
  const deleted = Boolean(message.deleted_at)
  const isText = message.media_type === 'text'
  const showQuote = Boolean(quote) && !deleted
  const big = !deleted && isText && !showQuote && isBigEmoji(message.content) // a reply keeps its bubble, to hold the quote
  const caption = !deleted && !isText && message.content
  const state = receiptState(message)
  // Options exist for any message that was actually sent, theirs included ("delete for me"), tombstones too.
  const hasActions = state !== 'pending' && state !== 'failed' && Boolean(onOpenActions)
  const replyable = canReply(message) && Boolean(onReply)
  const reactable = canReact(message) && hasActions // reactions are picked in the options sheet
  const showReactions = Boolean(reactions) && !deleted
  const { rowProps, contentRef, iconRef } = useMessageGestures({
    onReply: replyable ? () => onReply(message.id) : null,
    onLongPress: hasActions ? () => onOpenActions(message.id) : null,
  })
  const hoverButton = 'flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-gray-500 opacity-0 transition-opacity hover:bg-gray-200/70 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 group-hover:opacity-100'

  const time = (
    <span className={cn('flex items-center gap-1 text-[11px] leading-none', deleted ? 'text-gray-400' : mine && !big ? 'text-blue-100' : 'text-gray-400')}>
      {message.edited_at && !deleted && <span>edited</span>}
      {formatClock(message.created_at)}
      {mine && !deleted && <Ticks state={state} tone={big ? 'plain' : 'on-blue'} />}
    </span>
  )

  const bubbleClass = deleted
    ? 'rounded-2xl border border-gray-200 bg-gray-50 px-3 py-2 text-gray-500'
    : big
      ? 'px-1'
      : cn(
          'rounded-2xl px-3 py-2 shadow-sm',
          mine ? 'bg-blue-600 text-white' : 'bg-white text-gray-900',
          endsRun && (mine ? 'rounded-br-md' : 'rounded-bl-md'), // a small "tail" on the last bubble of a run
          message.failed && 'opacity-70',
          !isText && 'p-1.5',
        )

  return (
    <div
      data-message-id={message.id}
      {...rowProps}
      className={cn(
        'touch-swipe -mx-2 flex flex-col rounded-lg px-2 motion-safe:transition-colors motion-safe:duration-700',
        // a long press opens the options (with Copy) instead of selecting text, like WhatsApp; no iOS callout either
        '[-webkit-touch-callout:none] [@media(hover:none)]:select-none',
        mine ? 'items-end' : 'items-start',
        startsRun ? 'mt-3 first:mt-0' : 'mt-0.5',
        highlighted && 'bg-blue-500/15',
      )}
    >
      <div className="relative max-w-[88%] md:max-w-[70%]">
        {replyable && (
          // uncovered as the bubble slides right; painted by useMessageGestures
          <span ref={iconRef} aria-hidden="true" className="pointer-events-none absolute left-1 top-1/2 -mt-4 flex h-8 w-8 items-center justify-center rounded-full bg-white/90 text-gray-600 opacity-0 shadow-sm">
            <Reply className="h-4 w-4" />
          </span>
        )}
        <div ref={contentRef} className={cn('group relative flex items-center gap-1', mine && 'flex-row-reverse')}>
          {/* the bubble, with its reactions pill hanging off the bottom */}
          <div className={cn('flex min-w-0 flex-col', mine ? 'items-end' : 'items-start')}>
            <div className={cn('min-w-0', bubbleClass)}>
              {showQuote && (
                <QuotedMessage
                  quote={quote}
                  onBlue={mine}
                  onClick={onJumpToQuote && (() => onJumpToQuote(message.reply_to_id))}
                  // under a photo or voice note the quote takes the media's width instead of widening the bubble
                  className={isText ? 'mb-1' : 'mb-1.5 w-0 min-w-full'}
                />
              )}
              {deleted ? (
                <p className="flex items-center gap-1.5 text-[15px] italic">
                  <Ban className="h-4 w-4 shrink-0" aria-hidden="true" /> This message was deleted
                </p>
              ) : isText ? (
                <p className={cn('whitespace-pre-wrap [overflow-wrap:anywhere]', big ? 'text-5xl leading-tight' : 'text-[15px] leading-snug')}>
                  {message.content}
                </p>
              ) : (
                <MessageMedia message={message} mine={mine} onOpenImage={onOpenImage} />
              )}
              {caption && <p className="mt-1.5 whitespace-pre-wrap px-1.5 text-[15px] leading-snug [overflow-wrap:anywhere]">{message.content}</p>}
              <div className={cn('mt-1 flex justify-end', !isText && !deleted && 'px-1.5 pb-0.5')}>{time}</div>
            </div>
            {showReactions && (
              // overlaps the bottom edge of the bubble; the ring matches the chat background
              <button
                type="button"
                onClick={() => onOpenReactions?.(message.id)}
                aria-label={reactionsLabel(reactions)}
                className={cn(
                  'relative -mt-2 flex items-center gap-0.5 rounded-full bg-white px-1.5 py-0.5 text-[15px] leading-5 shadow-sm ring-2 ring-[#eaeef3]',
                  'hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-blue-500',
                  mine ? 'mr-2' : 'ml-2',
                )}
              >
                {reactions.emojis.slice(0, 3).map((e) => <span key={e} aria-hidden="true">{e}</span>)}
                {reactions.total > 1 && <span aria-hidden="true" className="pl-0.5 text-xs font-medium text-gray-500">{reactions.total}</span>}
              </button>
            )}
          </div>

          {reactable && (
            // computers only: on touch screens a long press opens the same sheet
            <button type="button" onClick={() => onOpenActions(message.id)} aria-label="React" className={cn(hoverButton, '[@media(hover:none)]:hidden')}>
              <SmilePlus className="h-4 w-4" />
            </button>
          )}
          {hasActions && (
            <button
              type="button"
              onClick={() => onOpenActions(message.id)}
              aria-label="Message options"
              // hover-only on desktop (less clutter); always faintly visible on touch screens where there is no hover
              className={cn(hoverButton, '[@media(hover:none)]:opacity-60')}
            >
              <ChevronDown className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {message.failed && (
        <p role="alert" className="mt-1 flex items-center gap-2 text-xs text-red-600">
          Not sent.
          <button type="button" onClick={() => onRetry(message.id)} className="font-semibold underline">Retry</button>
          <button type="button" onClick={() => onDiscard(message.id)} className="text-gray-500 underline">Delete</button>
        </p>
      )}
    </div>
  )
}

export default memo(MessageBubble)
