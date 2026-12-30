import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ImagePlus } from 'lucide-react'
import MessageList from './MessageList'
import Composer from './Composer'
import ImageLightbox from './ImageLightbox'
import ImagePreviewDialog from './ImagePreviewDialog'
import ChatHeader from './ChatHeader'
import MessageActionsDialog from './MessageActionsDialog'
import { useToast } from '../ui/toast'
import { useMessages } from '../../hooks/useMessages'
import { useChats } from '../../hooks/chatsContext'
import { useIsVisible } from '../../hooks/useVisibility'
import { markConversationRead } from '../../lib/api/chats'
import { quoteSummary } from '../../lib/format'
import { summarizeReactions } from '../../lib/reactions'

/** The open conversation. Remounted (via key) per conversation so all state resets cleanly. */
export default function ChatThread({ conversationId, meId, friend }) {
  const { setActiveConversation, markReadLocal, refresh, clearChatLocal } = useChats()
  const visible = useIsVisible()
  const m = useMessages(conversationId, meId)
  const toast = useToast()
  const [actions, setActions] = useState(null) // { id, view }: message whose sheet is open, and on which view
  const [editingId, setEditingId] = useState(null)
  const [replyId, setReplyId] = useState(null) // message the next one sent will reply to
  const [pickedImage, setPickedImage] = useState(null)
  const [lightbox, setLightbox] = useState(null)
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0) // dragenter/leave fire for every child element; count them

  useEffect(() => {
    setActiveConversation(conversationId)
    return () => setActiveConversation(null)
  }, [conversationId, setActiveConversation])

  // Mark as read when a message from them is on screen (tab visible), not merely received.
  const lastIncomingId = useMemo(() => m.messages.findLast((x) => x.sender_id !== meId && !x.pending)?.id, [m.messages, meId])
  const needsRead = m.status === 'ready' && visible && (lastIncomingId || friend.unread > 0)
  useEffect(() => {
    if (!needsRead) return
    const t = setTimeout(() => {
      markConversationRead(conversationId)
      markReadLocal(conversationId)
    }, 300)
    return () => clearTimeout(t)
  }, [needsRead, lastIncomingId, conversationId, markReadLocal])

  const actionsMessage = actions ? m.messages.find((x) => x.id === actions.id) : null
  const editingMessage = editingId ? m.messages.find((x) => x.id === editingId) : null
  const editing = editingMessage && !editingMessage.deleted_at ? { id: editingMessage.id, content: editingMessage.content } : null
  // Gone from the list (e.g. deleted for me in another tab) = nothing left to reply to.
  const replyMessage = replyId ? m.messages.find((x) => x.id === replyId) : null
  const replyTo = replyMessage ? { id: replyMessage.id, quote: quoteSummary(replyMessage, { meId, friendName: friend.name }) } : null

  // One thing at a time in the message box: replying and editing replace each other.
  // (stable, like the handlers below: they go to every message bubble, which only redraws when its props change)
  const startReply = useCallback((id) => { setEditingId(null); setReplyId(id) }, [])
  const startEdit = (id) => { setReplyId(null); setEditingId(id) }
  // Whatever is sent next (text, photo or voice note) is the reply; after that the box is back to normal.
  const takeReply = () => {
    setReplyId(null)
    return { replyToId: replyTo?.id ?? null }
  }

  const saveEdit = (id, text) => {
    setEditingId(null)
    m.editMessage(id, text).catch((e) => toast.show(e.message))
  }
  const react = (id, emoji) => m.react(id, emoji).catch((e) => toast.show(e.message))
  const copy = (id) => {
    const text = m.messages.find((x) => x.id === id)?.content
    if (!text) return
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(text))
      .then(() => toast.show('Copied', 'success'), () => toast.show("Couldn't copy the message."))
  }
  const openActions = useCallback((id) => setActions({ id, view: 'menu' }), [])
  const openReactions = useCallback((id) => setActions({ id, view: 'reactions' }), [])
  const removeForEveryone = (id) => m.deleteMessage(id).catch((e) => toast.show(e.message))
  // The chat-list preview/unread count may have been showing the message we just removed.
  const removeForMe = (id) => m.hideMessage(id).then(() => refresh()).catch((e) => toast.show(e.message))

  // The red button: no questions asked. The messages and the chat-list line go at once, then the server
  // is told; if it refuses, everything comes back (the hook restores the messages, refresh the list).
  const clearChat = () => {
    setActions(null)
    setEditingId(null)
    setReplyId(null)
    clearChatLocal(conversationId)
    m.clearChat().catch((e) => { refresh(); toast.show(e.message) })
  }

  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files')
  const dropHandlers = {
    onDragEnter: (e) => { if (hasFiles(e)) { dragDepth.current += 1; setDragging(true) } },
    onDragOver: (e) => { if (hasFiles(e)) e.preventDefault() },
    onDragLeave: (e) => { if (hasFiles(e) && --dragDepth.current <= 0) { dragDepth.current = 0; setDragging(false) } },
    onDrop: (e) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      dragDepth.current = 0
      setDragging(false)
      const file = [...e.dataTransfer.files].find((f) => f.type.startsWith('image/'))
      if (file && m.status === 'ready') setPickedImage(file)
    },
  }

  return (
    <>
    <ChatHeader friend={friend} typing={m.friendTyping} onClear={clearChat} />
    <div className="relative flex min-h-0 flex-1 flex-col" {...dropHandlers}>
      <MessageList
        messages={m.messages}
        originals={m.originals}
        meId={meId}
        friendName={friend.name}
        status={m.status}
        error={m.error}
        hasMore={m.hasMore}
        loadingMore={m.loadingMore}
        onLoadEarlier={m.loadEarlier}
        onReload={m.reload}
        onRetry={m.retry}
        onDiscard={m.discard}
        onOpenImage={setLightbox}
        onOpenActions={openActions}
        onReply={startReply}
        reactions={m.reactions}
        onOpenReactions={openReactions}
        friendTyping={m.friendTyping}
      />
      <Composer
        key={editing ? `edit-${editing.id}` : 'compose'}
        conversationId={conversationId}
        disabled={m.status !== 'ready'}
        onSendText={(text) => m.sendText(text, takeReply())}
        onPickImage={setPickedImage}
        onSendAudio={(recording) => m.sendAudio(recording, takeReply())}
        onTyping={m.notifyTyping}
        editing={editing}
        onSaveEdit={saveEdit}
        onCancelEdit={() => setEditingId(null)}
        replyTo={replyTo}
        onCancelReply={() => setReplyId(null)}
      />

      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 border-4 border-dashed border-blue-400 bg-blue-50/90 text-blue-700">
          <ImagePlus className="h-10 w-10" />
          <p className="font-medium">Drop a photo to send it to {friend.name}</p>
        </div>
      )}

      {pickedImage && (
        // mounted only while a photo is selected, so caption/error state never leaks between picks
        <ImagePreviewDialog
          file={pickedImage}
          onClose={() => setPickedImage(null)}
          onSend={(prepared, caption) => { m.sendImage(prepared, caption, takeReply()); setPickedImage(null) }}
        />
      )}
      <ImageLightbox image={lightbox} onClose={() => setLightbox(null)} />

      {actionsMessage && (
        <MessageActionsDialog
          key={`${actionsMessage.id}-${actions.view}`}
          message={actionsMessage}
          meId={meId}
          friendName={friend.name}
          reactions={summarizeReactions(m.reactions?.get(actionsMessage.id), { meId, friendName: friend.name })}
          initialView={actions.view}
          onClose={() => setActions(null)}
          onReact={react}
          onReply={startReply}
          onCopy={copy}
          onEdit={startEdit}
          onDeleteForEveryone={removeForEveryone}
          onDeleteForMe={removeForMe}
        />
      )}
    </div>
    </>
  )
}
