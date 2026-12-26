import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SUBMISSIONS_CLOSED } from '../hunt-clock'
import { ITEM_TYPE, STATUS } from '../types'
import { CONNECTION_UNSURE } from './requests'
import { purgeCaptures, type Capture } from './upload-drafts'
import { useSubmissions } from './use-submissions'

const sb = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), storage: { from: vi.fn() } }))
vi.mock('../supabase', () => ({ sb }))

const player = { player_id: 'ada', player_name: 'Ada', fk_team_id: 'red', teams: null }
const item = { item_id: 'leaf', item_type: ITEM_TYPE.any, item_name: 'Leaf', item_points: 1, sort_by: 1 }
const video = new File(['original clip'], 'leaf.mov', { type: 'video/quicktime' })
const videoHeaders = { 'Content-Type': video.type, 'Content-Length': String(video.size) }
const run = '2026-12-21T14:00:00.123456+00:00'
const earlierHunt = { code: '23514', message: 'This capture belongs to an earlier hunt.' }
const prior = {
  fk_item_id: 'leaf', fk_team_id: 'red', revision: 'v1',
  kind: 'video', media_path: 'red/old.mov', submission_status: STATUS.submitted,
}
const lookup = vi.fn()
const list = vi.fn()
const upload = vi.fn()
const head = vi.fn<typeof fetch>()
const checkRun = vi.fn()
const remove = vi.fn()
const notice = vi.fn()
const offline = { error: Error('offline') }

// Keep request success and transaction commit separate, including a late quota failure.
function localStore() {
  const records = new Map<string, Capture>()
  const commit = vi.fn((finish: (success: boolean) => void) => finish(true))
  function transaction() {
    const pending = new Map(records)
    const read = { result: [...records.values()], onsuccess: () => {} }
    const store = {
      getAll: () => read,
      add: (entry: Capture) => pending.set(entry.id, entry),
      delete: (id: string) => pending.delete(id),
    }
    const tx = { objectStore: () => store, oncomplete: () => {}, onabort: () => {} }
    queueMicrotask(() => {
      read.onsuccess()
      commit(success => {
        if (!success) return tx.onabort()
        records.clear()
        for (const [id, record] of pending) records.set(id, record)
        tx.oncomplete()
      })
    })
    return tx
  }
  vi.stubGlobal('indexedDB', { open() {
    const open = { result: { transaction, close: vi.fn() }, onsuccess: () => {} }
    queueMicrotask(() => open.onsuccess())
    return open
  } })
  return { commit, records }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const query = {
    select: () => query, eq: () => query, order: list, maybeSingle: lookup,
  }
  sb.from.mockReturnValue(query)
  list.mockResolvedValue({ data: [], error: null })
  lookup.mockResolvedValue({ data: null, error: null })
  upload.mockResolvedValue({ error: null })
  remove.mockResolvedValue({ error: null })
  vi.stubGlobal('fetch', head)
  head.mockResolvedValue(new Response(null, { status: 404 }))
  checkRun.mockResolvedValue(null)
  sb.storage.from.mockImplementation((bucket: string) => ({
    upload, remove,
    getPublicUrl: (path: string) => ({
      data: { publicUrl: `https://game.test/storage/v1/object/public/${bucket}/${path}` },
    }),
  }))
  sb.rpc.mockResolvedValue({ error: null, data: [] })
})

let root: ReturnType<typeof createRoot> | undefined

async function mount(member = player, startedAt: string | null = run, photosOpen = true) {
  if (root) await act(async () => root?.unmount())
  vi.stubGlobal('document', Object.assign(new EventTarget(), { nodeType: 9 }))
  vi.stubGlobal('window', { document, HTMLIFrameElement: class {} })
  root = createRoot(document)
  const controller = new AbortController()
  let result!: ReturnType<typeof useSubmissions>
  function Probe() {
    result = useSubmissions({
      session: { role: 'player', player: member }, startedAt, photosOpen,
      items: [item], signal: controller.signal, setErr: notice, checkRun,
    })
    return null
  }
  await act(async () => root?.render(createElement(Probe)))
  return {
    get actions() { return result.playerActions },
    get drafts() { return result.playerActions.drafts },
    controller,
    async restart(next: string) {
      startedAt = next
      await act(async () => root?.render(createElement(Probe)))
    },
    async refresh() { await act(async () => { await result.loadSubs() }) },
  }
}

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('commits the original and replacement intent before the first read', async () => {
  const { commit, records } = localStore()
  const game = await mount()
  let finish!: (ok: boolean) => void
  commit.mockImplementationOnce(done => { finish = done })
  lookup.mockResolvedValueOnce(offline)
  let sending!: Promise<string | null>
  await act(async () => { sending = game.actions.uploadVideo(item, video, 'v1') })
  expect(game.drafts.rows[0]).toMatchObject({
    saving: true, durable: false, canRetry: false, message: '',
  })
  expect(lookup).not.toHaveBeenCalled()
  await act(async () => { finish(true); await sending })
  const capture = [...records.values()][0]
  expect(capture).toMatchObject({
    expectedRevision: 'v1', playerId: 'ada', teamId: 'red', itemId: 'leaf',
    kind: 'video', startedAt: run, path: `red/leaf-${capture.id}.mov`,
  })
  expect(capture.file).toBe(video)
  const restored = await mount()
  expect(restored.drafts.rows[0]).toMatchObject({
    id: capture.id, createdAt: capture.createdAt, durable: true, saving: false,
  })
  expect(lookup).toHaveBeenCalledOnce()
  expect(upload).not.toHaveBeenCalled()
  lookup.mockResolvedValueOnce({ data: prior, error: null })
  await act(async () => { expect(await restored.drafts.retry(capture.id)).toBeNull() })
  expect(sb.rpc).toHaveBeenCalledExactlyOnceWith('replace_team_photo', {
    p_media_path: `red/leaf-${capture.id}.mov`, p_item_id: 'leaf', p_kind: 'video',
    p_expected_revision: 'v1', p_expected_started_at: capture.startedAt,
  })
  expect(records.size).toBe(0)
  expect(restored.drafts.rows).toEqual([])
})

it('keeps both failed attempts for a clue and discards only the chosen file', async () => {
  const { records } = localStore()
  const game = await mount()
  upload.mockResolvedValue(offline)
  await act(async () => {
    await game.actions.uploadVideo(item, video)
    await game.actions.uploadVideo(item, video)
  })
  expect(records.size).toBe(2)
  const restored = await mount()
  const [one, two] = restored.drafts.rows
  await act(async () => restored.drafts.discard(one.id))
  expect([...records.keys()]).toEqual([two.id])
  expect(restored.drafts.rows).toHaveLength(1)
  expect(remove).not.toHaveBeenCalled()
})

function photoFiles() {
  const original = new File(['full resolution'], 'leaf.png', { type: 'image/png' })
  const resized = new Blob(['jpeg'], { type: 'image/jpeg' })
  vi.stubGlobal('createImageBitmap', async () => ({ width: 2000, height: 1200, close: vi.fn() }))
  Object.assign(document, { createElement: () => ({
    getContext: () => ({ drawImage: vi.fn() }),
    toBlob: (done: (blob: Blob) => void) => done(resized),
  }) })
  return { original, resized }
}

it('backs up the original photo rather than the resized JPEG', async () => {
  const { records } = localStore()
  const game = await mount()
  const { original, resized } = photoFiles()
  upload.mockResolvedValueOnce(offline)
  await act(async () => { await game.actions.uploadPhoto(item, original) })
  const stored = [...records.values()][0]
  expect(stored.file).toBe(original)
  expect(upload).toHaveBeenCalledWith(`red/leaf-${stored.id}.jpg`, resized, { contentType: 'image/jpeg' })
  expect((await mount()).drafts.rows[0].file.name).toBe('leaf.png')
})

it('requires a nonempty stored JPEG without comparing it to the original or a new encoding', async () => {
  const { records } = localStore()
  const game = await mount()
  const { original } = photoFiles()
  upload.mockRejectedValueOnce(Error('timeout'))
  await act(async () => { await game.actions.uploadPhoto(item, original) })
  const [capture] = records.values()
  const headers = { 'Content-Type': 'image/jpeg' }
  for (const metadata of [headers, { ...headers, 'Content-Length': '0' }]) {
    head.mockResolvedValueOnce(new Response(null, { headers: metadata }))
    await act(async () => { await game.drafts.retry(capture.id) })
    expect(records.get(capture.id)?.file).toBe(original)
    expect(sb.rpc).not.toHaveBeenCalled()
  }
  head.mockResolvedValueOnce(new Response(null, { headers: { ...headers, 'Content-Length': '1234' } }))
  await act(async () => { expect(await game.drafts.retry(capture.id)).toBeNull() })
  expect(upload).toHaveBeenCalledOnce()
  expect(sb.rpc).toHaveBeenCalledExactlyOnceWith('replace_team_photo', {
    p_item_id: item.item_id, p_kind: 'photo', p_media_path: capture.path, p_expected_started_at: run,
  })
})

it('protects another selection for a busy clue without a second network write', async () => {
  const { records } = localStore()
  const game = await mount()
  let finish!: (value: typeof offline) => void
  upload.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  let uploading!: Promise<string | null>
  await act(async () => { uploading = game.actions.uploadVideo(item, video) })
  expect(game.drafts.rows[0]).toMatchObject({ saving: true, durable: true, message: '' })
  await act(async () => {
    expect(await game.actions.uploadVideo(item, video)).toContain('already being updated')
  })
  expect(records.size).toBe(2)
  await act(async () => { finish(offline); await uploading })
  expect(game.drafts.rows).toHaveLength(2)
  expect(upload).toHaveBeenCalledOnce()
})

it('matches the path and kind after a lost response without replaying the write', async () => {
  const { records } = localStore()
  const game = await mount()
  sb.rpc.mockRejectedValueOnce(Error('timeout'))
  await act(async () => {
    expect(await game.actions.uploadVideo(item, video)).toBe(CONNECTION_UNSURE)
  })
  expect(records.size).toBe(1)
  const restored = await mount()
  const saved = { ...prior, media_path: upload.mock.calls[0][0] }
  list.mockResolvedValueOnce({ data: [{ ...saved, kind: 'photo' }], error: null })
  await restored.refresh()
  expect(restored.drafts.rows[0].canRetry).toBe(false)
  list.mockResolvedValueOnce({ data: [saved], error: null })
  await restored.refresh()
  expect(restored.drafts.rows).toEqual([])
  expect(records.size).toBe(0)
  expect(upload).toHaveBeenCalledOnce()
  expect(sb.rpc).toHaveBeenCalledOnce()
  expect(remove).not.toHaveBeenCalled()
})

it('rechecks for a late commit on Retry before a second upload', async () => {
  localStore()
  const game = await mount()
  sb.rpc.mockRejectedValueOnce(Error('timeout'))
  await act(async () => { await game.actions.uploadVideo(item, video) })
  const saved = { ...prior, media_path: upload.mock.calls[0][0] }
  lookup.mockResolvedValueOnce({ data: saved, error: null })
  await act(async () => { expect(await game.drafts.retry(game.drafts.rows[0].id)).toBeNull() })
  expect(game.drafts.rows).toEqual([])
  expect(upload).toHaveBeenCalledOnce()
  expect(sb.rpc).toHaveBeenCalledOnce()
})

it('reuses an interrupted storage upload without changing create into replace', async () => {
  localStore()
  const game = await mount()
  upload.mockRejectedValueOnce(Error('timeout'))
  await act(async () => { await game.actions.uploadVideo(item, video) })
  expect(head).not.toHaveBeenCalled()
  const restored = await mount()
  head.mockResolvedValueOnce(new Response(null, { headers: videoHeaders }))
  await act(async () => { await restored.drafts.retry(restored.drafts.rows[0].id) })
  const path = upload.mock.calls[0][0]
  expect(head).toHaveBeenCalledExactlyOnceWith(`https://game.test/storage/v1/object/public/videos/${path}`, {
    method: 'HEAD', cache: 'no-store', credentials: 'omit', redirect: 'error', signal: restored.controller.signal,
  })
  expect(upload).toHaveBeenCalledOnce()
  expect(sb.rpc).toHaveBeenCalledExactlyOnceWith('replace_team_photo', {
    p_item_id: 'leaf', p_media_path: path, p_kind: 'video', p_expected_started_at: run,
  })
})

it.each([400, 404])('requires a successful upload at the original path after a public HEAD %i', async status => {
  localStore()
  const game = await mount()
  upload.mockResolvedValue(offline)
  await act(async () => { await game.actions.uploadVideo(item, video) })
  const { id } = game.drafts.rows[0]
  head.mockResolvedValue(new Response(null, { status }))
  await act(async () => { await game.drafts.retry(id) })
  expect(upload).toHaveBeenNthCalledWith(2, `red/leaf-${id}.mov`, video, { contentType: video.type })
  expect(sb.rpc).not.toHaveBeenCalled()
  expect(game.drafts.rows[0].canRetry).toBe(true)
  upload.mockResolvedValueOnce({ error: null })
  await act(async () => { expect(await game.drafts.retry(id)).toBeNull() })
  expect(upload).toHaveBeenCalledTimes(3)
  expect(sb.rpc).toHaveBeenCalledOnce()
})

it.each([
  ['offline', () => Promise.reject(new TypeError('offline'))],
  ['HTML fallback', async () => new Response(null, { headers: { ...videoHeaders, 'Content-Type': 'text/html' } })],
  ['wrong media type', async () => new Response(null, { headers: { ...videoHeaders, 'Content-Type': 'image/jpeg' } })],
  ['partial object', async () => new Response(null, { headers: { ...videoHeaders, 'Content-Range': 'bytes 0-12/20' } })],
  ['server error', async () => new Response(null, { status: 503 })],
] as const)('keeps the draft without writing when public HEAD is inconclusive: %s', async (_, probe) => {
  const { records } = localStore()
  const game = await mount()
  upload.mockRejectedValueOnce(Error('timeout'))
  await act(async () => { await game.actions.uploadVideo(item, video) })
  head.mockImplementationOnce(probe)
  await act(async () => { await game.drafts.retry(game.drafts.rows[0].id) })
  expect(head).toHaveBeenCalledOnce()
  expect(upload).toHaveBeenCalledOnce()
  expect(sb.rpc).not.toHaveBeenCalled()
  expect(records.size).toBe(1)
  expect(game.drafts.rows[0].canRetry).toBe(true)
})

it.each([undefined, '0', String(video.size - 1), String(video.size + 1), `${video.size}junk`, `${video.size}e0`])(
  'retains the original without saving or overwriting a stored video with Content-Length %s', async length => {
    const { records } = localStore()
    const game = await mount()
    upload.mockRejectedValueOnce(Error('timeout'))
    await act(async () => { await game.actions.uploadVideo(item, video) })
    const [capture] = records.values()
    const headers = new Headers({ 'Content-Type': video.type })
    if (length !== undefined) headers.set('Content-Length', length)
    head.mockResolvedValueOnce(new Response(null, { headers }))
    await act(async () => { expect(await game.drafts.retry(capture.id)).not.toBeNull() })
    expect(upload).toHaveBeenCalledOnce()
    expect(sb.rpc).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(records.get(capture.id)?.file).toBe(video)
    expect(game.drafts.rows[0]).toMatchObject({ id: capture.id, saving: false, durable: true })
  },
)

it('keeps a zero-byte original video out of storage', async () => {
  const { records } = localStore()
  const game = await mount()
  const empty = new File([], video.name, { type: video.type })
  await act(async () => { await game.actions.uploadVideo(item, empty) })
  const [draft] = game.drafts.rows
  expect(records.get(draft.id)?.file).toBe(empty)
  expect(draft.canRetry).toBe(false)
  expect(upload).not.toHaveBeenCalled()
  expect(sb.rpc).not.toHaveBeenCalled()
})

it.each([200, 404])('stops a retry when the hunt changes during public HEAD %i', async status => {
  localStore()
  const game = await mount()
  upload.mockRejectedValueOnce(Error('timeout'))
  await act(async () => { await game.actions.uploadVideo(item, video) })
  let finish!: (response: Response) => void
  head.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  let retry!: Promise<string | null>
  await act(async () => { retry = game.drafts.retry(game.drafts.rows[0].id) })
  await game.restart('2026-12-21T14:01:00Z')
  await act(async () => {
    finish(new Response(null, { status, headers: videoHeaders }))
    expect(await retry).toBe(SUBMISSIONS_CLOSED)
  })
  expect(upload).toHaveBeenCalledOnce()
  expect(sb.rpc).not.toHaveBeenCalled()
})

it.each([earlierHunt, { code: '23514', message: 'This submission changed. Please try again.' }])(
  'leaves reused media intact after a previous timeout and a rejected retry: $message', async error => {
    localStore()
    const game = await mount()
    sb.rpc.mockRejectedValueOnce(Error('timeout'))
    await act(async () => { await game.actions.uploadVideo(item, video) })
    head.mockResolvedValueOnce(new Response(null, { headers: videoHeaders }))
    sb.rpc.mockResolvedValueOnce({ error })
    await act(async () => { expect(await game.drafts.retry(game.drafts.rows[0].id)).toBe(error.message) })
    expect(sb.rpc).toHaveBeenCalledTimes(2)
    expect(upload).toHaveBeenCalledOnce()
    expect(remove).not.toHaveBeenCalled()
    expect(game.drafts.rows[0]).toMatchObject({ file: video, message: error.message })
  },
)

it('saves a capture without a known run locally and never assigns it to a later hunt', async () => {
  const { records } = localStore()
  const game = await mount(player, null)
  await act(async () => { expect(await game.actions.uploadVideo(item, video)).toBe(SUBMISSIONS_CLOSED) })
  const [capture] = records.values()
  expect(capture).toMatchObject({ startedAt: null, file: video })
  await game.restart(run)
  await act(async () => { expect(await game.drafts.retry(capture.id)).toBe(earlierHunt.message) })
  expect(game.drafts.rows[0]).toMatchObject({ id: capture.id, durable: true, canRetry: false })
  expect(lookup).not.toHaveBeenCalled()
  expect(upload).not.toHaveBeenCalled()
  expect(sb.rpc).not.toHaveBeenCalled()
})

it('pins an in-flight replacement to its original run and removes only the rejected upload after restart', async () => {
  const { records } = localStore()
  const game = await mount()
  lookup.mockResolvedValue({ data: prior, error: null })
  let finish!: (result: { error: typeof earlierHunt }) => void
  sb.rpc.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  let saving!: Promise<string | null>
  await act(async () => { saving = game.actions.uploadVideo(item, video, prior.revision) })
  const [capture] = records.values()
  expect(sb.rpc).toHaveBeenCalledExactlyOnceWith('replace_team_photo', {
    p_item_id: item.item_id, p_kind: 'video', p_media_path: capture.path,
    p_expected_revision: prior.revision, p_expected_started_at: run,
  })
  await game.restart('2026-12-21T14:01:00Z')
  await act(async () => {
    finish({ error: earlierHunt })
    expect(await saving).toBe(earlierHunt.message)
  })
  expect(remove).toHaveBeenCalledExactlyOnceWith([capture.path])
  expect(records.get(capture.id)).toMatchObject({ file: video, startedAt: run })
  expect(game.drafts.rows[0]).toMatchObject({ canRetry: false, durable: true, message: earlierHunt.message })
})

it('stops a pending upload before the write when a new hunt starts', async () => {
  const { records } = localStore()
  const game = await mount()
  let finish!: (value: { error: null }) => void
  upload.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  let uploading!: Promise<string | null>
  await act(async () => { uploading = game.actions.uploadVideo(item, video) })
  await game.restart('2026-12-21T14:01:00Z')
  await act(async () => { finish({ error: null }); await uploading })
  expect(sb.rpc).not.toHaveBeenCalled()
  expect(remove).not.toHaveBeenCalled()
  expect(records.size).toBe(1)
  expect(game.drafts.rows[0].canRetry).toBe(false)
})

it('checks the server clock on explicit retry before trusting the last open reading', async () => {
  localStore()
  const game = await mount()
  lookup.mockResolvedValueOnce(offline)
  await act(async () => { await game.actions.uploadVideo(item, video) })
  const recovered = await mount()
  expect(checkRun).not.toHaveBeenCalled()
  checkRun.mockResolvedValueOnce(SUBMISSIONS_CLOSED)
  await act(async () => {
    expect(await recovered.drafts.retry(recovered.drafts.rows[0].id)).toBe(SUBMISSIONS_CLOSED)
  })
  expect(checkRun).toHaveBeenCalledOnce()
  expect(lookup).toHaveBeenCalledOnce()
  expect(upload).not.toHaveBeenCalled()
  expect(recovered.drafts.rows).toHaveLength(1)
})

it('retains a stale create for export instead of replacing a teammate’s entry', async () => {
  localStore()
  const game = await mount()
  lookup.mockResolvedValueOnce(offline)
  await act(async () => { await game.actions.uploadVideo(item, video) })
  const restored = await mount()
  lookup.mockResolvedValueOnce({ data: prior, error: null })
  list.mockResolvedValueOnce({ data: [prior], error: null })
  await act(async () => {
    expect(await restored.drafts.retry(restored.drafts.rows[0].id)).toContain('changed')
  })
  expect(restored.drafts.rows[0]).toMatchObject({ canRetry: false, saving: false, file: video })
  expect(upload).not.toHaveBeenCalled()
  expect(sb.rpc).not.toHaveBeenCalled()
})

it('scopes captures to a player and team, allows export across runs, and expires on next use', async () => {
  const { records } = localStore()
  const game = await mount(player, run, false)
  await act(async () => { expect(await game.actions.uploadVideo(item, video)).toBe(SUBMISSIONS_CLOSED) })
  expect(game.drafts.rows[0].canRetry).toBe(false)
  expect((await mount({ ...player, player_id: 'other' })).drafts.rows).toEqual([])
  expect((await mount({ ...player, fk_team_id: 'blue' })).drafts.rows).toEqual([])
  const next = await mount(player, '2026-12-21T18:00:00Z')
  expect(next.drafts.rows[0]).toMatchObject({ canRetry: false, file: video })
  await act(async () => { await next.drafts.retry(next.drafts.rows[0].id) })
  expect(lookup).not.toHaveBeenCalled()
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 24 * 60 * 60 * 1000)
  expect((await mount()).drafts.rows).toEqual([])
  expect(records.size).toBe(0)
})

it('keeps an invalid capture for export without contacting the server', async () => {
  localStore()
  const game = await mount()
  const invalid = new File(['clip'], 'bad.avi', { type: 'video/avi' })
  await act(async () => { await game.actions.uploadVideo(item, invalid) })
  const recovered = await mount()
  expect(recovered.drafts.rows[0]).toMatchObject({ durable: true, canRetry: false, file: invalid })
  expect(sb.from).not.toHaveBeenCalled()
})

it('purges only the departing player’s copies', async () => {
  const { records } = localStore()
  const ada = await mount(player, run, false)
  await act(async () => { await ada.actions.uploadVideo(item, video) })
  const other = await mount({ ...player, player_id: 'other' }, run, false)
  await act(async () => { await other.actions.uploadVideo(item, video) })
  expect(records.size).toBe(2)
  await purgeCaptures('ada')
  expect([...records.keys()]).toEqual([other.drafts.rows[0].id])
})

it.each(['quota', 'unavailable', 'denied'])('requires a local commit after %s before any network action', async reason => {
  const { commit, records } = localStore()
  const game = await mount()
  const available = indexedDB
  if (reason === 'quota') commit.mockImplementation(done => done(false))
  if (reason === 'unavailable') vi.stubGlobal('indexedDB', undefined)
  if (reason === 'denied') vi.stubGlobal('indexedDB', { open() { throw Error('denied') } })
  const warning = 'Free space or allow browser storage, then retry.'
  await act(async () => {
    expect(await game.actions.uploadVideo(item, video, 'v1')).toContain(warning)
  })
  const [draft] = game.drafts.rows
  expect(draft).toMatchObject({
    durable: false, file: video, canRetry: true, saving: false,
    message: expect.stringContaining(warning), createdAt: expect.any(Number),
  })
  await act(async () => { expect(await game.drafts.retry(draft.id)).toContain(warning) })
  expect(game.drafts.rows).toEqual([draft])
  expect(records.size).toBe(0)

  vi.stubGlobal('indexedDB', available)
  let finish!: (ok: boolean) => void
  let retry!: Promise<string | null>
  commit.mockImplementation(done => done(true)).mockImplementationOnce(done => { finish = done })
  await act(async () => { retry = game.drafts.retry(draft.id) })
  expect(checkRun).not.toHaveBeenCalled()
  expect(sb.from).not.toHaveBeenCalled()
  expect(sb.storage.from).not.toHaveBeenCalled()
  expect(head).not.toHaveBeenCalled()
  expect(sb.rpc).not.toHaveBeenCalled()
  lookup.mockResolvedValueOnce({ data: prior, error: null })
  upload.mockResolvedValueOnce(offline)
  await act(async () => { finish(true); await retry })
  expect(checkRun).toHaveBeenCalledOnce()
  expect(lookup).toHaveBeenCalledOnce()
  expect(head).not.toHaveBeenCalled()
  expect(upload).toHaveBeenCalledOnce()
  expect(records.get(draft.id)).toMatchObject({
    file: video, createdAt: draft.createdAt, expectedRevision: 'v1', path: `red/leaf-${draft.id}.mov`,
  })
  expect(game.drafts.rows[0]).toMatchObject({ id: draft.id, durable: true, saving: false })
})

it('retains a local copy when the cached run changes during Retry persistence', async () => {
  const { commit, records } = localStore()
  const game = await mount()
  commit.mockImplementationOnce(done => done(false))
  await act(async () => { await game.actions.uploadVideo(item, video) })
  const [draft] = game.drafts.rows
  let finish!: (ok: boolean) => void
  let retry!: Promise<string | null>
  commit.mockImplementationOnce(done => { finish = done })
  await act(async () => { retry = game.drafts.retry(draft.id) })
  await game.restart('2026-12-21T15:00:00Z')
  await act(async () => { finish(true); await retry })
  expect(checkRun).not.toHaveBeenCalled()
  expect(sb.from).not.toHaveBeenCalled()
  expect(records.get(draft.id)?.startedAt).toBe(run)
  expect(game.drafts.rows[0]).toMatchObject({ file: video, canRetry: false, durable: true, saving: false })
})

it('quarantines memory-only files on auth loss until the same player and team return', async () => {
  const { commit } = localStore()
  const game = await mount()
  commit.mockImplementationOnce(done => { game.controller.abort(); done(false) })
  await act(async () => { await game.actions.uploadVideo(item, video) })
  expect((await mount({ ...player, player_id: 'other' })).drafts.rows).toEqual([])
  expect((await mount({ ...player, fk_team_id: 'other' })).drafts.rows).toEqual([])
  const owner = await mount()
  expect(owner.drafts.rows[0]).toMatchObject({ durable: false, file: video, saving: false })
  expect(lookup).not.toHaveBeenCalled()
  await act(async () => owner.drafts.discard(owner.drafts.rows[0].id))
  expect((await mount()).drafts.rows).toEqual([])
})

it('expires the memory-only original on next use', async () => {
  const { commit } = localStore()
  const game = await mount()
  commit.mockImplementationOnce(done => done(false))
  await act(async () => { await game.actions.uploadVideo(item, video) })
  expect(game.drafts.rows[0].durable).toBe(false)
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 24 * 60 * 60 * 1000)
  expect((await mount()).drafts.rows).toEqual([])
})

it.each([true, false])('clears a pending local save on confirmed logout (commit: %s)', async committed => {
  const { commit, records } = localStore()
  const game = await mount()
  let finish!: (ok: boolean) => void
  let saving!: Promise<string | null>
  commit.mockImplementationOnce(done => { finish = done })
  await act(async () => { saving = game.actions.uploadVideo(item, video) })
  game.controller.abort()
  const purge = purgeCaptures(player.player_id)
  await act(async () => { finish(committed); await Promise.all([saving, purge]) })
  expect(records.size).toBe(0)
  expect((await mount()).drafts.rows).toEqual([])
  expect(lookup).not.toHaveBeenCalled()
})

it('stops after the local commit when an old session is aborted', async () => {
  const { commit, records } = localStore()
  const game = await mount()
  commit.mockImplementationOnce(done => { game.controller.abort(); done(true) })
  await act(async () => { await game.actions.uploadVideo(item, video) })
  expect(lookup).not.toHaveBeenCalled()
  expect(records.size).toBe(1)
})
