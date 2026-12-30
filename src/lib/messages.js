// Pure message-list logic: merging server/optimistic/realtime copies of the
// same message, and shaping the list for display.

const byTime = (a, b) => {
  const t = new Date(a.created_at) - new Date(b.created_at)
  if (t !== 0) return t
  return String(a.id).localeCompare(String(b.id))
}

/**
 * Merge `incoming` into `existing`, de-duplicating by id (incoming wins, but a
 * confirmed server copy is never downgraded back to a pending one) and keeping
 * chronological order. Never mutates its arguments.
 */
export function mergeMessages(existing, incoming) {
  const map = new Map(existing.map((m) => [m.id, m]))
  for (const m of incoming) {
    const prev = map.get(m.id)
    if (prev && !prev.pending && !prev.failed && (m.pending || m.failed)) continue
    // keep the local blob preview URL so a just-sent image doesn't flicker
    map.set(m.id, prev?.localUrl && !m.localUrl ? { ...m, localUrl: prev.localUrl } : m)
  }
  return [...map.values()].sort(byTime)
}

/**
 * Annotate a chronological list with what the UI needs to render it:
 * day separators and whether a bubble starts/ends a run by the same sender.
 * Returns [{ kind:'day', key, date } | { kind:'message', key, message, startsRun, endsRun }]
 */
export function buildTimeline(messages) {
  const out = []
  let lastDay = null
  messages.forEach((m, i) => {
    const d = new Date(m.created_at)
    const day = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
    if (day !== lastDay) {
      out.push({ kind: 'day', key: `day-${day}`, date: d })
      lastDay = day
    }
    const prev = messages[i - 1]
    const next = messages[i + 1]
    const sameDay = (x) => x && new Date(x.created_at).toDateString() === d.toDateString()
    out.push({
      kind: 'message',
      key: m.id,
      message: m,
      startsRun: !(prev && prev.sender_id === m.sender_id && sameDay(prev)),
      endsRun: !(next && next.sender_id === m.sender_id && sameDay(next)),
    })
  })
  return out
}

/**
 * Fold the freshly fetched newest page into what we already show.
 *
 * Normally that's a plain merge. But if we were away long enough that the
 * newest page doesn't reach back to our newest known message (there's a hole
 * between them), merging would show a conversation with missing messages and
 * no way to fetch them. In that case we drop the stale history and keep only
 * the new page (plus unsent local messages) so "Load earlier" fills the gap
 * contiguously. Returns { messages, hasMore } where hasMore is set only when a
 * gap was cut, otherwise null (leave the existing value alone).
 */
export function mergeCatchUp(existing, page, pageHasMore) {
  const confirmed = existing.filter((m) => !m.pending && !m.failed)
  const newestKnown = confirmed.at(-1)
  const oldestInPage = page[0]
  const hasGap =
    pageHasMore && newestKnown && oldestInPage &&
    new Date(oldestInPage.created_at) > new Date(newestKnown.created_at)
  if (!hasGap) return { messages: mergeMessages(existing, page), hasMore: null }
  return { messages: mergeMessages(existing.filter((m) => m.pending || m.failed), page), hasMore: true }
}

/**
 * A server timestamp as microseconds since the epoch, for exact comparisons. Postgres keeps
 * microseconds and a JS Date only milliseconds, so two moments in the same millisecond would
 * otherwise look equal ("2026-12-24T10:00:00.123456+00:00" -> 1798106400123456).
 */
export function micros(ts) {
  if (ts instanceof Date) return ts.getTime() * 1000
  const s = String(ts)
  const frac = /\.(\d+)/.exec(s)
  const wholeSeconds = Date.parse(frac ? s.replace(frac[0], '') : s)
  return wholeSeconds * 1000 + (frac ? Number(frac[1].slice(0, 6).padEnd(6, '0')) : 0)
}

/**
 * Hidden by "clear chat"? `cut` is my cut-off (null = never cleared): messages sent at or before it
 * are gone for me. Unsent ones (still sending, or failed) are never cut: the server decides about
 * them when they land.
 */
export function isClearedBy(message, cut) {
  if (cut == null || message.pending || message.failed) return false
  return micros(message.created_at) <= micros(cut)
}

/**
 * Long chats keep only the newest messages on the page (see MessageList), because every bubble on
 * the page makes typing slower in Safari. `from` ({ id, at }: the oldest message shown, null = all of
 * them) gives the index of the first message to show. If that message is gone (deleted for me,
 * cleared), it's the first one sent at or after it; if there's none, all of them.
 */
export function windowStart(messages, from) {
  if (!from) return 0
  const i = messages.findIndex((m) => m.id === from.id)
  if (i >= 0) return i
  const at = micros(from.at)
  const j = messages.findIndex((m) => micros(m.created_at) >= at)
  return Math.max(0, j)
}
