import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, Trash2 } from 'lucide-react'
import { Avatar } from '../ui/avatar'
import ContactInfoDialog from './ContactInfoDialog'
import { cn } from '../../lib/utils'
import { presenceLabel } from '../../lib/format'
import { usePresence } from '../../hooks/chatsContext'

const TONE = { typing: 'text-emerald-600 font-medium', online: 'text-emerald-600', muted: 'text-gray-500' }

/**
 * Name plus one status line: typing… > online > last seen ... Tapping the name or photo opens contact info.
 * With `onClear`, a red button on the right clears the whole chat for me in one tap. It's meant for
 * emergencies, so there is deliberately no "are you sure?".
 */
export default function ChatHeader({ friend, typing = false, onClear }) {
  const { online, lastSeenAt } = usePresence(friend)
  const { text, tone } = presenceLabel({ typing, online, lastSeenAt })
  const [infoOpen, setInfoOpen] = useState(false)
  return (
    <header className="flex min-h-16 shrink-0 items-center gap-3 border-b border-gray-200 bg-white px-3 pt-safe md:px-5">
      <Link to="/" aria-label="Back to chats" className="-ml-2 rounded-full p-2 text-gray-600 hover:bg-gray-100 md:hidden">
        <ArrowLeft className="h-6 w-6" />
      </Link>
      {/* The name is the button; its ::after stretches over the photo and status line too, so the
          whole block is one tap target while the heading stays a heading. */}
      <div className="relative flex min-w-0 items-center gap-3">
        <Avatar name={friend.name} seed={friend.email} online={online} />
        <div className="min-w-0">
          <h1 className="text-[16px] font-semibold leading-tight">
            <button
              type="button"
              onClick={() => setInfoOpen(true)}
              aria-haspopup="dialog"
              title="Contact info"
              className="block max-w-full truncate text-left after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-blue-500"
            >
              {friend.name}
            </button>
          </h1>
          {/* aria-live so assistive tech hears "typing…" appear without moving focus */}
          <p aria-live="polite" className={cn('h-4 truncate text-xs leading-4', TONE[tone])}>{text}</p>
        </div>
      </div>
      {onClear && (
        <button
          type="button"
          onClick={onClear}
          aria-label="Clear chat"
          title="Clear chat (only for you)"
          className="ml-auto flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-red-600 text-white shadow-sm transition-colors hover:bg-red-700 active:bg-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 focus-visible:ring-offset-2"
        >
          <Trash2 className="h-5 w-5" aria-hidden="true" />
        </button>
      )}
      {infoOpen && <ContactInfoDialog friend={friend} onClose={() => setInfoOpen(false)} />}
    </header>
  )
}
