import { useEffect, useState } from 'react'
import type { SubmissionWithRefs } from '../types'

const key = 'hunt:gallery-favorites:v1'
const favoriteId = /^[\w-]+:(photo|video):[\w-]+\.[a-z0-9]+$/i
const readWarning = 'Couldn’t load favorites from this browser.'
const saveWarning = 'Couldn’t save that change in this browser.'

export function useGalleryFavorites(judgeId: string) {
  const [ids, setIds] = useState<Set<string> | null>(null)
  const [warning, setWarning] = useState('')

  useEffect(() => {
    if (!judgeId) return
    function refresh() {
      const saved = readFavorites()
      setIds(saved)
      setWarning(saved ? '' : readWarning)
    }
    function onStorage(event: StorageEvent) {
      if (event.key === key || event.key === null) refresh()
    }
    window.addEventListener('storage', onStorage)
    refresh()
    return () => window.removeEventListener('storage', onStorage)
  }, [judgeId])

  function isFavorite(submission: SubmissionWithRefs): boolean {
    const id = mediaId(submission)
    return !!(judgeId && id && ids?.has(id))
  }

  function toggleFavorite(submission: SubmissionWithRefs) {
    const id = mediaId(submission)
    if (!judgeId || !id) return
    const saved = readFavorites()
    if (!saved) return setWarning(readWarning)
    if (ids?.has(id)) saved.delete(id)
    else saved.add(id)
    try {
      if (saved.size) localStorage.setItem(key, JSON.stringify([...saved]))
      else localStorage.removeItem(key)
      setIds(saved)
      setWarning('')
    } catch {
      setWarning(saveWarning)
    }
  }

  return { isFavorite, toggleFavorite, warning: judgeId ? warning : '' }
}

function readFavorites(): Set<string> | null {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return new Set()
    const ids: unknown = JSON.parse(raw)
    if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string' && favoriteId.test(id))) return null
    return new Set(ids)
  } catch {
    return null
  }
}

function mediaId({ submission_id, kind, media_path }: SubmissionWithRefs) {
  if (!media_path || (kind !== 'photo' && kind !== 'video')) return null
  const [team, filename, extra] = media_path.split('/')
  if (!team || !filename || extra !== undefined) return null
  const id = `${submission_id}:${kind}:${filename}`
  return favoriteId.test(id) ? id : null
}
