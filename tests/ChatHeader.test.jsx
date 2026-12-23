// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import ChatHeader from '../src/components/chat/ChatHeader.jsx'
import { ChatsContext } from '../src/hooks/chatsContext.js'

const friend = (over = {}) => ({ friendId: 'f1', name: 'Alice', email: 'a@x.co', lastSeenAt: null, ...over })
const mount = (f, { typing = false, online = [], wentOffline = {}, onClear } = {}) =>
  render(
    <MemoryRouter>
      <ChatsContext.Provider value={{ onlineIds: new Set(online), wentOffline }}>
        <ChatHeader friend={f} typing={typing} onClear={onClear} />
      </ChatsContext.Provider>
    </MemoryRouter>,
  )

describe('ChatHeader status line', () => {
  it('says online (and shows the dot) when they are here', () => {
    mount(friend(), { online: ['f1'] })
    expect(screen.getByText('online')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Online' })).toBeInTheDocument()
  })
  it('says typing… in preference to online', () => {
    mount(friend(), { online: ['f1'], typing: true })
    expect(screen.getByText('typing…')).toBeInTheDocument()
    expect(screen.queryByText('online')).not.toBeInTheDocument()
  })
  it('shows last seen when they are away', () => {
    mount(friend({ lastSeenAt: new Date().toISOString() }))
    expect(screen.getByText(/^last seen today at/)).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'Online' })).not.toBeInTheDocument()
  })
  it('prefers the moment we watched them leave over the older stored last seen', () => {
    mount(friend({ lastSeenAt: '2020-01-01T10:00:00Z' }), { wentOffline: { f1: new Date().toISOString() } })
    expect(screen.getByText(/^last seen today at/)).toBeInTheDocument()
  })
  it('shows nothing (not "undefined") if they have never been seen', () => {
    mount(friend())
    expect(screen.queryByText(/last seen|online|typing/)).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Alice' })).toBeInTheDocument()
  })
  it('announces status changes politely to screen readers', () => {
    mount(friend(), { online: ['f1'] })
    expect(screen.getByText('online')).toHaveAttribute('aria-live', 'polite')
  })
})

describe('ChatHeader clear chat button', () => {
  it('is a red button at the right of the header that clears in one click, with no confirmation', async () => {
    const u = userEvent.setup()
    const onClear = vi.fn()
    mount(friend(), { onClear })
    const button = screen.getByRole('button', { name: 'Clear chat' })
    expect(button).toHaveClass('bg-red-600', 'ml-auto')
    expect(button).toHaveAttribute('title', 'Clear chat (only for you)')
    await u.click(button)
    expect(onClear).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })
  it('is not there when there is nothing to clear yet (no conversation)', () => {
    mount(friend())
    expect(screen.queryByRole('button', { name: 'Clear chat' })).not.toBeInTheDocument()
  })
  it('does not open contact info (it is a separate tap target from the name)', async () => {
    const u = userEvent.setup()
    mount(friend(), { onClear: vi.fn() })
    await u.click(screen.getByRole('button', { name: 'Clear chat' }))
    expect(screen.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
  })
})
