import { cn } from '../../lib/utils'

const ACCENT = { mine: 'border-blue-500', theirs: 'border-emerald-500', none: 'border-gray-300' }
const AUTHOR = { mine: 'text-blue-700', theirs: 'text-emerald-700', none: '' }

/**
 * The message a reply quotes: who wrote it and a one-line summary, behind a coloured bar
 * (blue for you, green for them). `quote` comes from quoteSummary(). `onBlue` = it sits inside my
 * own blue bubble. With `onClick` it is a button that shows the original message.
 */
export default function QuotedMessage({ quote, onBlue = false, onClick, className }) {
  const who = quote.status === 'ok' ? (quote.mine ? 'mine' : 'theirs') : 'none'
  const body = (
    <>
      {quote.author && (
        <span className={cn('block truncate text-[13px] font-semibold', onBlue ? 'text-white' : AUTHOR[who])}>{quote.author}</span>
      )}
      <span
        className={cn(
          'line-clamp-2 text-sm leading-snug [overflow-wrap:anywhere]',
          onBlue ? 'text-blue-50' : 'text-gray-600',
          quote.status !== 'ok' && 'italic',
        )}
      >
        {quote.text}
      </span>
    </>
  )
  const classes = cn(
    'block w-full rounded-lg border-l-4 px-2.5 py-1.5 text-left',
    onBlue ? cn('bg-black/15', who === 'theirs' ? 'border-emerald-300' : 'border-white/80') : cn('bg-gray-100', ACCENT[who]),
    className,
  )
  const label = `In reply to ${quote.author || 'a message'}: ${quote.text}`

  if (!onClick) {
    return (
      <div className={classes}>
        <span className="sr-only">In reply to </span>
        {body}
      </div>
    )
  }
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${label}. Show the original message`}
      className={cn(classes, 'focus-visible:outline-none focus-visible:ring-2', onBlue ? 'hover:bg-black/20 focus-visible:ring-white/70' : 'hover:bg-gray-200/70 focus-visible:ring-blue-500')}
    >
      {body}
    </button>
  )
}
