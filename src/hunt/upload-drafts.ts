import type { UploadDraft } from './api'

export type Capture = Pick<UploadDraft, 'id' | 'itemId' | 'kind' | 'file' | 'createdAt'> & {
  playerId: string
  teamId: string
  startedAt: string | null
  expectedRevision?: string
  path: string
}

const STORE = 'captures'
const DAY = 24 * 60 * 60 * 1000

// A capture stays in this page until IndexedDB commits it, even if the session expires.
const held = new Map<string, { capture: Capture; writing: Promise<void> }>()

export async function keepCapture(capture: Capture) {
  const writing = commit(store => store.add(capture))
  held.set(capture.id, { capture, writing })
  await writing
  held.delete(capture.id)
}

export async function deleteCapture(id: string) {
  if (!held.delete(id)) await commit(store => store.delete(id))
}

export async function loadCaptures(playerId: string, teamId: string) {
  const mine = (c: Capture) => c.playerId === playerId && c.teamId === teamId
  const cutoff = Date.now() - DAY
  for (const [id, { capture }] of held) {
    if (capture.createdAt <= cutoff) held.delete(id)
  }
  const waiting = [...held.values()].filter(({ capture }) => mine(capture))
  await Promise.allSettled(waiting.map(row => row.writing))
  const rows: (Capture & { memoryOnly?: true })[] = []
  for (const row of waiting) {
    if (held.get(row.capture.id) === row) rows.push({ ...row.capture, memoryOnly: true })
  }
  try {
    await scan(capture => { if (mine(capture)) rows.push(capture) })
  } catch (error) {
    if (!rows.length) throw error
  }
  return rows.sort((a, b) => a.createdAt - b.createdAt)
}

export async function purgeCaptures(playerId: string) {
  const owned = [...held.values()].filter(row => row.capture.playerId === playerId)
  for (const row of owned) held.delete(row.capture.id)
  // A pending add can commit after the player confirms Leave.
  await Promise.allSettled(owned.map(row => row.writing))
  await scan((capture, store) => {
    if (capture.playerId === playerId) store.delete(capture.id)
  })
}

function openStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('hunt-upload-drafts', 1)
    const blocked = () => {
      clearTimeout(deadline)
      request.onsuccess = () => request.result.close()
      reject(Error('Draft storage is blocked'))
    }
    const deadline = setTimeout(blocked, 10_000)
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: 'id' })
    }
    request.onblocked = blocked
    request.onerror = () => { clearTimeout(deadline); reject(request.error) }
    request.onsuccess = () => { clearTimeout(deadline); resolve(request.result) }
  })
}

/** A request can succeed before a quota error aborts its transaction. */
async function commit(write: (store: IDBObjectStore) => void) {
  const db = await openStore()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite', { durability: 'strict' })
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
      write(tx.objectStore(STORE))
    })
  } finally {
    db.close()
  }
}

async function scan(visit: (capture: Capture, store: IDBObjectStore) => void) {
  if (!globalThis.indexedDB) return
  await commit(store => {
    const read = store.getAll()
    read.onsuccess = () => {
      const cutoff = Date.now() - DAY
      for (const capture of read.result as Capture[]) {
        if (capture.createdAt <= cutoff) store.delete(capture.id)
        else visit(capture, store)
      }
    }
  })
}
