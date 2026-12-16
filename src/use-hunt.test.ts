import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_PHOTO_BYTES,
  deleteTeamPhoto,
  photoSizeError,
  saveTeamPhoto,
  shrink,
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
    let busy: Record<string, 'upload' | 'delete'> = {}
    const setBusy: Parameters<typeof withItemBusy>[0] = (update) => { busy = update(busy) }
    const result = await withItemBusy(setBusy, 'item-1', 'upload', async () => UPLOAD_ERR)
    expect(result).toBe(UPLOAD_ERR)
    expect(busy).toEqual({})
  })

  it('clears the busy flag when the operation throws', async () => {
    let busy: Record<string, 'upload' | 'delete'> = {}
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
      return over.saveRow ? over.saveRow(row) : { error: null }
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

  it('does not delete the previous file when the database update fails', async () => {
    const { input, calls, notices } = photoInput({
      saveRow: async () => ({ error: { message: 'duplicate key' } }),
    })
    expect(await saveTeamPhoto(input)).toBe(UPLOAD_ERR)
    expect(calls[0]).toBe('lookup')
    expect(calls[1]).toMatch(/^upload:team-1\/item-1-/)
    expect(calls[2]).toBe('save')
    expect(calls[3]).toMatch(/^remove:team-1\/item-1-/)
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
      removeFile: async (path) => {
        calls.push(`remove:${path}`)
        return over.removeFile ? over.removeFile(path) : { error: null }
      },
      refresh: async () => { calls.push('refresh') },
      notify: () => {},
    }
    return { input, calls }
  }

  it('returns a friendly message when the database returns an error', async () => {
    const { input, calls } = deletion({
      deleteRow: async () => ({ error: { message: 'row level security' }, deleted: false }),
    })
    expect(await deleteTeamPhoto(input)).toBe(DELETE_ERR)
    expect(calls).toEqual(['delete-row'])
  })

  it('returns a friendly message when the delete throws', async () => {
    const { input, calls } = deletion({
      deleteRow: async () => { throw new Error('socket hang up') },
    })
    expect(await deleteTeamPhoto(input)).toBe(DELETE_ERR)
    expect(calls).toEqual(['delete-row'])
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

  it('does not touch storage when the row was not deleted', async () => {
    const { input, calls } = deletion({
      deleteRow: async () => ({ error: null, deleted: false }),
    })
    expect(await deleteTeamPhoto(input)).toBe(DELETE_ERR)
    expect(calls).toEqual(['delete-row'])
  })
})
