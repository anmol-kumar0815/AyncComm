// Pure reaction logic (no React, no Supabase). Reactions are kept per message as
// messageId -> { [userId]: { emoji, at } }: one emoji per person, like WhatsApp.

/** The quick row in the message sheet (WhatsApp's defaults). Anything else comes from the full picker. */
export const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏']

/** Picking the emoji you already put on takes it off; any other one replaces it. null = take it off. */
export const nextReaction = (current, picked) => (picked && picked !== current ? picked : null)

/**
 * Apply reaction rows ({ message_id, user_id, emoji, reacted_at }; emoji null = taken off) to the map.
 * `completeFor`: message ids these rows are the whole truth for (a fetch), so anything else we had
 * for them goes. Never mutates; returns a new Map.
 */
export function applyReactions(map, rows, completeFor = []) {
  const next = new Map(map)
  for (const id of completeFor) next.delete(id)
  for (const r of rows) {
    const byUser = { ...next.get(r.message_id) }
    if (r.emoji) byUser[r.user_id] = { emoji: r.emoji, at: r.reacted_at }
    else delete byUser[r.user_id]
    if (Object.keys(byUser).length > 0) next.set(r.message_id, byUser)
    else next.delete(r.message_id)
  }
  return next
}

/**
 * What the UI shows for one message's reactions, or null if it has none:
 *  list   [{ userId, name, emoji, mine, at }] in the order they were added
 *  emojis distinct emojis, most used first (the pill under the bubble)
 *  total  how many people reacted;  mine  my emoji or null
 */
export function summarizeReactions(byUser, { meId, friendName }) {
  const list = Object.entries(byUser ?? {})
    .map(([userId, r]) => ({ userId, name: userId === meId ? 'You' : friendName, emoji: r.emoji, mine: userId === meId, at: r.at }))
    .sort((a, b) => new Date(a.at) - new Date(b.at))
  if (list.length === 0) return null
  const count = new Map()
  for (const r of list) count.set(r.emoji, (count.get(r.emoji) ?? 0) + 1)
  const emojis = [...count.keys()].sort((a, b) => count.get(b) - count.get(a)) // stable: ties keep first-added order
  return { list, emojis, total: list.length, mine: list.find((r) => r.mine)?.emoji ?? null }
}

/** "Reactions: You 👍, Alice ❤️" for screen readers. */
export const reactionsLabel = (summary) => `Reactions: ${summary.list.map((r) => `${r.name} ${r.emoji}`).join(', ')}`
