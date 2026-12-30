import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, ImagePlus, Mic, Pencil, Send, Smile, Keyboard, X } from 'lucide-react'
import { Button } from '../ui/button'
import { cn } from '../../lib/utils'
import EmojiPanel from './EmojiPanel'
import QuotedMessage from './QuotedMessage'
import VoiceRecorderBar from './VoiceRecorderBar'
import { useToast } from '../ui/toast'
import { useVoiceRecorder } from '../../hooks/useVoiceRecorder'
import { insertAtCaret, MAX_MESSAGE_LENGTH, prepareText } from '../../lib/text'

const drafts = new Map() // conversationId -> unsent text, so switching chats doesn't lose what you typed
const MAX_HEIGHT = 140
const TYPING_RESEND_MS = 3000 // while someone keeps typing, tell the other side at most this often
const isTouchDevice = () => window.matchMedia?.('(pointer: coarse)').matches
const countLines = (text) => text.split('\n').length

/**
 * `editing` ({ id, content }) switches the box into "edit this message" mode: pre-filled, Enter saves,
 * Esc cancels, no photo/voice buttons. The parent remounts us (key) when that changes, so normal
 * drafts are untouched by an edit.
 *
 * `replyTo` ({ id, quote }) shows what the next message will reply to, above the box. It doesn't
 * remount us (the draft stays); the parent attaches it to whatever is sent next (text, photo or
 * voice note) and clears it. Esc or the X cancels it.
 */
export default function Composer({ conversationId, disabled, onSendText, onPickImage, onSendAudio, onTyping, editing = null, onSaveEdit, onCancelEdit, replyTo = null, onCancelReply }) {
  const toast = useToast()
  const isEditing = Boolean(editing)
  const [text, setText] = useState(() => (editing ? editing.content : drafts.get(conversationId) ?? ''))
  const typingSentAt = useRef(0)
  const [emojiOpen, setEmojiOpen] = useState(false)
  const areaRef = useRef(null)
  const fileRef = useRef(null)
  const textRef = useRef(text)
  const replyId = replyTo?.id

  useEffect(() => {
    textRef.current = text
  }, [text])
  // Starting a reply puts you straight into the box, ready to type it.
  useEffect(() => {
    if (replyId) areaRef.current?.focus()
  }, [replyId])
  useEffect(() => {
    if (isEditing) return // an edit in progress is not a draft
    const id = conversationId
    return () => {
      const t = textRef.current
      if (t.trim()) drafts.set(id, t)
      else drafts.delete(id)
    }
  }, [conversationId, isEditing])

  // Grow with the content up to ~5 lines, then scroll.
  // Measuring the box means collapsing it ('auto') and laying it out again, and that lays out the
  // whole chat above it as well. Doing that on every keystroke made typing lag on phones. So the box
  // is only collapsed when it may need to get shorter (text removed while it's taller than one line).
  // Growing needs no collapse: scrollHeight already says how tall the text is.
  const last = useRef({ length: 0, lines: 0 }) // the text the box was last sized for
  useLayoutEffect(() => {
    const el = areaRef.current
    if (!el) return
    const lines = countLines(text)
    const shrank = text.length < last.current.length || lines < last.current.lines
    last.current = { length: text.length, lines }
    const height = parseFloat(el.style.height) || 0 // 0 = one line, its natural size
    if (shrank) {
      if (!height) return // already one line
      if (height >= MAX_HEIGHT && el.scrollHeight > MAX_HEIGHT) return // still more than fits
      el.style.height = '' // back to one line, to measure from there
      if (el.scrollHeight <= el.clientHeight) return // and one line is enough again
    } else if (height >= MAX_HEIGHT || el.scrollHeight <= el.clientHeight) {
      return // already as tall as it gets, or still fits
    }
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`
  }, [text])

  const canSend = prepareText(text) !== null && !disabled

  const deliverRecording = useCallback((result) => {
    if (!result) return
    if (result.tooShort) toast.show('Voice note too short. Tap the microphone and keep talking.', 'info')
    else onSendAudio(result)
  }, [onSendAudio, toast])
  const recorder = useVoiceRecorder({
    onAutoStop: (result) => { deliverRecording(result); if (result?.blob) toast.show('Reached the 5 minute limit, so your voice note was sent.', 'success') },
  })
  const startRecording = async () => {
    setEmojiOpen(false)
    const r = await recorder.start()
    if (!r.ok && r.error) toast.show(r.error)
  }
  const sendRecording = useCallback(async () => deliverRecording(await recorder.stop()), [deliverRecording, recorder])

  const stopTyping = useCallback(() => {
    if (typingSentAt.current) { typingSentAt.current = 0; onTyping?.(false) }
  }, [onTyping])

  const send = useCallback(() => {
    const t = prepareText(textRef.current)
    if (!t || disabled) return
    if (editing) {
      if (t === editing.content) onCancelEdit() // nothing changed: just leave edit mode
      else onSaveEdit(editing.id, t)
      return
    }
    onSendText(t)
    stopTyping()
    setText('')
    setEmojiOpen(false)
    areaRef.current?.focus()
  }, [disabled, onSendText, editing, onSaveEdit, onCancelEdit, stopTyping])

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      if (emojiOpen) setEmojiOpen(false)
      else if (isEditing) onCancelEdit()
      else if (replyTo) onCancelReply()
      return
    }
    // Enter sends on desktop; on phones Enter is a newline (there's a Send button).
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !isTouchDevice()) {
      e.preventDefault()
      send()
    }
  }

  // Typing indicator: "typing" at most every few seconds while there is text, "stopped" when the box empties.
  const onChange = (e) => {
    const value = e.target.value
    setText(value)
    if (isEditing || !onTyping) return
    if (value.trim()) {
      const now = Date.now()
      if (now - typingSentAt.current > TYPING_RESEND_MS) { typingSentAt.current = now; onTyping(true) }
    } else {
      stopTyping()
    }
  }

  const addEmoji = (emoji) => {
    const el = areaRef.current
    const { text: next, caret } = insertAtCaret(text, el?.selectionStart, el?.selectionEnd, emoji)
    setText(next)
    if (!isTouchDevice()) {
      requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(caret, caret) })
    } else {
      requestAnimationFrame(() => el?.setSelectionRange(caret, caret))
    }
  }

  const onFileChosen = (e) => {
    const file = e.target.files?.[0]
    e.target.value = '' // allow choosing the same file again later
    if (file) onPickImage(file)
  }

  // Pasting a screenshot / copied image straight into the box.
  const onPaste = (e) => {
    const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'))
    if (file) { e.preventDefault(); onPickImage(file) }
  }

  const toggleEmoji = () => {
    // On phones, hide the keyboard while the emoji panel is up (tapping the box brings it back);
    // on desktop keep typing focus where it was.
    if (emojiOpen) areaRef.current?.focus()
    else if (isTouchDevice()) areaRef.current?.blur()
    setEmojiOpen(!emojiOpen)
  }

  const replyBar = replyTo && !isEditing && (
    <div className="flex items-center gap-2 border-t border-gray-200 bg-gray-50 px-3 py-2 md:px-4">
      <QuotedMessage quote={replyTo.quote} className="min-w-0 flex-1 bg-white" />
      <button type="button" onClick={onCancelReply} aria-label="Cancel reply" className="shrink-0 rounded-full p-1.5 text-gray-500 hover:bg-gray-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
        <X className="h-5 w-5" />
      </button>
    </div>
  )

  if (recorder.phase === 'recording') {
    return (
      <div className="bg-white">
        {replyBar /* the voice note is sent as the reply, so keep showing what it answers */}
        <VoiceRecorderBar elapsedMs={recorder.elapsedMs} level={recorder.level} onCancel={recorder.cancel} onSend={sendRecording} />
      </div>
    )
  }

  return (
    <div className="bg-white">
      {emojiOpen && <EmojiPanel onPick={addEmoji} />}
      {replyBar}
      {isEditing && (
        <div className="flex items-center gap-2 border-t border-blue-100 bg-blue-50 px-4 py-2 text-sm text-blue-900">
          <Pencil className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="flex-1 font-medium">Editing message</span>
          <button type="button" onClick={onCancelEdit} aria-label="Cancel editing" className="rounded-full p-1 hover:bg-blue-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      <div className="flex items-end gap-1.5 border-t border-gray-200 px-2 pt-2 [--pad-b:0.5rem] pb-safe md:px-4">
        <Button
          variant="ghost"
          size="icon"
          onClick={toggleEmoji}
          aria-label={emojiOpen ? 'Show keyboard' : 'Insert emoji'}
          aria-pressed={emojiOpen}
          className="text-gray-500"
        >
          {emojiOpen ? <Keyboard className="h-6 w-6" /> : <Smile className="h-6 w-6" />}
        </Button>

        {!isEditing && (
          <>
            <Button variant="ghost" size="icon" disabled={disabled} onClick={() => fileRef.current?.click()} aria-label="Send a photo" className="text-gray-500">
              <ImagePlus className="h-6 w-6" />
            </Button>
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" className="hidden" onChange={onFileChosen} />
          </>
        )}

        <textarea
          ref={areaRef}
          value={text}
          rows={1}
          maxLength={MAX_MESSAGE_LENGTH}
          onChange={onChange}
          autoFocus={isEditing}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onFocus={() => { if (isTouchDevice()) setEmojiOpen(false) }}
          placeholder={isEditing ? 'Edit your message' : 'Type a message'}
          aria-label={isEditing ? 'Edit message' : 'Message'}
          enterKeyHint="enter"
          className={cn(
            'min-h-11 flex-1 resize-none rounded-3xl bg-gray-100 px-4 py-[10px] text-base leading-6 text-gray-900',
            'placeholder:text-gray-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40',
          )}
        />

        {/* One slot, two jobs: microphone while the box is empty, send once there's text. */}
        {isEditing ? (
          <Button size="icon" onClick={send} disabled={!canSend} aria-label="Save changes" className="rounded-full">
            <Check className="h-5 w-5" />
          </Button>
        ) : text.trim() ? (
          <Button size="icon" onClick={send} disabled={!canSend} aria-label="Send message" className="rounded-full">
            <Send className="h-5 w-5" />
          </Button>
        ) : (
          <Button
            size="icon"
            onClick={startRecording}
            disabled={disabled || recorder.phase === 'starting'}
            aria-label="Record a voice note"
            className="rounded-full"
          >
            <Mic className="h-5 w-5" />
          </Button>
        )}
      </div>
    </div>
  )
}
