import { useState } from 'react'
import { Dialog } from '../ui/dialog'
import { Avatar } from '../ui/avatar'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Spinner } from '../ui/spinner'
import { useToast } from '../ui/toast'
import { useChats } from '../../hooks/chatsContext'

/** Must match the limit in set_contact_nickname (migration 010). */
export const NICKNAME_MAX = 60

/** Same clean-up the database does: runs of whitespace become one space, no space at the ends. */
const tidy = (s) => s.replace(/\s+/g, ' ').trim()

/**
 * A friend's details, and the nickname you give them (tap their name in the chat header). Only you
 * see the nickname; your app shows it instead of the name they chose, everywhere. Mounted only
 * while open.
 */
export default function ContactInfoDialog({ friend, onClose }) {
  const { setNickname } = useChats()
  const toast = useToast()
  const current = friend.nickname ?? ''
  const theirName = friend.profileName || friend.name
  const [value, setValue] = useState(current)
  const [busy, setBusy] = useState(false)
  const next = tidy(value)

  const save = async (nickname) => {
    setBusy(true)
    try {
      await setNickname(friend.friendId, nickname)
      toast.show(nickname ? 'Nickname saved.' : 'Nickname removed.', 'success')
      onClose()
    } catch (err) {
      toast.show(err.message)
      setBusy(false)
    }
  }

  return (
    <Dialog open onClose={onClose} title="Contact info">
      <div className="flex items-center gap-3 pb-4">
        <Avatar name={friend.name} seed={friend.email} size="lg" />
        <div className="min-w-0">
          <p className="truncate font-semibold">{friend.name}</p>
          <p className="truncate text-sm text-gray-500">{friend.email}</p>
        </div>
      </div>
      <form onSubmit={(e) => { e.preventDefault(); save(next || null) }} className="space-y-3">
        <div>
          <label htmlFor="nickname" className="mb-1.5 block text-sm font-medium text-gray-700">Nickname</label>
          <Input
            id="nickname"
            maxLength={NICKNAME_MAX}
            autoComplete="off"
            placeholder={theirName}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <p className="mt-1.5 text-xs text-gray-500">
            Only you see this. Your chats show it instead of their own name, {theirName}.
          </p>
        </div>
        <Button type="submit" className="w-full" disabled={busy || next === current}>
          {busy ? <Spinner className="text-white" /> : 'Save nickname'}
        </Button>
        {current && (
          <Button variant="ghost" className="w-full" disabled={busy} onClick={() => save(null)}>
            Remove nickname
          </Button>
        )}
      </form>
    </Dialog>
  )
}
