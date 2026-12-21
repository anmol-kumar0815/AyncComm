// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import ChatHeader from '../src/components/chat/ChatHeader.jsx'
import { ChatsContext } from '../src/hooks/chatsContext.js'
import { ToastProvider } from '../src/components/ui/toast.jsx'

const friend = (over = {}) => ({ friendId: 'f1', name: 'bob', profileName: 'bob', nickname: null, email: 'bob@x.co', lastSeenAt: null, ...over })

const mount = (f = friend(), setNickname = vi.fn(async () => {})) => {
  render(
    <MemoryRouter>
      <ToastProvider>
        <ChatsContext.Provider value={{ onlineIds: new Set(), wentOffline: {}, setNickname }}>
          <ChatHeader friend={f} />
        </ChatsContext.Provider>
      </ToastProvider>
    </MemoryRouter>,
  )
  return { u: userEvent.setup(), setNickname }
}
const openInfo = async (u) => {
  await u.click(screen.getByRole('button', { name: 'bob' }))
  return screen.getByRole('dialog', { name: 'Contact info' })
}

describe('Contact info and nicknames', () => {
  it('tapping the name in the chat header opens contact info, with their own name as the hint', async () => {
    const { u } = mount()
    expect(screen.getByRole('heading', { name: 'bob' })).toBeInTheDocument() // still a heading
    const dialog = await openInfo(u)
    expect(dialog).toHaveTextContent('bob@x.co')
    expect(screen.getByLabelText('Nickname')).toHaveValue('')
    expect(screen.getByLabelText('Nickname')).toHaveAttribute('placeholder', 'bob')
    expect(dialog).toHaveTextContent('Only you see this')
    expect(screen.queryByRole('button', { name: 'Remove nickname' })).not.toBeInTheDocument()
  })

  it('saves a tidied nickname, confirms and closes', async () => {
    const { u, setNickname } = mount()
    await openInfo(u)
    expect(screen.getByRole('button', { name: 'Save nickname' })).toBeDisabled() // nothing typed yet
    await u.type(screen.getByLabelText('Nickname'), '  Bob   the builder ')
    await u.click(screen.getByRole('button', { name: 'Save nickname' }))
    expect(setNickname).toHaveBeenCalledWith('f1', 'Bob the builder')
    expect(await screen.findByRole('status')).toHaveTextContent('Nickname saved.')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('shows only the nickname in the header once one is set', () => {
    mount(friend({ name: 'Bobby', nickname: 'Bobby' }))
    expect(screen.getByRole('heading', { name: 'Bobby' })).toBeInTheDocument()
    expect(screen.queryByText('bob')).not.toBeInTheDocument()
  })

  it('with a nickname set: the field starts with it, and Remove takes it off', async () => {
    const { u, setNickname } = mount(friend({ name: 'Bobby', nickname: 'Bobby' }))
    await u.click(screen.getByRole('button', { name: 'Bobby' }))
    expect(screen.getByLabelText('Nickname')).toHaveValue('Bobby')
    expect(screen.getByRole('button', { name: 'Save nickname' })).toBeDisabled() // unchanged
    await u.click(screen.getByRole('button', { name: 'Remove nickname' }))
    expect(setNickname).toHaveBeenCalledWith('f1', null)
    expect(await screen.findByRole('status')).toHaveTextContent('Nickname removed.')
  })

  it('clearing the field and saving removes it too', async () => {
    const { u, setNickname } = mount(friend({ name: 'Bobby', nickname: 'Bobby' }))
    await u.click(screen.getByRole('button', { name: 'Bobby' }))
    await u.clear(screen.getByLabelText('Nickname'))
    await u.type(screen.getByLabelText('Nickname'), '   ')
    await u.click(screen.getByRole('button', { name: 'Save nickname' }))
    expect(setNickname).toHaveBeenCalledWith('f1', null)
  })

  it('limits the field to 60 characters', async () => {
    const { u } = mount()
    await openInfo(u)
    expect(screen.getByLabelText('Nickname')).toHaveAttribute('maxLength', '60')
  })

  it('says why if saving fails, and stays open so you can try again', async () => {
    const { u } = mount(friend(), vi.fn(async () => { throw new Error('You can only give a nickname to someone in your friends list.') }))
    await openInfo(u)
    await u.type(screen.getByLabelText('Nickname'), 'Bobby{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('friends list')
    expect(screen.getByRole('dialog', { name: 'Contact info' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save nickname' })).toBeEnabled()
  })
})
