// What state is a message in, and what can its sender still do with it? (Pure; unit-tested.)

/**
 * failed | pending | sent | delivered | read
 *  sent      = saved on the server (one tick)
 *  delivered = the recipient's app received it (two ticks)
 *  read      = the recipient opened the chat (two coloured ticks)
 */
export function receiptState(m) {
  if (m.failed) return 'failed'
  if (m.pending) return 'pending'
  if (m.read_at) return 'read'
  if (m.delivered_at) return 'delivered'
  return 'sent'
}

const isSettled = (m) => !m.pending && !m.failed && !m.deleted_at

/** Edit: your own text message, at any age (no time limit; edit_message, migration 009). */
export const canEdit = (m, meId) => m.sender_id === meId && isSettled(m) && m.media_type === 'text'

/** Delete for me works on any message that has actually been sent (yours, theirs, or a "deleted" tombstone). */
export const canHide = (m) => !m.pending && !m.failed

/** Delete for everyone: only the sender, and only while it isn't already deleted. */
export const canDelete = (m, meId) => m.sender_id === meId && isSettled(m)

/** Reply works on anything sent and not deleted, yours or theirs (an unsent one has nothing to point at yet). */
export const canReply = (m) => isSettled(m)

/** Reactions: same rule (WhatsApp lets you react to your own messages too). */
export const canReact = (m) => isSettled(m)
