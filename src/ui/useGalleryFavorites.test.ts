import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { SubmissionWithRefs } from '../types'
import { useGalleryFavorites } from './useGalleryFavorites'

const photo: SubmissionWithRefs = {
  submission_id: 'shot', revision: 'original', kind: 'photo', media_path: 'red/tree-1-2-3-4.jpg',
  fk_team_id: 'red', fk_item_id: 'tree', fk_player_id: 'player', fk_last_judge_id: null,
  submission_status: 'Submitted', rejection_reason: null, created_at: '', last_modified: null,
  teams: { team_name: 'Red' }, players: { player_name: 'Pat' },
}
const video: SubmissionWithRefs = {
  ...photo, submission_id: 'clip', kind: 'video', media_path: 'red/leaf-5-6-7-8.mov',
}

it('stores only submission ID, kind and filename across judge sign-ins', async () => {
  const app = await mount()
  expect(app.store.size).toBe(0)
  await app.toggle(photo)
  expect([...app.store]).toEqual([['hunt:gallery-favorites:v1', '["shot:photo:tree-1-2-3-4.jpg"]']])
  await app.render('')
  expect(app.current.isFavorite(photo)).toBe(false)
  await app.toggle(video)
  await app.render('next-judge')
  expect(app.current.isFavorite(photo)).toBe(true)
  expect(app.current.isFavorite(video)).toBe(false)
  await app.toggle(photo)
  expect(app.store.size).toBe(0)
})

it('restores legacy timestamp filenames and distinguishes later uploads', async () => {
  const app = await mount()
  const legacy = { ...video, media_path: 'red/leaf-1735000000000.mp4' }
  await app.toggle(legacy)
  expect([...app.store.values()]).toEqual(['["clip:video:leaf-1735000000000.mp4"]'])
  await app.render('next-judge')
  expect(app.current.isFavorite(legacy)).toBe(true)
  expect(app.current.isFavorite({ ...legacy, media_path: 'red/leaf-1735000000001.mp4' })).toBe(false)
})

it('keeps favorites through rejection and undo but distinguishes replacement uploads', async () => {
  const app = await mount()
  await app.toggle(photo)
  for (const submission_status of ['Approved', 'Rejected', 'Submitted'] as const) {
    expect(app.current.isFavorite({ ...photo, submission_status, revision: 'reviewed' })).toBe(true)
  }
  expect(app.current.isFavorite({ ...photo, media_path: 'red/tree-1-2-3-5.jpg' })).toBe(false)
  expect(app.current.isFavorite({ ...photo, submission_id: 'another' })).toBe(false)
  expect(app.current.isFavorite({ ...photo, kind: 'video' })).toBe(false)
})

it('ignores missing paths, URLs and checkoffs', async () => {
  const app = await mount()
  const rows = [null, '', 'red/', 'https://example.org/red/tree.jpg'].map(media_path => ({ ...photo, media_path }))
  for (const row of [...rows, { ...photo, kind: 'checkoff' as const }]) {
    expect(app.current.isFavorite(row)).toBe(false)
    await app.toggle(row)
  }
  expect(app.store.size).toBe(0)
})

it('applies stale favorite and unfavorite clicks once while preserving another tab’s video', async () => {
  const app = await mount()
  const unstarred = app.current
  await app.toggle(photo)
  await app.toggle(video)
  await act(async () => unstarred.toggleFavorite(photo))
  expect(app.current.isFavorite(photo)).toBe(true)
  expect(app.current.isFavorite(video)).toBe(true)

  const starred = app.current
  await app.toggle(photo)
  await act(async () => starred.toggleFavorite(photo))
  await app.render('next-judge')
  expect(app.current.isFavorite(photo)).toBe(false)
  expect(app.current.isFavorite(video)).toBe(true)
})

it('reads the latest selections before writing and follows changes and clears from another tab', async () => {
  const app = await mount()
  await app.toggle(video)
  const [[key, saved]] = app.store
  await app.toggle(video)
  app.store.set(key, saved)
  await app.toggle(photo)
  expect(app.current.isFavorite(video)).toBe(true)
  app.store.set(key, saved)
  await app.notify(key)
  expect(app.current.isFavorite(photo)).toBe(false)
  app.store.clear()
  await app.notify(null)
  expect(app.current.isFavorite(video)).toBe(false)
})

it('warns on unavailable storage and leaves unreadable favorites untouched', async () => {
  const app = await mount()
  vi.stubGlobal('localStorage', undefined)
  await app.render('another-judge')
  expect(app.current.warning).toContain('load')
  vi.stubGlobal('localStorage', app.storage)
  app.store.set('hunt:gallery-favorites:v1', 'broken')
  await app.toggle(photo)
  expect(app.current.warning).toContain('load')
  expect([...app.store.values()]).toEqual(['broken'])
})

it('keeps the saved selection on quota failure and clears the warning on retry', async () => {
  const app = await mount()
  await app.toggle(video)
  app.storage.setItem.mockImplementationOnce(() => { throw new Error('quota') })
  await app.toggle(photo)
  expect(app.current.warning).toContain('save')
  expect(app.current.isFavorite(photo)).toBe(false)
  expect(app.current.isFavorite(video)).toBe(true)
  await app.toggle(photo)
  expect(app.current.warning).toBe('')
  expect(app.current.isFavorite(photo)).toBe(true)
})

async function mount() {
  const store = new Map<string, string>()
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: vi.fn(store.set.bind(store)), removeItem: store.delete.bind(store),
  }
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('document', Object.assign(new EventTarget(), { nodeType: 9 }))
  vi.stubGlobal('window', Object.assign(new EventTarget(), { document, HTMLIFrameElement: class {} }))
  const root = createRoot(document)
  onTestFinished(async () => {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  })
  let current!: ReturnType<typeof useGalleryFavorites>
  function Probe({ judge }: { judge: string }) {
    current = useGalleryFavorites(judge)
    return null
  }
  async function render(judge: string) {
    await act(async () => root.render(createElement(Probe, { judge, key: judge })))
  }
  await render('judge')
  return {
    store, storage, render, get current() { return current },
    toggle: (row: SubmissionWithRefs) => act(async () => current.toggleFavorite(row)),
    notify: (key: string | null) => act(async () => {
      window.dispatchEvent(Object.assign(new Event('storage'), { key }))
    }),
  }
}
