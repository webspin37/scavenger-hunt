import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { useSessionAuth } from './session'
import { purgeCaptures } from './upload-drafts'

const auth = vi.hoisted(() => ({
  getSession: vi.fn().mockResolvedValue({ data: { session: { user: { id: 'ada' } } } }),
  onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
}))
vi.mock('../supabase', () => ({ sb: { auth } }))
vi.mock('./upload-drafts', () => ({ purgeCaptures: vi.fn().mockResolvedValue(undefined) }))

it('aborts expired credentials without purging captures when Supabase emits SIGNED_OUT', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('document', Object.assign(new EventTarget(), { nodeType: 9 }))
  vi.stubGlobal('window', { document, HTMLIFrameElement: class {} })
  const root = createRoot(document)
  const clear = vi.fn()
  const setScreen = vi.fn()
  let session!: ReturnType<typeof useSessionAuth>
  function Probe() {
    session = useSessionAuth({ screen: 'app', setScreen, setErr: vi.fn() }, clear)
    return null
  }
  try {
    await act(async () => root.render(createElement(Probe)))
    const first = await session.ensureSession()
    const [changed] = auth.onAuthStateChange.mock.calls[0]
    await act(async () => changed('SIGNED_OUT', null))
    expect(first?.signal.aborted).toBe(true)
    expect(clear).toHaveBeenCalledOnce()
    expect(setScreen).toHaveBeenCalledWith('join')
    const restored = await session.ensureSession()
    expect(restored?.id).toBe(first?.id)
    expect(restored?.signal.aborted).toBe(false)
    expect(purgeCaptures).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
})
