import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SUBMISSIONS_CLOSED } from '../hunt-clock'
import { ITEM_TYPE, MAX_REJECTION_REASON_LENGTH, STATUS, type Item, type SubmissionWithRefs } from '../types'
import type { HuntSession } from './api'
import { CONNECTION_UNSURE, JUDGES_ONLY } from './requests'
import { CONFLICT_CHANGED, CONFLICT_REPLACED } from './submission-conflicts'
import {
  ITEM_NEEDS_CHECKOFF, ITEM_NEEDS_FILE, ITEM_NEEDS_PHOTO, ITEM_NEEDS_VIDEO,
  useSubmissions,
} from './use-submissions'

const sb = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  storage: { from: vi.fn() },
}))
vi.mock('../supabase', () => ({ sb }))
vi.mock('./upload-drafts', () => ({
  keepCapture: vi.fn().mockResolvedValue(undefined),
  deleteCapture: vi.fn().mockResolvedValue(undefined),
  purgeCaptures: vi.fn().mockResolvedValue(undefined),
  loadCaptures: vi.fn().mockResolvedValue([]),
}))

function stubPhotoEncoder() {
  vi.stubGlobal('createImageBitmap', async () => ({
    width: 10, height: 10, close: vi.fn(),
  }))
  vi.stubGlobal('document', {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({ drawImage: vi.fn() }),
      toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['jpeg'])),
    }),
  })
}

describe('team submission persistence', () => {
  const file = new File(['photo'], 'tiny.jpg', { type: 'image/jpeg' })
  const video = new File(['video'], 'clip.mp4', { type: 'video/mp4' })
  const startedAt = '2026-12-21T14:00:00.123456+00:00'
  const item = {
    item_id: 'leaf', item_name: 'Leaf', item_type: ITEM_TYPE.any,
    item_points: 1, sort_by: 1,
  }
  const checkoff: SubmissionWithRefs = {
    submission_id: 'sub-1',
    revision: 'checkoff-v1',
    fk_item_id: item.item_id,
    fk_team_id: 'red',
    fk_player_id: 'ada',
    fk_last_judge_id: null,
    submission_status: STATUS.submitted,
    rejection_reason: null,
    kind: 'checkoff',
    media_path: null,
    created_at: '2026-12-18T00:00:00Z',
    last_modified: null,
    teams: null,
    players: null,
  }
  const clip: SubmissionWithRefs = {
    ...checkoff,
    revision: 'clip-v1',
    kind: 'video',
    media_path: 'red/clip.mp4',
  }
  const photo: SubmissionWithRefs = {
    ...checkoff,
    revision: 'photo-v1',
    kind: 'photo',
    media_path: 'red/leaf.jpg',
  }
  const changed = 'This submission changed. Please try again.'
  const conflict = { data: null, error: { code: '23514', message: changed } }

  const player: HuntSession = {
    role: 'player',
    player: {
      player_id: 'ada', player_name: 'Ada', fk_team_id: 'red', teams: null,
    },
  }
  const judge: HuntSession = { role: 'judge', judgeId: 'judge-1' }

  function mountSubmissions(
    session: HuntSession | null = player,
    photosOpen = true,
    items: Item[] = [item],
  ) {
    const query = {
      select: vi.fn().mockReturnThis(),
      update: vi.fn().mockReturnThis(),
      delete: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
      order: vi.fn().mockResolvedValue({ data: [], error: null }),
    }
    const upload = vi.fn().mockResolvedValue({ error: null })
    const remove = vi.fn().mockResolvedValue({ error: null })
    sb.from.mockReturnValue(query)
    sb.storage.from.mockReturnValue({ upload, remove })
    sb.rpc.mockResolvedValue({ data: [], error: null })
    const controller = new AbortController()
    const setErr = vi.fn()
    let result!: ReturnType<typeof useSubmissions>
    function Probe() {
      result = useSubmissions({
        session,
        signal: controller.signal,
        items,
        photosOpen,
        startedAt,
        setErr,
      })
      return null
    }
    renderToStaticMarkup(createElement(Probe))
    return {
      query, upload, remove, controller,
      loadSubs: result.loadSubs,
      setErr,
      submissions: result.playerActions,
      reviews: result.judgeActions,
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('keeps the last submissions when a reload throws', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('document', Object.assign(new EventTarget(), { nodeType: 9 }))
    vi.stubGlobal('window', { document, HTMLIFrameElement: class {} })
    const root = createRoot(document)
    const order = vi.fn()
      .mockResolvedValueOnce({ data: [clip], error: null })
      .mockRejectedValueOnce(Error('offline'))
    sb.from.mockReturnValue({ select: () => ({ order }) })
    const setErr = vi.fn()
    let result!: ReturnType<typeof useSubmissions>
    function Probe() {
      result = useSubmissions({
        session: player, items: [item], photosOpen: true, startedAt, setErr,
      })
      return null
    }
    try {
      await act(async () => root.render(createElement(Probe)))
      await act(async () => { await result.loadSubs() })
      await act(async () => { await result.loadSubs() })
      expect(result.rows).toEqual([clip])
      expect(setErr).toHaveBeenLastCalledWith(
        'Couldn’t load submissions. Check your connection and try again.',
      )
    } finally {
      await act(async () => root.unmount())
    }
  })

  it('ignores a thrown load after a newer request starts', async () => {
    const { query, loadSubs, setErr } = mountSubmissions()
    query.order.mockRejectedValueOnce(Error('offline'))
    const stale = loadSubs()
    await loadSubs()
    expect(await stale).toBeNull()
    expect(setErr).toHaveBeenCalledOnce()
    expect(setErr).toHaveBeenCalledWith(expect.any(Function))
  })

  it.each([
    ['guest', null],
    ['judge', judge],
  ] as const)('blocks %s saves and removals', async (_, session) => {
    const { submissions } = mountSubmissions(session)
    expect(await submissions.uploadPhoto(item, file)).toBe('Join a team first')
    expect(await submissions.uploadVideo(item, video)).toBe('Join a team first')
    expect(await submissions.checkOff(item)).toBe('Join a team first')
    expect(await submissions.remove(checkoff)).toBe('Join a team first')
    expect(sb.from).not.toHaveBeenCalled()
  })

  it.each([
    ['guest', null],
    ['player', player],
  ] as const)('prevents a %s from reviewing entries', async (_, session) => {
    const { reviews } = mountSubmissions(session)
    expect(await reviews.review(checkoff, STATUS.rejected)).toBe(JUDGES_ONLY)
    expect(sb.from).not.toHaveBeenCalled()
  })

  it('blocks confirmed changes when submissions are closed', async () => {
    const { submissions } = mountSubmissions(player, false)
    const change = submissions.uploadPhoto(item, file, clip.revision)
    expect(await change).toBe(SUBMISSIONS_CLOSED)
    expect(await submissions.checkOff(item, clip.revision))
      .toBe(SUBMISSIONS_CLOSED)
    expect(sb.from).not.toHaveBeenCalled()
  })

  it('keeps fixed item types restricted even with a revision', async () => {
    const { submissions } = mountSubmissions()
    const irl = { ...item, item_type: ITEM_TYPE.irl }
    const photoOnly = { ...item, item_type: ITEM_TYPE.photo }
    const videoOnly = { ...item, item_type: ITEM_TYPE.video }
    expect(await submissions.uploadPhoto(irl, file, checkoff.revision))
      .toBe(ITEM_NEEDS_CHECKOFF)
    expect(await submissions.uploadVideo(photoOnly, video, photo.revision))
      .toBe(ITEM_NEEDS_PHOTO)
    expect(await submissions.uploadPhoto(videoOnly, file, clip.revision))
      .toBe(ITEM_NEEDS_VIDEO)
    expect(await submissions.checkOff(videoOnly, clip.revision))
      .toBe(ITEM_NEEDS_FILE)
    expect(sb.from).not.toHaveBeenCalled()
  })

  it('rejects an IRL checkoff with a reason and sends only the status on undo', async () => {
    const irl = { ...item, item_type: ITEM_TYPE.irl }
    const { reviews, query } = mountSubmissions(judge, false, [irl])
    const rejected = {
      ...checkoff, submission_status: STATUS.rejected, revision: 'checkoff-v2',
      fk_last_judge_id: judge.judgeId, rejection_reason: 'Missing the stem.',
    }
    query.select.mockResolvedValueOnce({ data: [rejected], error: null })
    expect(await reviews.review(checkoff, STATUS.rejected, '  Missing the stem.\n')).toBeNull()
    query.select.mockResolvedValueOnce({ data: [checkoff], error: null })
    expect(await reviews.review(rejected, STATUS.submitted, 'ignored')).toBeNull()
    expect(query.update.mock.calls).toEqual([
      [{ submission_status: STATUS.rejected, rejection_reason: 'Missing the stem.' }],
      [{ submission_status: STATUS.submitted }],
    ])
    expect(query.eq.mock.calls).toEqual([
      ['submission_id', 'sub-1'], ['revision', checkoff.revision],
      ['submission_status', STATUS.submitted],
      ['submission_id', 'sub-1'], ['revision', rejected.revision],
      ['submission_status', STATUS.rejected],
    ])
    expect(query.is.mock.calls).toEqual([['media_path', null], ['media_path', null]])
  })

  it('allows a judge to reject a previously approved photo', async () => {
    const { reviews, query } = mountSubmissions(judge)
    const approved = { ...photo, submission_status: STATUS.accepted }
    query.select.mockResolvedValueOnce({ data: [approved], error: null })
    expect(await reviews.review(approved, STATUS.rejected)).toBeNull()
    expect(query.eq).toHaveBeenCalledWith('submission_status', STATUS.accepted)
    expect(query.update).toHaveBeenCalledExactlyOnceWith({
      submission_status: STATUS.rejected, rejection_reason: null,
    })
  })

  it('sends a null reason for whitespace alone', async () => {
    const { reviews, query } = mountSubmissions(judge)
    query.select.mockResolvedValueOnce({ data: [clip], error: null })
    expect(await reviews.review(clip, STATUS.rejected, ' \t\n ')).toBeNull()
    expect(query.update).toHaveBeenCalledExactlyOnceWith({
      submission_status: STATUS.rejected, rejection_reason: null,
    })
  })

  it('limits trimmed rejection reasons to 250 characters before writing', async () => {
    const { reviews, query } = mountSubmissions(judge)
    const reason = '🌿'.repeat(MAX_REJECTION_REASON_LENGTH)
    expect(await reviews.review(photo, STATUS.rejected, reason + '!')).toContain('250')
    expect(sb.from).not.toHaveBeenCalled()
    query.select.mockResolvedValueOnce({ data: [photo], error: null })
    expect(await reviews.review(photo, STATUS.rejected, ` ${reason} `)).toBeNull()
    expect(query.update).toHaveBeenCalledExactlyOnceWith({
      submission_status: STATUS.rejected, rejection_reason: reason,
    })
  })

  it('confirms the same judge’s trimmed reason after a timeout without another write', async () => {
    const { reviews, query } = mountSubmissions(judge)
    query.select.mockRejectedValueOnce(Error('timeout'))
    query.maybeSingle.mockResolvedValueOnce({
      data: {
        ...clip, revision: 'v2', submission_status: STATUS.rejected,
        fk_last_judge_id: judge.judgeId, rejection_reason: 'Too short',
      },
      error: null,
    })
    expect(await reviews.review(clip, STATUS.rejected, '  Too short ')).toBeNull()
    expect(query.update).toHaveBeenCalledOnce()
    expect(query.order).toHaveBeenCalledOnce()
  })

  it.each([
    [{ ...checkoff, submission_status: STATUS.rejected }, STATUS.submitted],
    [{ ...photo, submission_status: STATUS.accepted }, STATUS.rejected],
  ] as const)('reports uncertainty if a timed out review leaves $submission_status unchanged', async (row, status) => {
    const { reviews, query } = mountSubmissions(judge)
    query.select.mockRejectedValueOnce(Error('timeout'))
    query.maybeSingle.mockResolvedValueOnce({ data: row, error: null })
    expect(await reviews.review(row, status)).toBe(CONNECTION_UNSURE)
    expect(query.update).toHaveBeenCalledOnce()
    expect(query.order).toHaveBeenCalledOnce()
  })

  it('matches the media path and prior status on a stale review', async () => {
    const { reviews, query } = mountSubmissions(judge)
    query.select.mockResolvedValueOnce({ data: [], error: null })
    query.maybeSingle.mockResolvedValue({
      data: { ...clip, media_path: 'red/replacement.mp4' }, error: null,
    })
    expect(await reviews.review(clip, STATUS.rejected, 'Too short')).toBe(CONFLICT_REPLACED)
    expect(query.update).toHaveBeenCalledExactlyOnceWith({
      submission_status: STATUS.rejected, rejection_reason: 'Too short',
    })
    expect(query.eq).toHaveBeenCalledWith('submission_id', 'sub-1')
    expect(query.eq).toHaveBeenCalledWith('revision', clip.revision)
    expect(query.eq).toHaveBeenCalledWith('submission_status', STATUS.submitted)
    expect(query.eq).toHaveBeenCalledWith('media_path', clip.media_path)
    expect(query.select).toHaveBeenCalledWith(
      'media_path, submission_status, rejection_reason, fk_last_judge_id, revision',
    )
    expect(query.order).toHaveBeenCalledOnce()
  })

  it('removes a checkoff by ID, revision and null media path', async () => {
    const { submissions, query } = mountSubmissions()
    query.select.mockResolvedValueOnce({ data: [checkoff], error: null })
    expect(await submissions.remove(checkoff)).toBeNull()
    expect(query.delete).toHaveBeenCalledOnce()
    expect(query.eq).toHaveBeenCalledWith('submission_id', 'sub-1')
    expect(query.eq).toHaveBeenCalledWith('revision', checkoff.revision)
    expect(query.is).toHaveBeenCalledWith('media_path', null)
    expect(sb.storage.from).not.toHaveBeenCalled()
  })

  it('uses the deleted entry’s kind to remove the correct file', async () => {
    const { submissions, query, remove } = mountSubmissions()
    query.select.mockResolvedValueOnce({ data: [clip], error: null })
    expect(await submissions.remove(clip)).toBeNull()
    expect(query.eq.mock.calls).toEqual([
      ['submission_id', 'sub-1'], ['revision', clip.revision],
      ['media_path', clip.media_path],
    ])
    expect(sb.storage.from).toHaveBeenCalledWith('videos')
    expect(remove).toHaveBeenCalledWith([clip.media_path])
  })

  it('leaves files untouched after a stale delete', async () => {
    const { submissions, query } = mountSubmissions()
    query.select.mockResolvedValueOnce({ data: [], error: null })
    query.maybeSingle.mockResolvedValue({
      data: { media_path: 'red/replacement.mp4', revision: 'v2' }, error: null,
    })
    expect(await submissions.remove(clip)).toBe(CONFLICT_REPLACED)
    expect(query.select).toHaveBeenCalledWith('media_path, revision')
    expect(sb.storage.from).not.toHaveBeenCalled()
    expect(query.order).toHaveBeenCalledOnce()
  })

  it('protects a new checkoff with the same ID, status and path', async () => {
    const { submissions, query } = mountSubmissions()
    query.select.mockResolvedValueOnce({ data: [], error: null })
    query.maybeSingle.mockResolvedValueOnce({
      data: { ...checkoff, revision: 'checkoff-v3' }, error: null,
    })
    expect(await submissions.remove(checkoff)).toBe(CONFLICT_CHANGED)
    expect(query.eq).toHaveBeenCalledWith('revision', checkoff.revision)
    expect(query.order).toHaveBeenCalledOnce()
    expect(sb.storage.from).not.toHaveBeenCalled()
  })

  it('blocks removal of another team’s entry before writing', async () => {
    const { submissions } = mountSubmissions()
    const other = { ...clip, fk_team_id: 'blue' }
    expect(await submissions.remove(other)).toContain('another team')
    expect(sb.from).not.toHaveBeenCalled()
  })

  it('stops a checkoff on a failed read, distinct from no row', async () => {
    const { submissions, query } = mountSubmissions()
    query.maybeSingle.mockResolvedValue({ data: null, error: Error('offline') })
    expect(await submissions.checkOff(item)).toBe(
      'Couldn’t check the current submission. Try again.',
    )
    expect(sb.rpc).not.toHaveBeenCalled()
  })

  it('rejects a video over 100 MiB before contacting storage', async () => {
    const { submissions } = mountSubmissions()
    const oversized = new File([], 'large.mp4', { type: 'video/mp4' })
    Object.defineProperty(oversized, 'size', { value: 100 * 1024 * 1024 + 1 })
    expect(await submissions.uploadVideo(item, oversized)).toBe(
      'That video is too large. Choose one that’s 100 MB or smaller.',
    )
    expect(sb.storage.from).not.toHaveBeenCalled()
  })

  it('rejects an invalid file before taking the busy slot', async () => {
    const { submissions } = mountSubmissions()
    const invalid = submissions.uploadVideo(item, file)
    const valid = submissions.checkOff(item)
    expect(await invalid).toBe('That file isn’t a video this phone can use')
    expect(await valid).toBeNull()
    expect(sb.rpc).toHaveBeenCalledOnce()
  })

  it.each([
    ['uploadPhoto', 'photo', 'jpg', 'image/jpeg'],
    ['uploadVideo', 'video', 'mp4', 'video/mp4'],
  ] as const)('saves the %s path and kind', async (action, kind, ext, type) => {
    const { submissions, upload, query } = mountSubmissions()
    const media = action === 'uploadPhoto' ? file : video
    stubPhotoEncoder()
    expect(await submissions[action](item, media)).toBeNull()
    expect(query.select).toHaveBeenCalledWith(
      'kind, media_path, submission_status, revision',
    )
    expect(query.eq.mock.calls).toEqual([
      ['fk_item_id', 'leaf'], ['fk_team_id', 'red'],
    ])
    const path = upload.mock.calls[0][0]
    expect(path).toMatch(new RegExp(`^red/leaf-[0-9-]+\\.${ext}$`))
    expect(sb.storage.from).toHaveBeenCalledWith(`${kind}s`)
    expect(upload).toHaveBeenCalledWith(path, expect.any(Blob), {
      contentType: type,
    })
    expect(sb.rpc).toHaveBeenCalledWith('replace_team_photo', {
      p_item_id: 'leaf', p_media_path: path, p_kind: kind, p_expected_started_at: startedAt,
    })
    expect(sb.rpc.mock.calls[0][1]).not.toHaveProperty('p_expected_revision')
  })

  it('checks off an item with just its ID', async () => {
    const { submissions } = mountSubmissions()
    expect(await submissions.checkOff(item)).toBeNull()
    expect(sb.rpc).toHaveBeenCalledWith('check_off_team_item', {
      p_item_id: 'leaf',
    })
    expect(sb.rpc.mock.calls[0][1]).not.toHaveProperty('p_expected_revision')
    expect(sb.storage.from).not.toHaveBeenCalled()
  })

  it('distinguishes team uploads in the same millisecond', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(123)
    const first = mountSubmissions().submissions
    const { submissions: second, upload } = mountSubmissions()
    await Promise.all([
      first.uploadVideo(item, video), second.uploadVideo(item, video),
    ])
    expect(upload).toHaveBeenCalledTimes(2)
    expect(upload.mock.calls[0][0]).not.toBe(upload.mock.calls[1][0])
  })

  it.each([
    [clip, 'uploadVideo', 'video', video],
    [clip, 'uploadPhoto', 'photo', file],
    [photo, 'uploadVideo', 'video', video],
    [checkoff, 'uploadPhoto', 'photo', file],
    [checkoff, 'uploadVideo', 'video', video],
  ] as const)('replaces $0.kind with $2 at the shown revision', async (
    old, action, kind, media,
  ) => {
    const { submissions, upload, remove, query } = mountSubmissions()
    stubPhotoEncoder()
    query.maybeSingle.mockResolvedValueOnce({ data: old, error: null })
    const data = old.media_path
      ? [{ previous_kind: old.kind, previous_path: old.media_path }]
      : []
    sb.rpc.mockResolvedValueOnce({ data, error: null })
    expect(await submissions[action](item, media, old.revision)).toBeNull()
    expect(sb.rpc).toHaveBeenCalledExactlyOnceWith('replace_team_photo', {
      p_item_id: 'leaf', p_kind: kind, p_media_path: upload.mock.calls[0][0],
      p_expected_revision: old.revision, p_expected_started_at: startedAt,
    })
    expect(query.order).toHaveBeenCalledOnce()
    if (!old.media_path) {
      expect(remove).not.toHaveBeenCalled()
      return
    }
    expect(sb.storage.from.mock.calls).toEqual([[`${kind}s`], [`${old.kind}s`]])
    expect(remove).toHaveBeenCalledExactlyOnceWith([old.media_path])
  })

  it.each([clip, photo])('replaces a $kind with a checkoff', async old => {
    const { submissions, remove, query } = mountSubmissions()
    query.maybeSingle.mockResolvedValueOnce({ data: old, error: null })
    sb.rpc.mockResolvedValueOnce({
      data: [{ previous_kind: old.kind, previous_path: old.media_path }],
      error: null,
    })
    expect(await submissions.checkOff(item, old.revision)).toBeNull()
    expect(sb.rpc).toHaveBeenCalledExactlyOnceWith('check_off_team_item', {
      p_item_id: 'leaf', p_expected_revision: old.revision,
    })
    expect(query.order).toHaveBeenCalledOnce()
    expect(sb.storage.from).toHaveBeenCalledExactlyOnceWith(`${old.kind}s`)
    expect(remove).toHaveBeenCalledExactlyOnceWith([old.media_path])
  })

  it('stops after an upload if the session ended', async () => {
    const { submissions, upload, controller, remove } = mountSubmissions()
    upload.mockImplementationOnce(async () => {
      controller.abort()
      return { error: null }
    })
    expect(await submissions.uploadVideo(item, video)).toBe(CONNECTION_UNSURE)
    expect(sb.rpc).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })

  it('skips old media cleanup after the player signs out', async () => {
    const { submissions, controller, query, remove } = mountSubmissions()
    query.maybeSingle.mockResolvedValueOnce({ data: clip, error: null })
    sb.rpc.mockImplementationOnce(async () => {
      controller.abort()
      return {
        data: [{ previous_kind: 'video', previous_path: clip.media_path }],
        error: null,
      }
    })
    await submissions.checkOff(item, clip.revision)
    expect(sb.rpc).toHaveBeenCalledOnce()
    expect(query.order).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })

  it('refreshes and blocks a checkoff after another Any upload', async () => {
    const { submissions, query } = mountSubmissions()
    query.maybeSingle.mockResolvedValue({ data: clip, error: null })
    expect(await submissions.checkOff(item)).toBe(changed)
    expect(query.order).toHaveBeenCalledOnce()
    expect(sb.rpc).not.toHaveBeenCalled()
    expect(sb.storage.from).not.toHaveBeenCalled()
  })

  it.each([
    ['new upload', undefined, clip],
    ['different method', checkoff.revision, photo],
    ['same method', clip.revision, { ...clip, revision: 'clip-v2' }],
    ['review', clip.revision, {
      ...clip, submission_status: STATUS.rejected, revision: 'reviewed',
    }],
    ['deletion', clip.revision, null],
  ] as const)('blocks stale file selection after a %s', async (
    _, expected, current,
  ) => {
    const { submissions, query } = mountSubmissions()
    query.maybeSingle.mockResolvedValueOnce({ data: current, error: null })
    expect(await submissions.uploadVideo(item, video, expected)).toBe(changed)
    expect(query.order).toHaveBeenCalledOnce()
    expect(sb.storage.from).not.toHaveBeenCalled()
    expect(sb.rpc).not.toHaveBeenCalled()
  })

  it('refreshes a checkoff rejected by a concurrent Any video', async () => {
    const { submissions, query } = mountSubmissions()
    query.maybeSingle
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: clip, error: null })
    sb.rpc.mockResolvedValueOnce(conflict)
    expect(await submissions.checkOff(item)).toBe(changed)
    expect(query.order).toHaveBeenCalledOnce()
    expect(sb.storage.from).not.toHaveBeenCalled()
  })

  it('keeps a checkoff conflict when a follow-up read fails', async () => {
    const { submissions, query } = mountSubmissions()
    query.maybeSingle
      .mockResolvedValueOnce({ data: clip, error: null })
      .mockRejectedValueOnce(Error('offline'))
    sb.rpc.mockResolvedValueOnce(conflict)
    expect(await submissions.checkOff(item, clip.revision)).toBe(changed)
    expect(query.order).toHaveBeenCalledOnce()
    expect(sb.storage.from).not.toHaveBeenCalled()
    expect(sb.rpc).toHaveBeenCalledOnce()
  })

  it('leaves media alone if another upload follows a timeout', async () => {
    const { submissions, query, remove } = mountSubmissions()
    query.maybeSingle
      .mockResolvedValueOnce({ data: clip, error: null })
      .mockResolvedValueOnce({ data: photo, error: null })
    sb.rpc.mockRejectedValueOnce(Error('timeout'))
    expect(await submissions.checkOff(item, clip.revision))
      .toBe(CONNECTION_UNSURE)
    expect(sb.rpc).toHaveBeenCalledOnce()
    expect(remove).not.toHaveBeenCalled()
  })

  it('skips checkoff cleanup if the session ends during refresh', async () => {
    const { submissions, query, remove, controller } = mountSubmissions()
    query.maybeSingle
      .mockResolvedValueOnce({ data: clip, error: null })
      .mockResolvedValueOnce({ data: checkoff, error: null })
    sb.rpc.mockRejectedValueOnce(Error('timeout'))
    query.order.mockImplementationOnce(async () => {
      controller.abort()
      return { data: [checkoff], error: null }
    })
    expect(await submissions.checkOff(item, clip.revision))
      .toBe(CONNECTION_UNSURE)
    expect(query.maybeSingle).toHaveBeenCalledTimes(2)
    expect(remove).not.toHaveBeenCalled()
  })

  it('cleans up only our file if a teammate wins mid-upload', async () => {
    const { submissions, query, upload, remove } = mountSubmissions()
    query.maybeSingle
      .mockResolvedValueOnce({ data: photo, error: null })
      .mockResolvedValueOnce({ data: clip, error: null })
    sb.rpc.mockResolvedValueOnce(conflict)
    expect(await submissions.uploadVideo(item, video, photo.revision))
      .toBe(changed)
    const path = upload.mock.calls[0][0]
    expect(sb.rpc).toHaveBeenCalledExactlyOnceWith('replace_team_photo', {
      p_item_id: 'leaf', p_kind: 'video', p_media_path: path,
      p_expected_revision: photo.revision, p_expected_started_at: startedAt,
    })
    expect(remove).toHaveBeenCalledExactlyOnceWith([path])
    expect(sb.storage.from.mock.calls).toEqual([['videos'], ['videos']])
    expect(query.order).toHaveBeenCalledOnce()
  })

  it('honors a create conflict even if the other entry is gone', async () => {
    const { submissions, query, upload, remove } = mountSubmissions()
    sb.rpc.mockResolvedValueOnce(conflict)
    expect(await submissions.uploadVideo(item, video)).toBe(changed)
    expect(remove).toHaveBeenCalledExactlyOnceWith([upload.mock.calls[0][0]])
    expect(query.order).toHaveBeenCalledOnce()
    expect(sb.rpc).toHaveBeenCalledOnce()
  })

  it.each(['linked', 'unknown'])('keeps a rejected earlier hunt upload when its path is %s', async state => {
    const { submissions, query, upload, remove } = mountSubmissions()
    const message = 'This capture belongs to an earlier hunt.'
    query.maybeSingle
      .mockResolvedValueOnce({ data: null, error: null })
      .mockImplementationOnce(async () => {
        if (state === 'unknown') throw Error('offline')
        return { data: { ...clip, media_path: upload.mock.calls[0][0] }, error: null }
      })
    sb.rpc.mockResolvedValueOnce({ error: { code: '23514', message } })
    expect(await submissions.uploadVideo(item, video)).toBe(message)
    expect(remove).not.toHaveBeenCalled()
  })

  it('keeps an uncertain upload even when the error text matches an earlier hunt rejection', async () => {
    const { submissions, remove } = mountSubmissions()
    sb.rpc.mockResolvedValueOnce({ error: { code: '08007', message: 'This capture belongs to an earlier hunt.' } })
    expect(await submissions.uploadVideo(item, video)).toBe(CONNECTION_UNSURE)
    expect(remove).not.toHaveBeenCalled()
  })

  it('removes a losing upload even when the conflict read fails', async () => {
    const { submissions, query, upload, remove } = mountSubmissions()
    query.maybeSingle
      .mockResolvedValueOnce({ data: photo, error: null })
      .mockRejectedValueOnce(Error('offline'))
    sb.rpc.mockResolvedValueOnce(conflict)
    expect(await submissions.uploadVideo(item, video, photo.revision))
      .toBe(changed)
    expect(query.maybeSingle).toHaveBeenCalledTimes(2)
    expect(sb.rpc).toHaveBeenCalledOnce()
    expect(query.order).toHaveBeenCalledOnce()
    expect(sb.storage.from.mock.calls).toEqual([['videos'], ['videos']])
    expect(remove).toHaveBeenCalledExactlyOnceWith([upload.mock.calls[0][0]])
  })

  it('skips losing upload cleanup after a session change', async () => {
    const { submissions, query, controller, remove } = mountSubmissions()
    query.maybeSingle
      .mockResolvedValueOnce({ data: photo, error: null })
      .mockImplementationOnce(async () => {
        controller.abort()
        throw Error('offline')
      })
    sb.rpc.mockResolvedValueOnce(conflict)
    expect(await submissions.uploadVideo(item, video, photo.revision))
      .toBe(CONNECTION_UNSURE)
    expect(query.order).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })

  it('reports an approval and cleans up the rejected upload', async () => {
    const { submissions, query, remove, upload } = mountSubmissions()
    const approved = {
      ...clip, submission_status: STATUS.accepted, revision: 'approved',
    }
    query.maybeSingle
      .mockResolvedValueOnce({ data: clip, error: null })
      .mockResolvedValueOnce({ data: approved, error: null })
    sb.rpc.mockResolvedValueOnce(conflict)
    expect(await submissions.uploadVideo(item, video, clip.revision)).toBe(
      'That submission was already accepted.',
    )
    expect(query.order).toHaveBeenCalledOnce()
    expect(remove).toHaveBeenCalledExactlyOnceWith([upload.mock.calls[0][0]])
  })

  it('cleans up the old photo after confirming a lost video save', async () => {
    const { submissions, query, remove, upload } = mountSubmissions()
    query.maybeSingle
      .mockResolvedValueOnce({ data: photo, error: null })
      .mockImplementationOnce(async () => ({
        data: { ...clip, media_path: upload.mock.calls[0][0] }, error: null,
      }))
    sb.rpc.mockRejectedValueOnce(Error('timeout'))
    expect(await submissions.uploadVideo(item, video, photo.revision))
      .toBeNull()
    expect(sb.rpc).toHaveBeenCalledOnce()
    expect(sb.storage.from.mock.calls).toEqual([['videos'], ['photos']])
    expect(remove).toHaveBeenCalledExactlyOnceWith([photo.media_path])
    expect(query.order).toHaveBeenCalledOnce()
  })

  it('keeps a timed-out upload even if a checkoff now blocks it', async () => {
    const { submissions, query, remove } = mountSubmissions()
    query.maybeSingle
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: checkoff, error: null })
    sb.rpc.mockRejectedValueOnce(Error('timeout'))
    expect(await submissions.uploadVideo(item, video)).toBe(CONNECTION_UNSURE)
    expect(query.order).toHaveBeenCalledOnce()
    expect(remove).not.toHaveBeenCalled()
  })

  function replacingClip() {
    const target = mountSubmissions()
    target.query.maybeSingle.mockResolvedValueOnce({ data: clip, error: null })
    sb.rpc.mockResolvedValueOnce({
      data: [{ previous_kind: 'video', previous_path: clip.media_path }], error: null,
    })
    return target
  }

  it.each([
    { status: 503, statusCode: '503' }, { statusCode: '502' }, { status: 504 },
    { name: 'StorageUnknownError', originalError: new TypeError('Failed to fetch') },
  ])('retries only the displaced clip after %o without leaving a warning', async error => {
    const { submissions, remove, setErr } = replacingClip()
    remove.mockResolvedValueOnce({ data: null, error }).mockResolvedValueOnce({ data: [], error: null })
    expect(await submissions.checkOff(item, clip.revision)).toBeNull()
    expect(sb.rpc).toHaveBeenCalledOnce()
    expect(sb.storage.from).toHaveBeenCalledExactlyOnceWith('videos')
    expect(remove.mock.calls).toEqual([[[clip.media_path]], [[clip.media_path]]])
    expect(setErr).not.toHaveBeenCalledWith(expect.any(String))
  })

  it('accepts an empty storage retry after a lost DELETE response', async () => {
    const { submissions, query, remove } = mountSubmissions()
    query.select.mockResolvedValueOnce({ data: [clip], error: null })
    remove.mockRejectedValueOnce(new TypeError('Load failed')).mockResolvedValueOnce({ data: [], error: null })
    expect(await submissions.remove(clip)).toBeNull()
    expect(query.delete).toHaveBeenCalledOnce()
    expect(remove.mock.calls).toEqual([[[clip.media_path]], [[clip.media_path]]])
  })

  it.each([[503, 2], [403, 1]])('keeps the cleanup warning on persistent %i', async (status, attempts) => {
    const { submissions, remove, setErr } = replacingClip()
    remove.mockResolvedValue({ error: { status } })
    expect(await submissions.checkOff(item, clip.revision)).toBeNull()
    expect(remove).toHaveBeenCalledTimes(attempts)
    expect(setErr).toHaveBeenCalledWith('Your submission is saved, but the previous file could not be removed.')
  })

  it.each(['save', 'delete'])('stops %s cleanup when the session ends during removal', async action => {
    const { submissions, query, remove, controller } = action === 'save' ? replacingClip() : mountSubmissions()
    remove.mockImplementationOnce(async () => {
      controller.abort()
      return { error: { status: 503 } }
    })
    if (action === 'save') await submissions.checkOff(item, clip.revision)
    else {
      query.select.mockResolvedValueOnce({ data: [clip], error: null })
      await submissions.remove(clip)
    }
    expect(remove).toHaveBeenCalledOnce()
  })
})
