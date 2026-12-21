import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SUBMISSIONS_CLOSED } from './hunt-clock'
import {
  ITEM_TYPE,
  STATUS,
  addScorePoints,
  allowsCheckoff,
  allowsPhoto,
  allowsVideo,
  anySelectionWouldOverwrite,
  countsForScore,
  emptyScoreBuckets,
  irlAwaitingCount,
  mediaKind,
  rowsForViewer,
  scoreTeam,
  type ScoreInputItem,
  type ScoreInputReceipt,
  type ScoreInputSub,
} from './types'
import {
  ALREADY_RECEIVED,
  CONFLICT_ACCEPTED,
  CONFLICT_CHANGED,
  CONFLICT_DELETED,
  CONFLICT_REJECTED,
  CONFLICT_REPLACED,
  CONNECTION_UNSURE,
  IRL_USE_RECEIVE,
  JUDGES_ONLY,
  MAX_PHOTO_BYTES,
  MAX_VIDEO_BYTES,
  NOTHING_RECEIVED,
  PERMISSION_ERR,
  PHOTO_ACCEPTED,
  RECEIVE_ERR,
  SOME_ALREADY_RECEIVED,
  UNRECEIVE_ERR,
  checkOffTeamItem,
  claimAction,
  createLoadGate,
  deleteTeamPhoto,
  photoSizeError,
  receiptsUnavailable,
  receiveIrlItems,
  unreceiveIrlItem,
  reviewAllowed,
  reviewSubmission,
  saveTeamPhoto,
  saveTeamVideo,
  shrink,
  storageBucketForPath,
  videoSizeError,
  videoTypeError,
  withItemBusy,
} from './use-hunt'

const TOO_LARGE = 'That photo is too large. Choose one under 15 MB.'
const LOOKUP_ERR = 'Couldn’t check the current photo, so it was left unchanged. Try again.'
const UPLOAD_ERR = 'Couldn’t save that photo. Try again.'
const UNREADABLE = 'That file isn’t a photo this phone can read'
const OLD_FILE_ERR = 'Your new photo is saved, but the previous file could not be removed.'
const DELETE_ERR = 'Couldn’t delete that photo. Try again.'
const STORED_FILE_ERR = 'The photo was removed from the hunt, but the file is still stored.'
const PHOTOS_ERR = 'Couldn’t load photos. Check your connection and try again.'

const file = new File([new Uint8Array([1, 2, 3])], 'tiny.jpg', { type: 'image/jpeg' })

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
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
  it('clears the busy flag when the operation returns an error', async () => {
    let busy: Record<string, 'upload' | 'delete' | 'checkoff'> = {}
    const setBusy: Parameters<typeof withItemBusy>[0] = (update) => { busy = update(busy) }
    const result = await withItemBusy(setBusy, 'item-1', 'upload', async () => UPLOAD_ERR)
    expect(result).toBe(UPLOAD_ERR)
    expect(busy).toEqual({})
  })

  it('clears the busy flag when the operation throws', async () => {
    let busy: Record<string, 'upload' | 'delete' | 'checkoff'> = {}
    const setBusy: Parameters<typeof withItemBusy>[0] = (update) => { busy = update(busy) }
    await expect(withItemBusy(setBusy, 'item-1', 'delete', async () => {
      throw new Error('network down')
    })).rejects.toThrow('network down')
    expect(busy).toEqual({})
  })
})

function photoInput(over: Partial<Parameters<typeof saveTeamPhoto>[0]> = {}) {
  const calls: string[] = []
  const notices: string[] = []
  const input: Parameters<typeof saveTeamPhoto>[0] = {
    file,
    itemId: 'item-1',
    teamId: 'team-1',
    playerId: 'player-1',
    lookup: async () => {
      calls.push('lookup')
      return over.lookup ? over.lookup() : { error: null, photoPath: 'team-1/old.jpg' }
    },
    uploadNew: async (path, blob) => {
      calls.push(`upload:${path}`)
      return over.uploadNew ? over.uploadNew(path, blob) : { error: null }
    },
    saveRow: async (row) => {
      calls.push('save')
      return over.saveRow ? over.saveRow(row) : { error: null, previousPath: 'team-1/old.jpg' }
    },
    removeFile: async (path) => {
      calls.push(`remove:${path}`)
      return over.removeFile ? over.removeFile(path) : { error: null }
    },
    refresh: async () => {
      calls.push('refresh')
      if (over.refresh) await over.refresh()
    },
    notify: (message) => { notices.push(message) },
  }
  return { input, calls, notices }
}

describe('saveTeamPhoto', () => {
  beforeEach(() => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 10, height: 10, close: vi.fn() }))
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: vi.fn() }),
        toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['jpeg'])),
      }),
    })
  })

  it('stops before upload when the previous photo cannot be looked up', async () => {
    const { input, calls } = photoInput({
      lookup: async () => ({ error: { message: 'permission denied for table submissions' }, photoPath: null }),
    })
    expect(await saveTeamPhoto(input)).toBe(LOOKUP_ERR)
    expect(calls).toEqual(['lookup'])
  })

  it('stops before upload when the current photo was already accepted', async () => {
    const { input, calls } = photoInput({
      lookup: async () => ({ error: { code: '23514', message: PHOTO_ACCEPTED }, photoPath: 'team-1/old.jpg' }),
    })
    expect(await saveTeamPhoto(input)).toBe(PHOTO_ACCEPTED)
    expect(calls).toEqual(['lookup'])
  })

  it('removes only the new file when the submission window is closed', async () => {
    const { input, calls } = photoInput({
      saveRow: async () => ({ error: { code: '23514', message: SUBMISSIONS_CLOSED } }),
    })
    expect(await saveTeamPhoto(input)).toBe(SUBMISSIONS_CLOSED)
    expect(calls.some((c) => c.startsWith('remove:team-1/item-1-'))).toBe(true)
    expect(calls.some((c) => c === 'remove:team-1/old.jpg')).toBe(false)
  })

  it('does not delete the previous file when the database update fails', async () => {
    const { input, calls, notices } = photoInput({
      saveRow: async () => ({ error: { code: '23505', message: 'duplicate key' } }),
    })
    expect(await saveTeamPhoto(input)).toBe(UPLOAD_ERR)
    expect(calls[0]).toBe('lookup')
    expect(calls[1]).toMatch(/^upload:team-1\/item-1-/)
    expect(calls[2]).toBe('save')
    expect(calls[3]).toBe('lookup')
    expect(calls[4]).toMatch(/^remove:team-1\/item-1-/)
    expect(calls.some((c) => c === 'remove:team-1/old.jpg')).toBe(false)
    expect(notices).toEqual([])
  })

  it('keeps a saved replacement when removing the previous file fails', async () => {
    const { input, calls, notices } = photoInput({
      removeFile: async (path) => ({ error: path.endsWith('old.jpg') ? { message: 'storage down' } : null }),
    })
    expect(await saveTeamPhoto(input)).toBeNull()
    const removeAt = calls.findIndex((c) => c.startsWith('remove:'))
    expect(calls.indexOf('save')).toBeLessThan(removeAt)
    expect(calls.indexOf('refresh')).toBeLessThan(removeAt)
    expect(calls[removeAt]).toBe('remove:team-1/old.jpg')
    expect(notices).toEqual([OLD_FILE_ERR])
  })

  it('keeps a saved replacement when removing the previous file throws', async () => {
    const { input, notices } = photoInput({
      removeFile: async (path) => {
        if (path.endsWith('old.jpg')) throw new Error('storage timeout')
        return { error: null }
      },
    })
    expect(await saveTeamPhoto(input)).toBeNull()
    expect(notices).toEqual([OLD_FILE_ERR])
  })

  it('returns a friendly message when storage upload returns an error', async () => {
    const { input, calls } = photoInput({
      uploadNew: async () => ({ error: { message: 'bucket not found' } }),
    })
    expect(await saveTeamPhoto(input)).toBe(UPLOAD_ERR)
    expect(calls.some((c) => c === 'save' || c.startsWith('remove:'))).toBe(false)
  })

  it('returns a friendly message and removes the new file when saving throws', async () => {
    const { input, calls } = photoInput({
      saveRow: async () => { throw new Error('connection reset') },
    })
    expect(await saveTeamPhoto(input)).toBe(UPLOAD_ERR)
    expect(calls.some((c) => c.startsWith('remove:team-1/item-1-'))).toBe(true)
    expect(calls.some((c) => c === 'remove:team-1/old.jpg')).toBe(false)
  })

  it('returns a friendly message when the file is not a readable photo', async () => {
    vi.stubGlobal('createImageBitmap', async () => { throw new Error('bad image') })
    const { input, calls } = photoInput()
    expect(await saveTeamPhoto(input)).toBe(UNREADABLE)
    expect(calls).toEqual(['lookup'])
  })

  it('still reports success when the refresh after save throws', async () => {
    const { input, notices } = photoInput({
      refresh: async () => { throw new Error('refresh failed') },
    })
    expect(await saveTeamPhoto(input)).toBeNull()
    expect(notices).toContain(PHOTOS_ERR)
  })
})

describe('deleteTeamPhoto', () => {
  function deletion(over: Partial<Parameters<typeof deleteTeamPhoto>[0]> = {}) {
    const calls: string[] = []
    const input: Parameters<typeof deleteTeamPhoto>[0] = {
      submissionId: 'sub-1',
      photoPath: 'team-1/old.jpg',
      deleteRow: async () => {
        calls.push('delete-row')
        return over.deleteRow ? over.deleteRow() : { error: null, deleted: true }
      },
      readCurrent: async () => {
        calls.push('read')
        return over.readCurrent ? over.readCurrent() : { error: null, row: null }
      },
      removeFile: async (path) => {
        calls.push(`remove:${path}`)
        return over.removeFile ? over.removeFile(path) : { error: null }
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
      readCurrent: async () => ({ error: null, row: { photo_path: 'team-1/new.jpg' } }),
    })
    expect(await deleteTeamPhoto(input)).toBe(CONFLICT_REPLACED)
    expect(calls).toEqual(['delete-row', 'read', 'refresh'])
  })
})

describe('concurrent photo saves', () => {
  beforeEach(() => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 10, height: 10, close: vi.fn() }))
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: vi.fn() }),
        toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(['jpeg'])),
      }),
    })
  })

  it('keeps the new file when a timeout happens after the row was saved', async () => {
    let uploaded = ''
    const { input, calls } = photoInput({
      uploadNew: async (path) => {
        uploaded = path
        return { error: null }
      },
      saveRow: async () => { throw new Error('request timeout') },
      lookup: async () => ({ error: null, photoPath: uploaded || 'team-1/old.jpg' }),
    })
    expect(await saveTeamPhoto(input)).toBeNull()
    expect(calls.some((c) => c.startsWith('remove:'))).toBe(false)
    expect(calls).toContain('refresh')
  })

  it('deletes the previous path returned by the save, not an older lookup', async () => {
    const { input, calls } = photoInput({
      lookup: async () => ({ error: null, photoPath: 'team-1/stale.jpg' }),
      saveRow: async () => ({ error: null, previousPath: 'team-1/current.jpg' }),
    })
    expect(await saveTeamPhoto(input)).toBeNull()
    expect(calls).toContain('remove:team-1/current.jpg')
    expect(calls).not.toContain('remove:team-1/stale.jpg')
  })

  it('preserves the new file when a rejected save cannot be checked', async () => {
    let lookups = 0
    const { input, calls } = photoInput({
      saveRow: async () => ({ error: { code: '23505', message: 'duplicate key' } }),
      lookup: async () => {
        lookups += 1
        if (lookups === 1) return { error: null, photoPath: 'team-1/old.jpg' }
        return { error: { code: '57014', message: 'timeout' }, photoPath: null }
      },
    })
    expect(await saveTeamPhoto(input)).toBe(UPLOAD_ERR)
    expect(calls.some((c) => c.startsWith('remove:'))).toBe(false)
  })

  it('preserves the new file when the check after a timeout fails', async () => {
    let lookups = 0
    const { input, calls } = photoInput({
      saveRow: async () => { throw new Error('request timeout') },
      lookup: async () => {
        lookups += 1
        if (lookups === 1) return { error: null, photoPath: 'team-1/old.jpg' }
        return { error: { message: 'network down' }, photoPath: null }
      },
    })
    expect(await saveTeamPhoto(input)).toBe(CONNECTION_UNSURE)
    expect(calls.some((c) => c.startsWith('remove:'))).toBe(false)
  })

  it('removes only the losing file when another replacement wins', async () => {
    let lookups = 0
    const { input, calls } = photoInput({
      saveRow: async () => { throw new Error('request timeout') },
      lookup: async () => {
        lookups += 1
        return { error: null, photoPath: lookups === 1 ? 'team-1/old.jpg' : 'team-1/item-1-other.jpg' }
      },
    })
    expect(await saveTeamPhoto(input)).toBe(UPLOAD_ERR)
    expect(calls.some((c) => c.startsWith('remove:team-1/item-1-') && !c.endsWith('other.jpg'))).toBe(true)
    expect(calls).not.toContain('remove:team-1/old.jpg')
    expect(calls).not.toContain('remove:team-1/item-1-other.jpg')
  })
})

describe('concurrent reviews', () => {
  const photo = {
    submission_id: 'sub-1',
    photo_path: 'team-1/old.jpg',
    submission_status: STATUS.submitted,
  }

  function attempt(over: Partial<Parameters<typeof reviewSubmission>[0]> = {}) {
    const calls: string[] = []
    const input: Parameters<typeof reviewSubmission>[0] = {
      judgeId: 'judgeId' in over ? (over.judgeId ?? null) : 'judge-1',
      expectedPath: over.expectedPath === undefined ? photo.photo_path : over.expectedPath,
      nextStatus: over.nextStatus ?? STATUS.accepted,
      update: async () => {
        calls.push('update')
        return over.update ? over.update() : { error: null, updated: true }
      },
      readCurrent: async () => {
        calls.push('read')
        return over.readCurrent ? over.readCurrent() : { error: null, row: photo }
      },
      refresh: async () => { calls.push('refresh') },
    }
    return { input, calls }
  }

  it('lets the first judge approve and tells the second the photo was accepted', async () => {
    const winner = attempt()
    expect(await reviewSubmission(winner.input)).toBeNull()
    expect(winner.calls).toEqual(['update', 'refresh'])

    const loser = attempt({
      judgeId: 'judge-2',
      nextStatus: STATUS.rejected,
      update: async () => ({ error: null, updated: false }),
      readCurrent: async () => ({
        error: null,
        row: { photo_path: photo.photo_path, submission_status: STATUS.accepted },
      }),
    })
    expect(await reviewSubmission(loser.input)).toBe(CONFLICT_ACCEPTED)
    expect(loser.calls).toContain('refresh')
  })

  it('tells a judge who approves after a rejection', async () => {
    const { input } = attempt({
      update: async () => ({ error: null, updated: false }),
      readCurrent: async () => ({
        error: null,
        row: { photo_path: photo.photo_path, submission_status: STATUS.rejected },
      }),
    })
    expect(await reviewSubmission(input)).toBe(CONFLICT_REJECTED)
  })

  it('does not apply a decision to a photo that was replaced', async () => {
    const { input, calls } = attempt({
      update: async () => ({ error: null, updated: false }),
      readCurrent: async () => ({
        error: null,
        row: { photo_path: 'team-1/new.jpg', submission_status: STATUS.submitted },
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

  it('checks the row after a timeout instead of deciding again', async () => {
    const { input, calls } = attempt({
      update: async () => { throw new Error('request timeout') },
      readCurrent: async () => ({
        error: null,
        row: { photo_path: photo.photo_path, submission_status: STATUS.accepted },
      }),
    })
    expect(await reviewSubmission(input)).toBeNull()
    expect(calls.filter((c) => c === 'update')).toEqual(['update'])
    expect(calls).toContain('refresh')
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

describe('photo reloads', () => {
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

  it('warns only when an Any item switches to a different completion method', () => {
    expect(anySelectionWouldOverwrite(ITEM_TYPE.any, undefined, 'photo')).toBe(false)
    expect(anySelectionWouldOverwrite(ITEM_TYPE.any, { photo_path: null }, 'checkoff')).toBe(false)
    expect(anySelectionWouldOverwrite(ITEM_TYPE.any, { photo_path: null }, 'photo')).toBe(true)
    expect(anySelectionWouldOverwrite(ITEM_TYPE.any, { photo_path: 'team/item.jpg' }, 'video')).toBe(true)
    expect(anySelectionWouldOverwrite(ITEM_TYPE.any, { photo_path: 'team/item.jpg' }, 'photo')).toBe(false)
    expect(anySelectionWouldOverwrite(ITEM_TYPE.any, { photo_path: 'team/item.mp4' }, 'checkoff')).toBe(true)
    expect(anySelectionWouldOverwrite(ITEM_TYPE.photo, { photo_path: 'team/item.jpg' }, 'photo')).toBe(false)
    expect(anySelectionWouldOverwrite(ITEM_TYPE.irl, { photo_path: null }, 'checkoff')).toBe(false)
  })

  it('infers media kind from the stored path', () => {
    expect(mediaKind(null)).toBe('checkoff')
    expect(mediaKind('team-1/item-1-1.jpg')).toBe('photo')
    expect(mediaKind('team-1/item-1-1.mp4')).toBe('video')
    expect(mediaKind('team-1/item-1-1.webm')).toBe('video')
    expect(mediaKind('team-1/item-1-1.mov')).toBe('video')
    expect(storageBucketForPath('team-1/a.jpg')).toBe('photos')
    expect(storageBucketForPath('team-1/a.mp4')).toBe('videos')
  })
})

describe('score buckets', () => {
  it('groups points by item type and keeps Any in Any for every method', () => {
    const buckets = emptyScoreBuckets()
    addScorePoints(buckets, { item_type: ITEM_TYPE.irl, item_points: 3 })
    addScorePoints(buckets, { item_type: ITEM_TYPE.photo, item_points: 5 })
    addScorePoints(buckets, { item_type: ITEM_TYPE.video, item_points: 2 })
    addScorePoints(buckets, { item_type: ITEM_TYPE.any, item_points: 4 })
    addScorePoints(buckets, { item_type: ITEM_TYPE.any, item_points: 1 })
    expect(buckets).toEqual({
      IRL: 3,
      Photo: 5,
      Video: 2,
      Any: 5,
      total: 15,
      n: 5,
    })
    expect(buckets.IRL + buckets.Photo + buckets.Video + buckets.Any).toBe(buckets.total)
  })

  it('excludes rejected rows from the score', () => {
    expect(countsForScore({ submission_status: STATUS.rejected })).toBe(false)
    expect(countsForScore({ submission_status: STATUS.submitted })).toBe(true)
    expect(countsForScore({ submission_status: STATUS.accepted })).toBe(true)
  })
})

describe('IRL found and received scores', () => {
  const items: ScoreInputItem[] = [
    { item_id: 'irl-1', item_type: ITEM_TYPE.irl, item_points: 4 },
    { item_id: 'irl-2', item_type: ITEM_TYPE.irl, item_points: 7 },
    { item_id: 'photo-1', item_type: ITEM_TYPE.photo, item_points: 5 },
    { item_id: 'video-1', item_type: ITEM_TYPE.video, item_points: 2 },
    { item_id: 'any-1', item_type: ITEM_TYPE.any, item_points: 3 },
  ]
  const found: ScoreInputSub = {
    fk_item_id: 'irl-1',
    fk_team_id: 'team-1',
    submission_status: STATUS.submitted,
  }
  const photo: ScoreInputSub = {
    fk_item_id: 'photo-1',
    fk_team_id: 'team-1',
    submission_status: STATUS.submitted,
  }
  const video: ScoreInputSub = {
    fk_item_id: 'video-1',
    fk_team_id: 'team-1',
    submission_status: STATUS.accepted,
  }
  const rejected: ScoreInputSub = {
    fk_item_id: 'video-1',
    fk_team_id: 'team-2',
    submission_status: STATUS.rejected,
  }
  const anyItem: ScoreInputSub = {
    fk_item_id: 'any-1',
    fk_team_id: 'team-1',
    submission_status: STATUS.submitted,
  }

  it('does not award points when a player marks an IRL item found', () => {
    const scored = scoreTeam(items, [found, photo], [], 'team-1')
    expect(scored.official.IRL).toBe(0)
    expect(scored.official.Photo).toBe(5)
    expect(scored.official.total).toBe(5)
    expect(scored.pendingIrlPoints).toBe(4)
    expect(scored.pendingIrlCount).toBe(1)
    expect(irlAwaitingCount(items, [found], [], 'team-1')).toBe(1)
  })

  it('awards IRL points only from a judge receipt, once', () => {
    const receipt: ScoreInputReceipt = {
      fk_item_id: 'irl-2',
      fk_team_id: 'team-1',
      received_at: '2026-12-18T00:00:00.000Z',
    }
    const duplicate: ScoreInputReceipt = { ...receipt }
    const scored = scoreTeam(items, [found], [receipt, duplicate], 'team-1')
    expect(scored.official.IRL).toBe(7)
    expect(scored.pendingIrlPoints).toBe(4)
    expect(scored.official.total).toBe(7)
  })

  it('keeps a receipt when the found row is gone and does not double count', () => {
    const scored = scoreTeam(items, [], [{
      fk_item_id: 'irl-2',
      fk_team_id: 'team-1',
      received_at: '2026-12-18T00:00:00.000Z',
    }], 'team-1')
    expect(scored.official.IRL).toBe(7)
    expect(scored.pendingIrlPoints).toBe(0)
    expect(scored.official.n).toBe(1)
  })

  it('leaves photo, video, and Any scoring on submission status', () => {
    const scored = scoreTeam(items, [photo, video, rejected, anyItem, found], [{
      fk_item_id: 'photo-1',
      fk_team_id: 'team-1',
      received_at: '2026-12-18T00:00:00.000Z',
    }], 'team-1')
    expect(scored.official.Photo).toBe(5)
    expect(scored.official.Video).toBe(2)
    expect(scored.official.Any).toBe(3)
    expect(scored.official.IRL).toBe(0)
    expect(scored.official.total).toBe(10)
    const other = scoreTeam(items, [rejected], [], 'team-2')
    expect(other.official.total).toBe(0)
    expect(other.official.Video).toBe(0)
  })

  it('keeps the previous IRL checkoff score until the receipt table exists', () => {
    const scored = scoreTeam(items, [found], [], 'team-1', false)
    expect(scored.official.IRL).toBe(4)
    expect(scored.pendingIrlPoints).toBe(0)
  })

  it('adds, removes, and restores IRL points across receive, unreceive, and receive', () => {
    const receipt: ScoreInputReceipt = {
      fk_item_id: 'irl-2',
      fk_team_id: 'team-1',
      received_at: '2026-12-18T00:00:00.000Z',
    }
    const foundIrl2: ScoreInputSub = {
      fk_item_id: 'irl-2',
      fk_team_id: 'team-1',
      submission_status: STATUS.submitted,
    }

    const received = scoreTeam(items, [foundIrl2], [receipt], 'team-1')
    expect(received.official.IRL).toBe(7)
    expect(received.pendingIrlPoints).toBe(0)

    const unreceived = scoreTeam(items, [foundIrl2], [], 'team-1')
    expect(unreceived.official.IRL).toBe(0)
    expect(unreceived.pendingIrlPoints).toBe(7)
    expect(unreceived.pendingIrlCount).toBe(1)

    const receivedAgain = scoreTeam(items, [foundIrl2], [receipt], 'team-1')
    expect(receivedAgain.official.IRL).toBe(7)
    expect(receivedAgain.pendingIrlPoints).toBe(0)
  })
})

describe('who can see submissions', () => {
  const rows = [
    { fk_team_id: 'team-1', submission_id: 'a' },
    { fk_team_id: 'team-2', submission_id: 'b' },
  ]

  it('hides other teams from a player', () => {
    expect(rowsForViewer(rows, { judge: false, teamId: 'team-1' })).toEqual([rows[0]])
    expect(rowsForViewer(rows, { judge: false, teamId: null })).toEqual([])
  })

  it('shows every team to a judge', () => {
    expect(rowsForViewer(rows, { judge: true, teamId: null })).toEqual(rows)
  })
})

describe('receive IRL items', () => {
  function attempt(
    rowsFor: (ids: string[]) => { item_id: string; inserted: boolean }[],
    over: { judgeId?: string | null; itemIds?: string[] } = {},
  ) {
    const calls: string[] = []
    const input = {
      judgeId: 'judgeId' in over ? over.judgeId ?? null : 'judge-1',
      teamId: 'team-1',
      itemIds: over.itemIds ?? ['irl-1'],
      receive: async (ids: string[]): Promise<{ error: unknown; rows: { item_id: string; inserted: boolean }[] | null }> => {
        calls.push(`receive:${ids.join(',')}`)
        return { error: null, rows: rowsFor(ids) }
      },
      refresh: async () => { calls.push('refresh') },
    }
    return { input, calls }
  }

  it('does not let a player receive an item', async () => {
    const { input, calls } = attempt(() => [])
    input.judgeId = null
    expect(await receiveIrlItems(input)).toBe(JUDGES_ONLY)
    expect(calls).toEqual([])
  })

  it('awards the first judge and tells the second the item was already received', async () => {
    const recorded = new Set<string>()
    const receive = async (ids: string[]) => ({
      error: null,
      rows: ids.map((id) => {
        if (recorded.has(id)) return { item_id: id, inserted: false }
        recorded.add(id)
        return { item_id: id, inserted: true }
      }),
    })
    const first = attempt(() => [])
    first.input.receive = receive
    expect(await receiveIrlItems(first.input)).toBeNull()
    const second = attempt(() => [])
    second.input.judgeId = 'judge-2'
    second.input.receive = receive
    expect(await receiveIrlItems(second.input)).toBe(ALREADY_RECEIVED)
    expect(recorded.size).toBe(1)
  })

  it('receives several items and reports the ones another judge already took', async () => {
    const { input, calls } = attempt((ids) => ids.map((id) => ({
      item_id: id,
      inserted: id !== 'irl-2',
    })), { itemIds: ['irl-1', 'irl-2', 'irl-1'] })
    expect(await receiveIrlItems(input)).toBe(SOME_ALREADY_RECEIVED)
    expect(calls[0]).toBe('receive:irl-1,irl-2')
    expect(calls).toContain('refresh')
  })

  it('reports when none of the items could be received', async () => {
    const { input } = attempt(() => [], { itemIds: ['photo-1'] })
    expect(await receiveIrlItems(input)).toBe(NOTHING_RECEIVED)
  })

  it('receives every selected item in one call', async () => {
    const { input, calls } = attempt(
      (ids) => ids.map((id) => ({ item_id: id, inserted: true })),
      { itemIds: ['irl-1', 'irl-2'] },
    )
    expect(await receiveIrlItems(input)).toBeNull()
    expect(calls).toEqual(['receive:irl-1,irl-2', 'refresh'])
  })

  it('does not award points when the database refuses the caller', async () => {
    const { input, calls } = attempt(() => [])
    input.receive = async () => ({ error: { code: '42501', message: 'permission denied' }, rows: null })
    expect(await receiveIrlItems(input)).toBe(PERMISSION_ERR)
    expect(calls).toEqual([])
  })

  it('reports a definite database failure without treating it as a receipt', async () => {
    const { input, calls } = attempt(() => [])
    input.receive = async () => ({ error: { code: '23514', message: 'Only IRL items can be received' }, rows: null })
    expect(await receiveIrlItems(input)).toBe(RECEIVE_ERR)
    expect(calls).toEqual([])
  })

  it('keeps photo review off the IRL receipt path', () => {
    expect(reviewAllowed(ITEM_TYPE.irl)).toBe(IRL_USE_RECEIVE)
    expect(reviewAllowed(ITEM_TYPE.photo)).toBeNull()
    expect(reviewAllowed(ITEM_TYPE.video)).toBeNull()
    expect(reviewAllowed(ITEM_TYPE.any)).toBeNull()
    expect(receiptsUnavailable({ code: 'PGRST205', message: 'irl_receipts' })).toBe(true)
    expect(receiptsUnavailable({ code: 'PGRST202', message: 'Could not find the function public.unreceive_irl_item' })).toBe(true)
    expect(receiptsUnavailable({ code: '42501', message: 'permission denied' })).toBe(false)
  })
})

describe('unreceive IRL items', () => {
  function attempt(over: { judgeId?: string | null } = {}) {
    const calls: string[] = []
    const input = {
      judgeId: 'judgeId' in over ? over.judgeId ?? null : 'judge-1',
      teamId: 'team-1',
      itemId: 'irl-1',
      unreceive: async (): Promise<{ error: unknown; deleted: boolean | null }> => {
        calls.push('unreceive:irl-1')
        return { error: null, deleted: true }
      },
      refresh: async () => { calls.push('refresh') },
    }
    return { input, calls }
  }

  it('does not let a player unreceive an item', async () => {
    const { input, calls } = attempt({ judgeId: null })
    expect(await unreceiveIrlItem(input)).toBe(JUDGES_ONLY)
    expect(calls).toEqual([])
  })

  it('unreceives a received item and refreshes receipts', async () => {
    const { input, calls } = attempt()
    expect(await unreceiveIrlItem(input)).toBeNull()
    expect(calls).toEqual(['unreceive:irl-1', 'refresh'])
  })

  it('treats an already unreceived item as current Not Received', async () => {
    const { input, calls } = attempt()
    input.unreceive = async () => {
      calls.push('unreceive:irl-1')
      return { error: null, deleted: false }
    }
    expect(await unreceiveIrlItem(input)).toBeNull()
    expect(calls).toEqual(['unreceive:irl-1', 'refresh'])
  })

  it('does not change receipt status when the database refuses the caller', async () => {
    const { input, calls } = attempt()
    input.unreceive = async () => ({ error: { code: '42501', message: 'permission denied' }, deleted: null })
    expect(await unreceiveIrlItem(input)).toBe(PERMISSION_ERR)
    expect(calls).toEqual([])
  })

  it('reports a definite database failure without treating it as an unreceive', async () => {
    const { input, calls } = attempt()
    input.unreceive = async () => ({ error: { code: '23514', message: 'Only IRL items can be received' }, deleted: null })
    expect(await unreceiveIrlItem(input)).toBe(UNRECEIVE_ERR)
    expect(calls).toEqual([])
  })
})

describe('video size and type', () => {
  it('allows a video at the 50 MB limit', () => {
    expect(videoSizeError(MAX_VIDEO_BYTES)).toBeNull()
  })

  it('rejects a video one byte over 50 MB', () => {
    expect(videoSizeError(MAX_VIDEO_BYTES + 1)).toBe('That video is too large. Choose one under 50 MB.')
  })

  it('rejects a non-video mime type', () => {
    expect(videoTypeError('image/jpeg')).toBe('That file isn’t a video this phone can use')
    expect(videoTypeError('video/mp4')).toBeNull()
  })
})

describe('checkOffTeamItem', () => {
  function checkInput(over: Partial<Parameters<typeof checkOffTeamItem>[0]> = {}) {
    const calls: string[] = []
    const notices: string[] = []
    const input: Parameters<typeof checkOffTeamItem>[0] = {
      itemId: 'item-1',
      teamId: 'team-1',
      playerId: 'player-1',
      lookup: async () => {
        calls.push('lookup')
        return over.lookup ? over.lookup() : { error: null, photoPath: 'team-1/old.jpg' }
      },
      saveRow: async () => {
        calls.push('save')
        return over.saveRow ? over.saveRow() : { error: null, previousPath: 'team-1/old.jpg' }
      },
      removeFile: async (path) => {
        calls.push(`remove:${path}`)
        return { error: null }
      },
      refresh: async () => { calls.push('refresh') },
      notify: (message) => { notices.push(message) },
    }
    return { input, calls, notices }
  }

  it('saves a checkoff without uploading a file and then removes the previous path', async () => {
    const { input, calls } = checkInput()
    expect(await checkOffTeamItem(input)).toBeNull()
    expect(calls).toEqual(['lookup', 'save', 'refresh', 'remove:team-1/old.jpg'])
  })

  it('does not delete a previous file when the checkoff save fails', async () => {
    const { input, calls } = checkInput({
      saveRow: async () => ({ error: { message: 'Submissions are not open' }, previousPath: null }),
    })
    expect(await checkOffTeamItem(input)).toBe(SUBMISSIONS_CLOSED)
    expect(calls).toEqual(['lookup', 'save'])
  })

  it('stops before save when the current submission was already accepted', async () => {
    const { input, calls } = checkInput({
      lookup: async () => ({ error: { code: '23514', message: PHOTO_ACCEPTED }, photoPath: null }),
    })
    expect(await checkOffTeamItem(input)).toBe(PHOTO_ACCEPTED)
    expect(calls).toEqual(['lookup'])
  })
})

describe('saveTeamVideo', () => {
  const video = new File([new Uint8Array([1, 2, 3])], 'clip.mp4', { type: 'video/mp4' })

  function videoInput(over: Partial<{
    file: File
    lookup: () => Promise<{ error: unknown; photoPath: string | null }>
    saveRow: Parameters<typeof saveTeamVideo>[0]['saveRow']
  }> = {}) {
    const calls: string[] = []
    const notices: string[] = []
    const input: Parameters<typeof saveTeamVideo>[0] = {
      file: over.file ?? video,
      itemId: 'item-1',
      teamId: 'team-1',
      playerId: 'player-1',
      lookup: async () => {
        calls.push('lookup')
        return over.lookup ? over.lookup() : { error: null, photoPath: 'team-1/old.jpg' }
      },
      uploadNew: async (path, file) => {
        calls.push(`upload:${path}:${file.type}`)
        return { error: null }
      },
      saveRow: async (row) => {
        calls.push(`save:${row.photo_path}`)
        return over.saveRow
          ? over.saveRow(row)
          : { error: null, previousPath: 'team-1/old.jpg' }
      },
      removeFile: async (path) => {
        calls.push(`remove:${path}`)
        return { error: null }
      },
      refresh: async () => { calls.push('refresh') },
      notify: (message) => { notices.push(message) },
    }
    return { input, calls, notices }
  }

  it('uploads the original video without shrinking and deletes the previous file after save', async () => {
    const { input, calls } = videoInput()
    expect(await saveTeamVideo(input)).toBeNull()
    expect(calls[0]).toBe('lookup')
    expect(calls[1]).toMatch(/^upload:team-1\/item-1-\d+\.mp4:video\/mp4$/)
    expect(calls[2]).toMatch(/^save:team-1\/item-1-\d+\.mp4$/)
    expect(calls[3]).toBe('refresh')
    expect(calls[4]).toBe('remove:team-1/old.jpg')
  })

  it('rejects a non-video file before lookup or upload', async () => {
    const { input, calls } = videoInput({
      file: new File([new Uint8Array([1])], 'nope.jpg', { type: 'image/jpeg' }),
    })
    expect(await saveTeamVideo(input)).toBe('That file isn’t a video this phone can use')
    expect(calls).toEqual([])
  })

  it('removes only the new file when the submission window is closed', async () => {
    let lookups = 0
    const { input, calls } = videoInput({
      lookup: async () => {
        lookups += 1
        return { error: null, photoPath: 'team-1/old.jpg' }
      },
      saveRow: async () => ({ error: { message: 'Submissions are not open' } }),
    })
    expect(await saveTeamVideo(input)).toBe(SUBMISSIONS_CLOSED)
    expect(lookups).toBe(2)
    expect(calls[0]).toBe('lookup')
    expect(calls[1]).toMatch(/^upload:team-1\/item-1-\d+\.mp4:video\/mp4$/)
    expect(calls[2]).toMatch(/^save:team-1\/item-1-\d+\.mp4$/)
    expect(calls[3]).toBe('lookup')
    expect(calls[4]).toMatch(/^remove:team-1\/item-1-\d+\.mp4$/)
    expect(calls).not.toContain('remove:team-1/old.jpg')
  })
})
