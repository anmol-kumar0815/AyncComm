import { useState } from 'react'
import { Plus } from 'lucide-react'
import { cn } from '../../lib/utils'
import { QUICK_REACTIONS } from '../../lib/reactions'
import EmojiPanel from './EmojiPanel'

/**
 * The row of quick reactions at the top of the message sheet, plus "+" for any emoji. `current` is
 * my reaction (shown pressed, even if it came from the full picker); picking it again takes it off.
 */
export default function ReactionBar({ current = null, onPick }) {
  const [more, setMore] = useState(false)
  const choices = current && !QUICK_REACTIONS.includes(current) ? [...QUICK_REACTIONS, current] : QUICK_REACTIONS

  return (
    <div className="mb-4">
      <div role="group" aria-label="React" className="flex items-center gap-1 rounded-full bg-gray-100 p-1">
        {choices.map((emoji) => (
          <button
            key={emoji}
            type="button"
            onClick={() => onPick(emoji)}
            aria-label={current === emoji ? `Remove your ${emoji} reaction` : `React with ${emoji}`}
            aria-pressed={current === emoji}
            className={cn(
              'flex h-11 min-w-0 flex-1 items-center justify-center rounded-full text-2xl leading-none',
              'hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 motion-safe:transition-transform motion-safe:hover:scale-110',
              current === emoji && 'bg-white shadow-sm ring-2 ring-blue-400',
            )}
          >
            {emoji}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setMore((v) => !v)}
          aria-label="More emoji"
          aria-expanded={more}
          className="flex h-11 min-w-0 flex-1 items-center justify-center rounded-full text-gray-600 hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        >
          <Plus className="h-5 w-5" />
        </button>
      </div>
      {more && (
        <div className="mt-2 overflow-hidden rounded-xl border border-gray-200">
          <EmojiPanel onPick={onPick} />
        </div>
      )}
    </div>
  )
}
