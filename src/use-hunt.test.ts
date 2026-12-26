import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SUBMISSIONS_CLOSED } from './hunt-clock'
import type { UploadTarget } from './hunt/save-submission'
import {
  ITEM_TYPE,
  STATUS,
  allowsCheckoff,
  allowsPhoto,
  allowsVideo,
  countsForScore,
  scoreTeam,
} from './types'
import {
  CONFLICT_ACCEPTED,
  CONFLICT_CHANGED,
  CONFLICT_DELETED,
  CONFLICT_REJECTED,
  CONFLICT_REPLACED,
  CONNECTION_UNSURE,
  JUDGES_ONLY,
  MAX_PHOTO_BYTES,
  PERMISSION_ERR,
  PHOTO_ACCEPTED,
  checkOffTeamItem,
  claimAction,
  createLoadGate,
  deleteTeamPhoto,
  photoSizeError,
  reviewSubmission,
  saveTeamPhoto,
  saveTeamVideo,
  shrink,
  submissionError,
  type BusyKind,
  type Hunt,
  useHunt,
  videoSizeError,
  videoTypeError,
  withItemBusy,
} from './use-hunt'

const TOO_LARGE = 'That photo is too large. Choose one under 15 MB.'
const LOOKUP_ERR = 'Couldn’t check the current submission. Try again.'
const UPLOAD_ERR = 'Couldn’t save that photo. Try again.'
const UNREADABLE = 'That file isn’t a photo this phone can read'
const OLD_FILE_ERR =
  'Your submission is saved, but the previous file could not be removed.'
const DELETE_ERR = 'Couldn’t delete that submission. Try again.'
const STORED_FILE_ERR =
  'The submission was removed from the hunt, but the file is still stored.'
const SUBMISSIONS_ERR =
  'Couldn’t load submissions. Check your connection and try again.'

const file = new File([new Uint8Array([1, 2, 3])], 'tiny.jpg', { type: 'image/jpeg' })
const video = new File([new Uint8Array([1, 2, 3])], 'clip.mp4', { type: 'video/mp4' })

vi.mock('./supabase', () => ({ sb: {} }))

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('useHunt', () => {
  function initialHunt() {
    let hunt!: Hunt
    function Probe() {
      hunt = useHunt()
      return null
    }
    renderToStaticMarkup(createElement(Probe))
    return hunt
  }

  it('exposes the waiting clock and sign-in actions before a session loads', () => {
    const action = expect.any(Function)
    expect(initialHunt()).toEqual({
      screen: 'loading',
      session: null,
      auth: { join: action, leave: action, judgeLogin: action },
      clock: expect.objectContaining({ ready: false, phase: 'waiting', open: false }),
      notifications: { error: '', setError: action },
    })
  })
})

describe('photo size', () => {
  it('allows a file at the 15 MB limit', () => {
    expect(photoSizeError(MAX_PHOTO_BYTES)).toBeNull()
  })

  it('rejects a file one byte over 15 MB', () => {
    expect(photoSizeError(MAX_PHOTO_BYTES + 1)).toBe(TOO_LARGE)
  })
})

describe('shrink', () => {
  function bitmap() {
    return { width: 2000, height: 1000, close: vi.fn() }
  }

  function canvas(opts?: { context?: boolean; toBlob?: (cb: (b: Blob | null) => void) => void }) {
    const drawImage = vi.fn()
    const node = {
      width: 0,
      height: 0,
      getContext: () => (opts?.context === false ? null : { drawImage }),
      toBlob: (cb: (b: Blob | null) => void) => {
        if (opts?.toBlob) opts.toBlob(cb)
        else cb(new Blob(['jpeg'], { type: 'image/jpeg' }))
      },
    }
    return { node, drawImage }
  }

  function stubCanvas(made = canvas()) {
    vi.stubGlobal('document', { createElement: () => made.node })
    return made
  }

  it('closes the bitmap after a successful shrink', async () => {
    const bmp = bitmap()
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bmp))
    const made = stubCanvas()
    const blob = await shrink(file)
    expect(blob).toBeInstanceOf(Blob)
    expect(made.node.width).toBe(1400)
    expect(made.node.height).toBe(700)
    expect(bmp.close).toHaveBeenCalledOnce()
  })

  it('closes the bitmap when the canvas has no 2d context', async () => {
    const bmp = bitmap()
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bmp))
    stubCanvas(canvas({ context: false }))
    expect(await shrink(file)).toBeNull()
    expect(bmp.close).toHaveBeenCalledOnce()
  })

  it('closes the bitmap when encoding throws', async () => {
    const bmp = bitmap()
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bmp))
    stubCanvas(canvas({ toBlob: () => { throw new Error('encode failed') } }))
    expect(await shrink(file)).toBeNull()
    expect(bmp.close).toHaveBeenCalledOnce()
  })

  it('returns null when the file cannot be decoded', async () => {
    const close = vi.fn()
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('bad image') }))
    stubCanvas()
    expect(await shrink(file)).toBeNull()
    expect(close).not.toHaveBeenCalled()
  })
})

describe('withItemBusy', () => {
  it('allows checking off another item while a photo upload remains guarded', async () => {
    const ids = new Set<string>()
    let busy: Record<string, BusyKind> = {}
    const setBusy: Parameters<typeof withItemBusy>[0] = (update) => { busy = update(busy) }
    let finish!: () => void
    const upload = withItemBusy(setBusy, ids, 'a', 'photo', () => new Promise(resolve => {
      finish = () => resolve(null)
    }))
    const checkOff = vi.fn(async () => null)
    expect(await withItemBusy(setBusy, ids, 'b', 'checkoff', checkOff)).toBeNull()
    expect(busy).toEqual({ a: 'photo' })
    expect(await withItemBusy(setBusy, ids, 'a', 'checkoff', checkOff)).toBeTruthy()
    expect(checkOff).toHaveBeenCalledTimes(1)
    finish()
    await upload
    expect(busy).toEqual({})
  })

  it('blocks a second action on the same item until the first finishes', async () => {
    const ids = new Set<string>()
    const setBusy = vi.fn()
    const save = vi.fn(async () => null)
    const first = withItemBusy(setBusy, ids, 'item-1', 'photo', save)
    expect(await withItemBusy(setBusy, ids, 'item-1', 'checkoff', save)).toBeTruthy()
    expect(save).toHaveBeenCalledTimes(1)
    await first
    expect(await withItemBusy(setBusy, ids, 'item-1', 'delete', save)).toBeNull()
    expect(save).toHaveBeenCalledTimes(2)
  })

  it('clears the busy flag when the operation returns an error', async () => {
    let busy: Record<string, BusyKind> = {}
    const setBusy: Parameters<typeof withItemBusy>[0] = (update) => { busy = update(busy) }
    const result = await withItemBusy(setBusy, new Set(), 'item-1', 'photo', async () => UPLOAD_ERR)
    expect(result).toBe(UPLOAD_ERR)
    expect(busy).toEqual({})
  })

  it('clears the busy flag when the operation throws', async () => {
    let busy: Record<string, BusyKind> = {}
    const setBusy: Parameters<typeof withItemBusy>[0] = (update) => { busy = update(busy) }
    await expect(withItemBusy(setBusy, new Set(), 'item-1', 'delete', async () => {
      throw new Error('network down')
    })).rejects.toThrow('network down')
    expect(busy).toEqual({})
  })
})

describe('submission revisions', () => {
  const row = { revision: 'shown', submission_status: STATUS.rejected }
  const changed = 'This submission changed. Please try again.'

  it('creates only when the team has no entry', () => {
    expect(submissionError(null)).toBeNull()
    expect(submissionError(row)).toBe(changed)
  })

  it('replaces only the entry the player saw', () => {
    expect(submissionError(row, 'shown')).toBeNull()
    expect(submissionError(row, 'earlier')).toBe(changed)
    expect(submissionError(null, 'shown')).toBe(changed)
  })

  it('protects an accepted entry even with the matching revision', () => {
    const accepted = { ...row, submission_status: STATUS.accepted }
    expect(submissionError(accepted, 'shown')).toBe(PHOTO_ACCEPTED)
  })
})

const oldPhoto = {
  kind: 'photo', media_path: 'team-1/old.jpg',
  submission_status: STATUS.submitted, revision: 'old',
} as const
const oldVideo = {
  ...oldPhoto, kind: 'video', media_path: 'team-1/old.mov',
} as const

function submissionInput(
  over: Partial<UploadTarget> = {},
  before: typeof oldPhoto | typeof oldVideo | null = oldPhoto,
) {
  const calls: string[] = []
  const notices: string[] = []
  const input: UploadTarget = {
    expectedRevision: before?.revision,
    lookup: async () => {
      calls.push('lookup')
      return over.lookup?.() ?? { error: null, current: before }
    },
    uploadNew: async (kind, ext, blob) => {
      calls.push(`upload:${ext}`)
      return over.uploadNew?.(kind, ext, blob)
        ?? { error: null, path: `team-1/new.${ext}` }
    },
    saveRow: async (entry) => {
      calls.push(`save:${entry.path}`)
      return over.saveRow?.(entry) ?? {
        error: null, previous: before ?? undefined,
      }
    },
    removeFile: async (path, kind) => {
      calls.push(`remove:${path}`)
      return over.removeFile?.(path, kind) ?? { error: null }
    },
    refresh: async () => {
      calls.push('refresh')
      if (over.refresh) await over.refresh()
    },
    notify: (message) => { notices.push(message) },
  }
  return { input, calls, notices }
}

function stubPhotoEncoder() {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 10, height: 10, close: vi.fn() }))
  vi.stubGlobal('document', {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({ drawImage: vi.fn() }),
      toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['jpeg'])),
    }),
  })
}

describe('saveTeamPhoto preflight', () => {
  beforeEach(stubPhotoEncoder)

  it('stops before upload when the previous photo cannot be looked up', async () => {
    const { input, calls } = submissionInput({
      lookup: async () => ({
        error: { message: 'permission denied for table submissions' },
        current: null,
      }),
    })
    expect(await saveTeamPhoto(input, file)).toBe(LOOKUP_ERR)
    expect(calls).toEqual(['lookup'])
  })

  it('stops before upload when the current photo was already accepted', async () => {
    const { input, calls } = submissionInput({
      lookup: async () => ({
        error: null,
        current: { ...oldPhoto, submission_status: STATUS.accepted },
      }),
    })
    expect(await saveTeamPhoto(input, file)).toBe(PHOTO_ACCEPTED)
    expect(calls).toEqual(['lookup', 'refresh'])
  })

  it('returns a friendly message when the file is not a readable photo', async () => {
    vi.stubGlobal('createImageBitmap', async () => { throw new Error('bad image') })
    const { input, calls } = submissionInput()
    expect(await saveTeamPhoto(input, file)).toBe(UNREADABLE)
    expect(calls).toEqual(['lookup'])
  })
})

describe('saveTeamPhoto', () => {
  beforeEach(stubPhotoEncoder)

  it('removes only the new file when the submission window is closed', async () => {
    const { input, calls } = submissionInput({
      saveRow: async () => ({ error: { code: '23514', message: SUBMISSIONS_CLOSED } }),
    })
    expect(await saveTeamPhoto(input, file)).toBe(SUBMISSIONS_CLOSED)
    expect(calls).toContain('remove:team-1/new.jpg')
    expect(calls).not.toContain('remove:team-1/old.jpg')
  })

  it('does not delete the previous file when the database update fails', async () => {
    const { input, calls, notices } = submissionInput({
      saveRow: async () => ({ error: { code: '23505', message: 'duplicate key' } }),
    })
    expect(await saveTeamPhoto(input, file)).toBe(UPLOAD_ERR)
    expect(calls).toEqual(['lookup', 'upload:jpg', 'save:team-1/new.jpg', 'lookup', 'remove:team-1/new.jpg'])
    expect(notices).toEqual([])
  })

  it('keeps a saved replacement when removing the previous file fails', async () => {
    const { input, calls, notices } = submissionInput({
      removeFile: async (path) => ({ error: path.endsWith('old.jpg') ? { message: 'storage down' } : null }),
    })
    expect(await saveTeamPhoto(input, file)).toBeNull()
    expect(calls).toEqual(['lookup', 'upload:jpg', 'save:team-1/new.jpg', 'refresh', 'remove:team-1/old.jpg'])
    expect(notices).toEqual([OLD_FILE_ERR])
  })

  it('keeps a saved replacement when removing the previous file throws', async () => {
    const { input, notices } = submissionInput({
      removeFile: async (path) => {
        if (path.endsWith('old.jpg')) throw new Error('storage timeout')
        return { error: null }
      },
    })
    expect(await saveTeamPhoto(input, file)).toBeNull()
    expect(notices).toEqual([OLD_FILE_ERR])
  })

  it('returns a friendly message when storage upload returns an error', async () => {
    const { input, calls } = submissionInput({
      uploadNew: async () => ({ error: { message: 'bucket not found' }, path: 'team-1/new.jpg' }),
    })
    expect(await saveTeamPhoto(input, file)).toBe(UPLOAD_ERR)
    expect(calls).toEqual(['lookup', 'upload:jpg'])
  })

  it('keeps the upload if a timeout read precedes a late commit', async () => {
    const stored = new Set<string>()
    let commit!: () => void
    let current: string = oldPhoto.media_path
    const { input, calls } = submissionInput({
      uploadNew: async () => {
        const path = 'team-1/new.jpg'
        stored.add(path)
        return { error: null, path }
      },
      saveRow: async entry => {
        if (entry.kind === 'checkoff') throw Error('Expected a file')
        commit = () => { current = entry.path }
        throw Error('request timeout')
      },
      lookup: async () => ({
        error: null, current: { ...oldPhoto, media_path: current },
      }),
      removeFile: async path => {
        stored.delete(path)
        return { error: null }
      },
    })
    const result = await saveTeamPhoto(input, file)
    commit()
    expect(stored.has(current)).toBe(true)
    expect(result).toBe(CONNECTION_UNSURE)
    expect(calls).toEqual([
      'lookup', 'upload:jpg', 'save:team-1/new.jpg', 'lookup', 'refresh',
    ])
  })

  it('reports a definite permission rejection and removes the upload', async () => {
    const { input } = submissionInput({
      saveRow: async () => ({ error: { code: '42501' } }),
    })
    const remove = vi.spyOn(input, 'removeFile')
    expect(await saveTeamPhoto(input, file)).toBe(PERMISSION_ERR)
    expect(remove).toHaveBeenCalledExactlyOnceWith('team-1/new.jpg', 'photo')
  })

  it.each(['EPIPE', '08007', '40003'])(
    'keeps the upload when %s leaves the write uncertain', async code => {
      const { input, calls } = submissionInput({
        saveRow: async () => ({ error: { code } }),
      })
      expect(await saveTeamPhoto(input, file)).toBe(CONNECTION_UNSURE)
      expect(calls).toEqual([
        'lookup', 'upload:jpg', 'save:team-1/new.jpg', 'lookup', 'refresh',
      ])
    },
  )

  it('still reports success when the refresh after save throws', async () => {
    const { input, notices } = submissionInput({
      refresh: async () => { throw new Error('refresh failed') },
    })
    expect(await saveTeamPhoto(input, file)).toBeNull()
    expect(notices).toContain(SUBMISSIONS_ERR)
  })
})

describe('deleteTeamPhoto', () => {
  function deletion(over: Partial<Parameters<typeof deleteTeamPhoto>[0]> = {}) {
    const calls: string[] = []
    const input: Parameters<typeof deleteTeamPhoto>[0] = {
      submission: oldPhoto,
      deleteRow: async () => {
        calls.push('delete-row')
        return over.deleteRow ? over.deleteRow() : { error: null, deleted: true }
      },
      readCurrent: async () => {
        calls.push('read')
        return over.readCurrent ? over.readCurrent() : { error: null, row: null }
      },
      removeFile: async (path, kind) => {
        calls.push(`remove:${path}`)
        return over.removeFile?.(path, kind) ?? { error: null }
      },
      refresh: async () => { calls.push('refresh') },
      notify: () => {},
    }
    return { input, calls }
  }

  it('leaves the stored file in place when submissions are closed', async () => {
    const { input, calls } = deletion({
      deleteRow: async () => ({ error: { code: '23514', message: SUBMISSIONS_CLOSED }, deleted: false }),
    })
    expect(await deleteTeamPhoto(input)).toBe(SUBMISSIONS_CLOSED)
    expect(calls).toEqual(['delete-row'])
  })

  it('returns a friendly message when the database returns an error', async () => {
    const { input, calls } = deletion({
      deleteRow: async () => ({ error: { code: '23503', message: 'foreign key' }, deleted: false }),
    })
    expect(await deleteTeamPhoto(input)).toBe(DELETE_ERR)
    expect(calls).toEqual(['delete-row'])
  })

  it('keeps the file when a thrown delete cannot be checked', async () => {
    const { input, calls } = deletion({
      deleteRow: async () => { throw new Error('socket hang up') },
      readCurrent: async () => { throw new Error('still offline') },
    })
    expect(await deleteTeamPhoto(input)).toBe(CONNECTION_UNSURE)
    expect(calls).toEqual(['delete-row', 'read'])
  })

  it('reports the row removed when storage cleanup fails', async () => {
    const { input, calls } = deletion({
      removeFile: async () => ({ error: { message: 'object not removed' } }),
    })
    expect(await deleteTeamPhoto(input)).toBe(STORED_FILE_ERR)
    expect(calls[0]).toBe('delete-row')
    expect(calls[1]).toBe('remove:team-1/old.jpg')
    expect(calls[2]).toBe('refresh')
  })

  it('reports the row removed when storage cleanup throws', async () => {
    const { input } = deletion({
      removeFile: async () => { throw new Error('storage timeout') },
    })
    expect(await deleteTeamPhoto(input)).toBe(STORED_FILE_ERR)
  })

  it('says the photo was already deleted when the row is gone', async () => {
    const { input, calls } = deletion({
      deleteRow: async () => ({ error: null, deleted: false }),
      readCurrent: async () => ({ error: null, row: null }),
    })
    expect(await deleteTeamPhoto(input)).toBe(CONFLICT_DELETED)
    expect(calls).toEqual(['delete-row', 'read', 'refresh'])
  })

  it('leaves a replacement in place when a stale delete matches nothing', async () => {
    const { input, calls } = deletion({
      deleteRow: async () => ({ error: null, deleted: false }),
      readCurrent: async () => ({
        error: null, row: { media_path: 'team-1/new.jpg', revision: 'new' },
      }),
    })
    expect(await deleteTeamPhoto(input)).toBe(CONFLICT_REPLACED)
    expect(calls).toEqual(['delete-row', 'read', 'refresh'])
  })
})

describe('concurrent photo saves', () => {
  beforeEach(stubPhotoEncoder)

  it('leaves storage alone when the save replaced no file', async () => {
    const { input, calls } = submissionInput({
      saveRow: async () => ({ error: null }),
    })
    expect(await saveTeamPhoto(input, file)).toBeNull()
    expect(calls).toEqual([
      'lookup', 'upload:jpg', 'save:team-1/new.jpg', 'refresh',
    ])
  })

  it('cleans up only the old file on a confirmed timeout', async () => {
    let current: string | null = oldPhoto.media_path
    const { input, calls } = submissionInput({
      saveRow: async ({ path }) => {
        current = path
        throw new Error('request timeout')
      },
      lookup: async () => ({
        error: null,
        current: {
          ...oldPhoto, media_path: current,
          revision: current === oldPhoto.media_path ? 'old' : 'new',
        },
      }),
    })
    expect(await saveTeamPhoto(input, file)).toBeNull()
    expect(calls).toEqual([
      'lookup', 'upload:jpg', 'save:team-1/new.jpg', 'lookup', 'refresh',
      'remove:team-1/old.jpg',
    ])
  })

  it('cleans up the old kind and path returned by the save', async () => {
    const { input, calls } = submissionInput({
      lookup: async () => ({
        error: null, current: { ...oldPhoto, media_path: 'team-1/stale.jpg' },
      }),
      saveRow: async () => ({
        error: null,
        previous: { kind: 'video', media_path: 'team-1/current.mov' },
      }),
    })
    const remove = vi.spyOn(input, 'removeFile')
    expect(await saveTeamPhoto(input, file)).toBeNull()
    expect(remove).toHaveBeenCalledExactlyOnceWith(
      'team-1/current.mov', 'video',
    )
    expect(calls).not.toContain('remove:team-1/stale.jpg')
  })

  it('preserves the new file when a rejected save cannot be checked', async () => {
    let lookups = 0
    const { input, calls } = submissionInput({
      saveRow: async () => ({ error: { code: '23505', message: 'duplicate key' } }),
      lookup: async () => {
        lookups += 1
        if (lookups === 1) return { error: null, current: oldPhoto }
        return { error: { code: '57014', message: 'timeout' }, current: null }
      },
    })
    expect(await saveTeamPhoto(input, file)).toBe(UPLOAD_ERR)
    expect(calls.some((c) => c.startsWith('remove:'))).toBe(false)
  })

  it('preserves the new file when the check after a timeout fails', async () => {
    let lookups = 0
    const { input, calls } = submissionInput({
      saveRow: async () => { throw new Error('request timeout') },
      lookup: async () => {
        lookups += 1
        if (lookups === 1) return { error: null, current: oldPhoto }
        return { error: { message: 'network down' }, current: null }
      },
    })
    expect(await saveTeamPhoto(input, file)).toBe(CONNECTION_UNSURE)
    expect(calls).toEqual([
      'lookup', 'upload:jpg', 'save:team-1/new.jpg', 'lookup', 'refresh',
    ])
  })

  it('keeps both files when a timeout read sees another replacement', async () => {
    let lookups = 0
    const { input, calls } = submissionInput({
      saveRow: async () => ({ error: { code: '', message: 'timeout' } }),
      lookup: async () => {
        lookups += 1
        if (lookups === 1) return { error: null, current: oldPhoto }
        return {
          error: null,
          current: {
            ...oldPhoto, media_path: 'team-1/other.jpg', revision: 'another',
          },
        }
      },
    })
    expect(await saveTeamPhoto(input, file)).toBe(CONNECTION_UNSURE)
    expect(calls).toEqual([
      'lookup', 'upload:jpg', 'save:team-1/new.jpg', 'lookup', 'refresh',
    ])
  })
})

describe('concurrent reviews', () => {
  const photo = {
    submission_id: 'sub-1',
    ...oldPhoto,
    submission_status: STATUS.submitted,
    rejection_reason: null,
    fk_last_judge_id: null,
  }

  type Review = Parameters<typeof reviewSubmission>[0]

  function attempt({
    judgeId = 'judge-1',
    submission = photo,
    nextStatus = STATUS.rejected,
    nextReason = null,
    update,
    readCurrent,
  }: Partial<Review> = {}) {
    const calls: string[] = []
    const input: Review = {
      judgeId,
      submission,
      nextStatus,
      nextReason,
      update: async () => {
        calls.push('update')
        return update ? update() : { error: null, updated: true }
      },
      readCurrent: async () => {
        calls.push('read')
        return readCurrent ? readCurrent() : { error: null, row: photo }
      },
      refresh: async () => { calls.push('refresh') },
    }
    return { input, calls }
  }

  it('lets the first judge reject and tells the second the photo was rejected', async () => {
    const winner = attempt()
    expect(await reviewSubmission(winner.input)).toBeNull()
    expect(winner.calls).toEqual(['update', 'refresh'])

    const loser = attempt({
      judgeId: 'judge-2',
      update: async () => ({ error: null, updated: false }),
      readCurrent: async () => ({
        error: null,
        row: { ...photo, submission_status: STATUS.rejected, fk_last_judge_id: 'judge-1', revision: 'rejected' },
      }),
    })
    expect(await reviewSubmission(loser.input)).toBe(CONFLICT_REJECTED)
    expect(loser.calls).toContain('refresh')
  })

  it('reports a conflict when the current row has a legacy Approved status', async () => {
    const { input } = attempt({
      update: async () => ({ error: null, updated: false }),
      readCurrent: async () => ({
        error: null,
        row: { ...photo, submission_status: STATUS.accepted, revision: 'approved' },
      }),
    })
    expect(await reviewSubmission(input)).toBe(CONFLICT_ACCEPTED)
  })

  it('does not apply a decision to a photo that was replaced', async () => {
    const { input, calls } = attempt({
      update: async () => ({ error: null, updated: false }),
      readCurrent: async () => ({
        error: null,
        row: { ...photo, media_path: 'team-1/new.jpg', revision: 'new' },
      }),
    })
    expect(await reviewSubmission(input)).toBe(CONFLICT_REPLACED)
    expect(calls).toEqual(['update', 'read', 'refresh'])
  })

  it('refreshes when the row changed in a way the screen cannot name', async () => {
    const { input } = attempt({
      update: async () => ({ error: null, updated: false }),
      readCurrent: async () => ({ error: { code: '57014', message: 'timeout' }, row: null }),
    })
    expect(await reviewSubmission(input)).toBe(CONFLICT_CHANGED)
  })

  it.each([
    ['Wrong leaf', 'Too blurry'],
    ['Wrong leaf', null],
    [null, 'Too blurry'],
  ])('reports a competing rejection after a timeout if %s was saved instead of %s', async (saved, nextReason) => {
    const { input, calls } = attempt({
      nextReason,
      update: async () => ({ error: { code: '08007' }, updated: false }),
      readCurrent: async () => ({
        error: null,
        row: {
          ...photo, submission_status: STATUS.rejected, revision: 'rejected',
          rejection_reason: saved, fk_last_judge_id: 'judge-1',
        },
      }),
    })
    expect(await reviewSubmission(input)).toBe(CONFLICT_REJECTED)
    expect(calls).toEqual(['update', 'read', 'refresh'])
  })

  it('reports another judge’s identical rejection as a conflict after a timeout', async () => {
    const { input, calls } = attempt({
      nextReason: 'Wrong leaf',
      update: async () => { throw new Error('timeout') },
      readCurrent: async () => ({
        error: null,
        row: {
          ...photo, submission_status: STATUS.rejected, revision: 'rejected',
          rejection_reason: 'Wrong leaf', fk_last_judge_id: 'judge-2',
        },
      }),
    })
    expect(await reviewSubmission(input)).toBe(CONFLICT_REJECTED)
    expect(calls).toEqual(['update', 'read', 'refresh'])
  })

  it('distinguishes a player’s resubmitted checkoff from a timed out undo', async () => {
    const checkoff = { ...photo, kind: 'checkoff', media_path: null }
    const { input, calls } = attempt({
      submission: { ...checkoff, submission_status: STATUS.rejected, fk_last_judge_id: 'judge-1' },
      nextStatus: STATUS.submitted,
      update: async () => { throw new Error('timeout') },
      readCurrent: async () => ({ error: null, row: { ...checkoff, revision: 'resubmitted' } }),
    })
    expect(await reviewSubmission(input)).toBe(CONFLICT_CHANGED)
    expect(calls).toEqual(['update', 'read', 'refresh'])
  })

  it('confirms the same judge’s undo by reading Submitted after a timeout', async () => {
    const { input, calls } = attempt({
      submission: {
        ...photo, submission_status: STATUS.rejected, rejection_reason: 'Wrong leaf', fk_last_judge_id: 'judge-2',
      },
      nextStatus: STATUS.submitted,
      update: async () => { throw new Error('request timeout') },
      readCurrent: async () => ({
        error: null, row: { ...photo, revision: 'restored', fk_last_judge_id: 'judge-1' },
      }),
    })
    expect(await reviewSubmission(input)).toBeNull()
    expect(calls.filter((c) => c === 'update')).toEqual(['update'])
    expect(calls).toContain('refresh')
  })

  it('reports a newer rejection after an undo times out', async () => {
    const rejected = { ...photo, submission_status: STATUS.rejected }
    const { input } = attempt({
      submission: rejected,
      nextStatus: STATUS.submitted,
      update: async () => { throw new Error('timeout') },
      readCurrent: async () => ({ error: null, row: { ...rejected, revision: 'new' } }),
    })
    expect(await reviewSubmission(input)).toBe(CONFLICT_REJECTED)
  })

  it('distinguishes a deleted checkoff from a saved review', async () => {
    const { input } = attempt({
      submission: { ...photo, media_path: null },
      update: async () => { throw new Error('timeout') },
      readCurrent: async () => ({ error: null, row: null }),
    })
    expect(await reviewSubmission(input)).toBe(CONFLICT_DELETED)
  })

  it('says the connection dropped when a timeout cannot be checked', async () => {
    const { input, calls } = attempt({
      update: async () => { throw new Error('request timeout') },
      readCurrent: async () => { throw new Error('still offline') },
    })
    expect(await reviewSubmission(input)).toBe(CONNECTION_UNSURE)
    expect(calls.filter((c) => c === 'update')).toEqual(['update'])
  })

  it('refuses a review when this browser is not a judge', async () => {
    const { input, calls } = attempt({ judgeId: null })
    expect(await reviewSubmission(input)).toBe(JUDGES_ONLY)
    expect(calls).toEqual([])
  })

  it('reports a permission error from the database without applying the decision', async () => {
    const { input, calls } = attempt({
      update: async () => ({ error: { code: '42501', message: 'permission denied' }, updated: false }),
    })
    expect(await reviewSubmission(input)).toBe(PERMISSION_ERR)
    expect(calls).toEqual(['update'])
  })
})

describe('submission reloads', () => {
  it('drops an older reload that finishes after a newer one', () => {
    const gate = createLoadGate()
    const first = gate.start()
    const second = gate.start()
    const shown: string[] = []
    const apply = (gen: number, value: string) => {
      if (gate.isCurrent(gen)) shown.push(value)
    }
    apply(second, 'newer')
    apply(first, 'older')
    expect(shown).toEqual(['newer'])
  })

  it('ignores a second review click for the same photo', () => {
    const inflight = new Set<string>()
    expect(claimAction(inflight, 'sub-1')).toBe(true)
    expect(claimAction(inflight, 'sub-1')).toBe(false)
    expect(claimAction(inflight, 'sub-2')).toBe(false)
  })
})

describe('item type helpers', () => {
  it('gates actions by item category', () => {
    expect(allowsCheckoff(ITEM_TYPE.irl)).toBe(true)
    expect(allowsCheckoff(ITEM_TYPE.any)).toBe(true)
    expect(allowsCheckoff(ITEM_TYPE.photo)).toBe(false)
    expect(allowsPhoto(ITEM_TYPE.photo)).toBe(true)
    expect(allowsPhoto(ITEM_TYPE.irl)).toBe(false)
    expect(allowsVideo(ITEM_TYPE.video)).toBe(true)
    expect(allowsVideo(ITEM_TYPE.photo)).toBe(false)
  })
})

describe('scoreTeam', () => {
  const coin = { item_id: 'coin', item_points: 4, item_type: ITEM_TYPE.irl }
  const leaf = { item_id: 'leaf', item_points: 7, item_type: ITEM_TYPE.any }
  const checkoff = {
    fk_item_id: coin.item_id, fk_team_id: 'red', kind: 'checkoff', submission_status: STATUS.submitted,
  } as const

  it('counts IRL and Any checkoffs as soon as they are submitted', () => {
    const subs = [checkoff, { ...checkoff, fk_item_id: leaf.item_id }]
    expect(scoreTeam([coin, leaf], subs, 'red')).toEqual({
      photo: 0, video: 0, checkoff: 11, total: 11, n: 2,
    })
  })

  it('removes rejected points and restores them when the rejection is undone', () => {
    const rejected = { ...checkoff, submission_status: STATUS.rejected }
    expect(scoreTeam([coin], [rejected], 'red')).toMatchObject({ checkoff: 0, total: 0, n: 0 })
    const restored = { ...rejected, submission_status: STATUS.submitted }
    expect(scoreTeam([coin], [restored], 'red')).toMatchObject({ checkoff: 4, total: 4, n: 1 })
  })

  it('counts each team and item once and ignores missing items', () => {
    const subs = [
      checkoff, checkoff, { ...checkoff, fk_item_id: 'missing' },
      { ...checkoff, fk_item_id: leaf.item_id, fk_team_id: 'blue', submission_status: STATUS.accepted },
    ]
    expect(scoreTeam([coin, coin, leaf], subs, 'red')).toMatchObject({ total: 4, n: 1 })
    expect(scoreTeam([coin, leaf], subs, 'blue')).toMatchObject({ total: 7, n: 1 })
  })

  it('includes both scoring statuses from the database', () => {
    expect(countsForScore({ submission_status: 'Submitted' })).toBe(true)
    expect(countsForScore({ submission_status: 'Approved' })).toBe(true)
    expect(countsForScore({ submission_status: 'Rejected' })).toBe(false)
  })
})

describe('video size and type', () => {
  it('allows a video at the 100 MiB limit', () => {
    expect(videoSizeError(100 * 1024 * 1024)).toBeNull()
  })

  it('rejects a video one byte over 100 MiB', () => {
    expect(videoSizeError(100 * 1024 * 1024 + 1)).toBe(
      'That video is too large. Choose one that’s 100 MB or smaller.',
    )
  })

  it('rejects a non-video mime type', () => {
    expect(videoTypeError('image/jpeg')).toBe('That file isn’t a video this phone can use')
    expect(videoTypeError('video/mp4')).toBeNull()
  })
})

describe('checkOffTeamItem', () => {
  it('saves a checkoff without touching storage', async () => {
    const { input, calls } = submissionInput({}, null)
    expect(await checkOffTeamItem(input)).toBeNull()
    expect(calls).toEqual(['lookup', 'save:null', 'refresh'])
  })

  it('keeps the checkoff when removing the old file fails', async () => {
    const { input, calls, notices } = submissionInput({
      removeFile: async () => ({ error: Error('offline') }),
    })
    expect(await checkOffTeamItem(input)).toBeNull()
    expect(calls).toEqual([
      'lookup', 'save:null', 'refresh', 'remove:team-1/old.jpg',
    ])
    expect(notices).toEqual([OLD_FILE_ERR])
  })

  it('preserves a closed-window rejection', async () => {
    const { input, calls } = submissionInput({
      saveRow: async () => ({ error: { message: SUBMISSIONS_CLOSED } }),
    })
    expect(await checkOffTeamItem(input)).toBe(SUBMISSIONS_CLOSED)
    expect(calls).toEqual(['lookup', 'save:null'])
  })

  it('refreshes a timed-out initial checkoff without retrying', async () => {
    const { input, calls } = submissionInput({
      saveRow: async () => { throw Error('timeout') },
    }, null)
    expect(await checkOffTeamItem(input)).toBe(CONNECTION_UNSURE)
    expect(calls).toEqual(['lookup', 'save:null', 'refresh'])
  })

  it('removes media if a checkoff commits before timeout', async () => {
    const checked = {
      ...oldVideo, kind: 'checkoff', media_path: null, revision: 'new',
    } as const
    let current: typeof oldVideo | typeof checked = oldVideo
    const { input, calls } = submissionInput({
      lookup: async () => ({ error: null, current }),
      saveRow: async () => {
        current = checked
        throw Error('timeout')
      },
    }, oldVideo)
    const remove = vi.spyOn(input, 'removeFile')
    expect(await checkOffTeamItem(input)).toBe(CONNECTION_UNSURE)
    expect(calls).toEqual([
      'lookup', 'save:null', 'lookup', 'refresh', 'remove:team-1/old.mov',
    ])
    expect(remove).toHaveBeenCalledExactlyOnceWith(oldVideo.media_path, 'video')
  })

  it('keeps media if the read precedes a late checkoff commit', async () => {
    let committed = false
    const { input, calls } = submissionInput({
      saveRow: async () => { throw Error('timeout') },
      lookup: async () => ({
        error: null,
        current: committed
          ? { ...oldPhoto, kind: 'checkoff', media_path: null, revision: 'new' }
          : oldPhoto,
      }),
      refresh: async () => { committed = true },
    })
    expect(await checkOffTeamItem(input)).toBe(CONNECTION_UNSURE)
    expect(calls).toEqual(['lookup', 'save:null', 'lookup', 'refresh'])
  })

  it('keeps the file when the checkoff readback fails', async () => {
    const { input, calls } = submissionInput({
      lookup: vi.fn()
        .mockResolvedValueOnce({ error: null, current: oldPhoto })
        .mockRejectedValueOnce(Error('offline')),
      saveRow: async () => { throw Error('timeout') },
    })
    expect(await checkOffTeamItem(input)).toBe(CONNECTION_UNSURE)
    expect(calls).toEqual(['lookup', 'save:null', 'lookup', 'refresh'])
  })

  it('preserves a permission error on a checkoff', async () => {
    const { input, calls } = submissionInput({
      saveRow: async () => ({ error: { code: '42501' } }),
    })
    expect(await checkOffTeamItem(input)).toBe(PERMISSION_ERR)
    expect(calls).toEqual(['lookup', 'save:null'])
  })

  it('stops before save when the current submission was already accepted', async () => {
    const { input, calls } = submissionInput({
      lookup: async () => ({
        error: null,
        current: {
          kind: 'checkoff', media_path: null, revision: 'reviewed',
          submission_status: STATUS.accepted,
        },
      }),
    })
    expect(await checkOffTeamItem(input)).toBe(PHOTO_ACCEPTED)
    expect(calls).toEqual(['lookup', 'refresh'])
  })
})

describe('saveTeamVideo', () => {
  it('rejects a misleading video extension before uploading', async () => {
    const mislabeled = new File([], 'clip.mp4', { type: 'image/jpeg' })
    const { input, calls } = submissionInput()
    const error = await saveTeamVideo(input, mislabeled)
    expect(error).toBe('That file isn’t a video this phone can use')
    expect(calls).toEqual([])
  })

  it.each([
    ['video/webm', 'webm'],
    ['video/quicktime', 'mov'],
  ])('uses the %s extension instead of the filename', async (type, ext) => {
    const { input, calls } = submissionInput()
    const clip = new File([], 'clip.mp4', { type })
    expect(await saveTeamVideo(input, clip)).toBeNull()
    expect(calls).toContain(`upload:${ext}`)
  })

  it('uploads the original video without shrinking and deletes the previous file after save', async () => {
    const { input, calls } = submissionInput({}, oldVideo)
    const upload = vi.spyOn(input, 'uploadNew')
    const remove = vi.spyOn(input, 'removeFile')
    expect(await saveTeamVideo(input, video)).toBeNull()
    expect(upload.mock.calls[0][2]).toBe(video)
    expect(calls).toEqual([
      'lookup', 'upload:mp4', 'save:team-1/new.mp4', 'refresh',
      'remove:team-1/old.mov',
    ])
    expect(remove).toHaveBeenCalledExactlyOnceWith('team-1/old.mov', 'video')
  })

  it('rejects a non-video file before lookup or upload', async () => {
    const { input, calls } = submissionInput()
    expect(await saveTeamVideo(input, file)).toBe('That file isn’t a video this phone can use')
    expect(calls).toEqual([])
  })

  it('removes only the new file when the submission window is closed', async () => {
    const { input, calls } = submissionInput({
      saveRow: async () => ({ error: { message: 'Submissions are not open' } }),
    })
    expect(await saveTeamVideo(input, video)).toBe(SUBMISSIONS_CLOSED)
    expect(calls).toEqual(['lookup', 'upload:mp4', 'save:team-1/new.mp4', 'lookup', 'remove:team-1/new.mp4'])
  })
})
