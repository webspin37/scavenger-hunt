import { useCallback, useEffect, useRef, useState } from 'react'
import { sb } from './supabase'
import { STATUS } from './types'
import type { Item, PlayerWithTeam, Screen, SubmissionStatus, SubmissionWithRefs, TeamRef } from './types'

export const MAX_PHOTO_BYTES = 15 * 1024 * 1024
const SIGN_IN_ERR = 'Couldn’t sign in. Refresh and try again.'
const PHOTOS_ERR = 'Couldn’t load photos. Check your connection and try again.'

const UPLOAD_ERR = 'Couldn’t save that photo. Try again.'
const DELETE_ERR = 'Couldn’t delete that photo. Try again.'
const LOOKUP_ERR = 'Couldn’t check the current photo, so it was left unchanged. Try again.'
const UNREADABLE_PHOTO = 'That file isn’t a photo this phone can read'
const OLD_FILE_ERR = 'Your new photo is saved, but the previous file could not be removed.'
const STORED_FILE_ERR = 'The photo was removed from the hunt, but the file is still stored.'

const logFailure = (what: string, detail: unknown) => {
  console.error(what, detail)
}

const TOO_LARGE = 'That photo is too large. Choose one under 15 MB.'

/** Returns the user-facing message when a file is over the photo limit, or null. */
export function photoSizeError(bytes: number): string | null {
  return bytes > MAX_PHOTO_BYTES ? TOO_LARGE : null
}

type StorageResult = { error: unknown }
type SetBusy = (update: (b: Record<string, 'upload' | 'delete'>) => Record<string, 'upload' | 'delete'>) => void

/** Sets the item busy flag for the duration of run, including when run throws. */
export async function withItemBusy<T>(
  setBusy: SetBusy,
  itemId: string,
  kind: 'upload' | 'delete',
  run: () => Promise<T>,
): Promise<T> {
  setBusy(b => ({ ...b, [itemId]: kind }))
  try {
    return await run()
  } finally {
    setBusy(b => { const next = { ...b }; delete next[itemId]; return next })
  }
}

/** Returns a message when anonymous sign-in fails, or null when a session is ready. */
async function ensureSession(): Promise<string | null> {
  const { data: { session } } = await sb.auth.getSession()
  if (session) return null
  const { error } = await sb.auth.signInAnonymously()
  return error ? SIGN_IN_ERR : null
}

export async function shrink(file: File): Promise<Blob | null> {
  let bmp: ImageBitmap | undefined
  try {
    bmp = await createImageBitmap(file)
    const k = Math.min(1, 1400 / Math.max(bmp.width, bmp.height))
    const c = document.createElement('canvas')
    c.width = Math.round(bmp.width * k)
    c.height = Math.round(bmp.height * k)
    const ctx = c.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(bmp, 0, 0, c.width, c.height)
    return await new Promise<Blob | null>(r => c.toBlob(r, 'image/jpeg', 0.82))
  } catch {
    return null
  } finally {
    bmp?.close()
  }
}

type SaveTeamPhotoInput = {
  file: File
  itemId: string
  teamId: string
  playerId: string
  lookup: () => Promise<{ error: unknown; photoPath: string | null }>
  uploadNew: (path: string, blob: Blob) => Promise<StorageResult>
  saveRow: (row: {
    fk_item_id: string
    fk_team_id: string
    fk_player_id: string
    fk_last_judge_id: null
    photo_path: string
    submission_status: typeof STATUS.submitted
    last_modified: string
  }) => Promise<StorageResult>
  removeFile: (path: string) => Promise<StorageResult>
  refresh: () => Promise<void>
  notify: (message: string) => void
}

/** Uploads a team photo. Deletes the previous file only after the new row is saved. */
export async function saveTeamPhoto(input: SaveTeamPhotoInput): Promise<string | null> {
  let uploadedPath: string | null = null
  try {
    const existing = await input.lookup()
    if (existing.error) {
      logFailure('Could not look up the current photo', existing.error)
      return LOOKUP_ERR
    }
    const previousPath = existing.photoPath
    const blob = await shrink(input.file)
    if (!blob) return UNREADABLE_PHOTO
    const path = `${input.teamId}/${input.itemId}-${Date.now()}.jpg`
    const up = await input.uploadNew(path, blob)
    if (up.error) {
      logFailure('Photo storage upload failed', up.error)
      return UPLOAD_ERR
    }
    uploadedPath = path
    // One row per item per team: a new photo replaces the old one and goes back to Submitted
    const saved = await input.saveRow({
      fk_item_id: input.itemId,
      fk_team_id: input.teamId,
      fk_player_id: input.playerId,
      fk_last_judge_id: null,
      photo_path: path,
      submission_status: STATUS.submitted,
      last_modified: new Date().toISOString(),
    })
    if (saved.error) {
      logFailure('Photo record update failed', saved.error)
      const removed = await input.removeFile(path)
      if (removed.error) logFailure('Could not remove uncommitted photo', removed.error)
      uploadedPath = null
      return UPLOAD_ERR
    }
    uploadedPath = null
    try {
      await input.refresh()
    } catch (refreshErr) {
      logFailure('Could not refresh photos after upload', refreshErr)
      input.notify(PHOTOS_ERR)
    }
    if (previousPath && previousPath !== path) {
      try {
        const removed = await input.removeFile(previousPath)
        if (removed.error) {
          logFailure('Could not remove the previous photo', removed.error)
          input.notify(OLD_FILE_ERR)
        }
      } catch (removeErr) {
        logFailure('Could not remove the previous photo', removeErr)
        input.notify(OLD_FILE_ERR)
      }
    }
    return null
  } catch (e) {
    logFailure('Photo upload failed', e)
    if (uploadedPath) {
      try {
        const removed = await input.removeFile(uploadedPath)
        if (removed.error) logFailure('Could not remove uncommitted photo', removed.error)
      } catch (cleanupErr) {
        logFailure('Could not remove uncommitted photo', cleanupErr)
      }
    }
    return UPLOAD_ERR
  }
}

type DeleteTeamPhotoInput = {
  submissionId: string
  photoPath: string | null
  deleteRow: () => Promise<{ error: unknown; deleted: boolean }>
  removeFile: (path: string) => Promise<StorageResult>
  refresh: () => Promise<void>
  notify: (message: string) => void
}

/** Deletes the submission row first, then the stored file. */
export async function deleteTeamPhoto(input: DeleteTeamPhotoInput): Promise<string | null> {
  try {
    const deleted = await input.deleteRow()
    if (deleted.error) {
      logFailure('Photo delete failed', deleted.error)
      return DELETE_ERR
    }
    if (!deleted.deleted) {
      logFailure('Photo delete removed no rows', input.submissionId)
      return DELETE_ERR
    }
    let storageWarning: string | null = null
    if (input.photoPath) {
      try {
        const removed = await input.removeFile(input.photoPath)
        if (removed.error) {
          logFailure('Could not remove stored photo', removed.error)
          storageWarning = STORED_FILE_ERR
        }
      } catch (removeErr) {
        logFailure('Could not remove stored photo', removeErr)
        storageWarning = STORED_FILE_ERR
      }
    }
    try {
      await input.refresh()
    } catch (refreshErr) {
      logFailure('Could not refresh photos after delete', refreshErr)
      input.notify(PHOTOS_ERR)
    }
    return storageWarning
  } catch (e) {
    logFailure('Photo delete failed', e)
    return DELETE_ERR
  }
}

export function useHunt() {
  const [screen, setScreen] = useState<Screen>('loading')
  const [me, setMe] = useState<PlayerWithTeam | null>(null)
  const [judgeId, setJudgeId] = useState<string | null>(null)
  const [items, setItems] = useState<Item[]>([])
  const [subs, setSubs] = useState<SubmissionWithRefs[]>([])
  const [busy, setBusy] = useState<Record<string, 'upload' | 'delete'>>({})
  const [err, setErr] = useState('')
  const started = useRef(false)

  const loadSubs = useCallback(async (): Promise<string | null> => {
    const { data, error } = await sb
      .from('submissions')
      .select('*, teams(team_name), players(player_name)')
      .order('created_at', { ascending: false })
    if (error) {
      setErr(PHOTOS_ERR)
      return PHOTOS_ERR
    }
    setSubs(data ?? [])
    setErr((prev) => (prev === PHOTOS_ERR ? '' : prev))
    return null
  }, [])

  const loadMe = useCallback(async () => {
    const { data: { session } } = await sb.auth.getSession()
    const uid = session?.user.id
    if (!uid) {
      setMe(null)
      setJudgeId(null)
      setErr('Sign-in did not finish. Refresh and try again.')
      setScreen('join')
      return { player: null, judgeId: null, error: 'Sign-in did not finish. Refresh and try again.' }
    }
    const [p, j] = await Promise.all([
      sb.from('players').select('player_id, player_name, fk_team_id').eq('player_id', uid).maybeSingle(),
      sb.from('judges').select('judge_id').eq('judge_id', uid).maybeSingle(),
    ])
    if (p.error) {
      setMe(null)
      setJudgeId(null)
      setErr('Couldn’t load your profile. Refresh and try again.')
      setScreen('join')
      return { player: null, judgeId: null, error: 'Couldn’t load your profile. Refresh and try again.' }
    }
    const row = p.data
    let teams: TeamRef | null = null
    let teamError = false
    if (row?.fk_team_id) {
      const team = await sb.from('teams').select('team_id, team_name').eq('team_id', row.fk_team_id).maybeSingle()
      if (team.error) teamError = true
      else if (team.data) teams = team.data
    }
    const player = row ? { ...row, teams } : null
    const judgeError = !!j.error
    const jid = judgeError ? null : (j.data?.judge_id ?? null)
    setMe(player)
    setJudgeId(jid)
    const inGame = !!player?.fk_team_id || !!jid
    const subsError = inGame ? await loadSubs() : null
    if (!subsError && teamError) setErr('Couldn’t load your team name. Refresh and try again.')
    else if (!subsError && judgeError) setErr('Couldn’t verify judge access. Refresh and try again.')
    setScreen(inGame ? 'app' : 'join')
    return { player, judgeId: jid, error: null }
  }, [loadSubs])

  // Start once: anonymous sign-in, then load items and who I am
  useEffect(() => {
    if (started.current) return
    started.current = true
    ;(async () => {
      try {
        const signInError = await ensureSession()
        if (signInError) { setErr(signInError); setScreen('error'); return }
        const { data, error } = await sb.from('items').select('*').order('sort_by')
        if (error) {
          setErr('Couldn’t load the hunt. Refresh and try again.')
          setScreen('error')
          return
        }
        setItems(data ?? [])
        await loadMe()
      } catch {
        setErr('Refresh and try again.')
        setScreen('error')
      }
    })()
  }, [loadMe])

  // Live updates while the app screen is showing
  useEffect(() => {
    if (screen !== 'app') return
    let t: number | undefined
    const refresh = () => { window.clearTimeout(t); t = window.setTimeout(loadSubs, 300) }
    const ch = sb.channel('subs').on('postgres_changes', { event: '*', schema: 'public', table: 'submissions' }, refresh).subscribe()
    const onVisible = () => { if (!document.hidden) refresh() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearTimeout(t)
      sb.removeChannel(ch)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [screen, loadSubs])

  const join = async (playerName: string, teamCode: string) => {
    const name = playerName.trim()
    const code = teamCode.trim()
    if (!name || !code) return setErr('Enter your name and team code.')
    try {
      const signInError = await ensureSession()
      if (signInError) return setErr(signInError)
      const { error } = await sb.rpc('join_team', { p_player_name: name, p_code: code })
      if (error) return setErr('Couldn’t join that team. Check the code and try again.')
      setErr('')
      const meNow = await loadMe()
      if (meNow.error || meNow.player?.fk_team_id || meNow.judgeId) return
      setErr('The team code was accepted, but your team did not load. Try again.')
    } catch {
      setErr('Couldn’t join that team. Check the code and try again.')
    }
  }

  /** Signs out so this browser can join a different team. Returns an error message, or null. */
  const leave = async (): Promise<string | null> => {
    const { error } = await sb.auth.signOut()
    if (error) return 'Couldn’t sign out. Try again.'
    setMe(null)
    setJudgeId(null)
    setSubs([])
    setErr('')
    const { error: signInError } = await sb.auth.signInAnonymously()
    setScreen('join')
    return signInError ? SIGN_IN_ERR : null
  }

  const judgeLogin = async (pin: string) => {
    if (!pin) return setErr('Enter the judge PIN.')
    try {
      const signInError = await ensureSession()
      if (signInError) return setErr(signInError)
      const { data, error } = await sb.rpc('judge_login', { p_pin: pin })
      if (error) return setErr('Couldn’t sign in as a judge. Try again.')
      if (!data) return setErr('Wrong judge PIN')
      setErr('')
      await loadMe()
    } catch {
      setErr('Couldn’t sign in as a judge. Try again.')
    }
  }

  /** Returns an error message, or null on success. */
  const upload = async (item: Item, file: File): Promise<string | null> => {
    const teamId = me?.fk_team_id
    if (!me || !teamId) return 'Join a team first'
    const sizeError = photoSizeError(file.size)
    if (sizeError) return sizeError
    return withItemBusy(setBusy, item.item_id, 'upload', () => saveTeamPhoto({
      file,
      itemId: item.item_id,
      teamId,
      playerId: me.player_id,
      lookup: async () => {
        const existing = await sb
          .from('submissions')
          .select('photo_path')
          .eq('fk_item_id', item.item_id)
          .eq('fk_team_id', teamId)
          .maybeSingle()
        return { error: existing.error, photoPath: existing.data?.photo_path ?? null }
      },
      uploadNew: async (path, blob) => {
        const up = await sb.storage.from('photos').upload(path, blob, { contentType: 'image/jpeg' })
        return { error: up.error }
      },
      saveRow: async (row) => {
        const { error } = await sb.from('submissions').upsert(row, { onConflict: 'fk_item_id,fk_team_id' })
        return { error }
      },
      removeFile: async (path) => {
        const removed = await sb.storage.from('photos').remove([path])
        return { error: removed.error }
      },
      refresh: async () => { await loadSubs() },
      notify: setErr,
    }))
  }

  /** Removes this team's photo without uploading a replacement. */
  const removePhoto = async (s: SubmissionWithRefs): Promise<string | null> => {
    const teamId = me?.fk_team_id
    if (!me || !teamId) return 'Join a team first'
    if (s.fk_team_id !== teamId) return 'That photo belongs to another team'
    const run = () => deleteTeamPhoto({
      submissionId: s.submission_id,
      photoPath: s.photo_path,
      deleteRow: async () => {
        const { data, error } = await sb.from('submissions').delete().eq('submission_id', s.submission_id).select('submission_id')
        return { error, deleted: !!data?.length }
      },
      removeFile: async (path) => {
        const removed = await sb.storage.from('photos').remove([path])
        return { error: removed.error }
      },
      refresh: async () => { await loadSubs() },
      notify: setErr,
    })
    const itemId = s.fk_item_id
    if (!itemId) return run()
    return withItemBusy(setBusy, itemId, 'delete', run)
  }

  /** Judges only. Returns an error message, or null on success. */
  const review = async (s: SubmissionWithRefs, status: SubmissionStatus): Promise<string | null> => {
    if (!judgeId) return 'Judges only'
    const { error } = await sb
      .from('submissions')
      .update({ submission_status: status, fk_last_judge_id: judgeId, last_modified: new Date().toISOString() })
      .eq('submission_id', s.submission_id)
    if (error) return 'Couldn’t update that photo'
    await loadSubs()
    return null
  }

  return { screen, me, judge: judgeId !== null, items, subs, busy, err, setErr, join, leave, judgeLogin, upload, removePhoto, review }
}