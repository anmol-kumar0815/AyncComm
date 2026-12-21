import { cn } from '../../lib/utils'

const TYPING_DOT_DELAYS_MS = [0, 160, 320] // one after another, so the dots make a wave

/**
 * The bubble at the bottom of the chat while the other person types: three dots rising and falling
 * in turn, like WhatsApp's. `startsRun` = it follows one of my messages (so it starts a new group);
 * after theirs it sits close, like their next bubble would.
 *
 * Visual only (aria-hidden): the header's "typing…" is already announced, and this sits inside the
 * conversation's live log, so screen readers would otherwise hear it twice.
 */
export default function TypingIndicator({ startsRun = true }) {
  return (
    <div data-typing-indicator aria-hidden="true" className={cn('animate-pop-in flex items-start', startsRun ? 'mt-3' : 'mt-0.5')}>
      <div className="flex h-9 items-center gap-1 rounded-2xl rounded-bl-md bg-white px-3.5 shadow-sm">
        {TYPING_DOT_DELAYS_MS.map((delay) => (
          <span key={delay} className="animate-typing-dot h-2 w-2 rounded-full bg-gray-500" style={{ animationDelay: `${delay}ms` }} />
        ))}
      </div>
    </div>
  )
}
