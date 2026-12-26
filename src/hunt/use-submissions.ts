import { useCallback, useRef, useState } from 'react'
import { SUBMISSIONS_CLOSED } from '../hunt-clock'
import { sb } from '../supabase'
import {
  ITEM_TYPE,
  MAX_REJECTION_REASON_LENGTH,
  STATUS,
  allowsCheckoff,
  allowsPhoto,
  allowsVideo,
  type Item,
  type ItemType,
  type MediaKind,
  type SubmissionWithRefs,
} from '../types'
import type { HuntSession, ReviewStatus } from './api'
import {
  claimAction,
  createLoadGate,
  JUDGES_ONLY,
  SUBMISSIONS_ERR,
  type SetError,
} from './requests'
import {
  checkOffTeamItem,
  PHOTO_ACCEPTED,
  photoSizeError,
  saveTeamPhoto,
  saveTeamVideo,
  type UploadKind,
  type UploadTarget,
  videoSizeError,
  videoTypeError,
} from './save-submission'
import { deleteTeamPhoto, reviewSubmission } from './submission-conflicts'
import type { Capture } from './upload-drafts'
import { useUploadDrafts } from './use-upload-drafts'

export const ITEM_NEEDS_FILE = 'That item needs a photo or video.'
export const ITEM_NEEDS_CHECKOFF =
  'That item is completed in person, not with a file.'
export const ITEM_NEEDS_PHOTO = 'That item needs a photo.'
export const ITEM_NEEDS_VIDEO = 'That item needs a video.'

export type BusyKind = MediaKind | 'delete'
type BusyItems = Record<string, BusyKind>
type SetBusy = (update: (b: BusyItems) => BusyItems) => void

type SubmissionOptions = {
  session: HuntSession | null
  signal?: AbortSignal
  items: Item[]
  photosOpen: boolean
  startedAt: string | null
  checkRun?: (signal?: AbortSignal) => Promise<string | null>
  setErr: SetError
}

type SubmissionWrites = Pick<UploadTarget, 'signal' | 'refresh' | 'notify'>

export function useSubmissions(options: SubmissionOptions) {
  const { session, signal, setErr } = options
  const { subs, loadSubs, clearList } = useSubmissionList(setErr)
  const writes = {
    signal,
    async refresh() { if (!signal?.aborted) await loadSubs() },
    notify(message: string) { if (!signal?.aborted) setErr(message) },
  }
  const { playerActions, clearBusy } = usePlayerSubmissions(options, subs, writes)
  const { reviewing, review, clearReview } = useSubmissionReview(
    session?.role === 'judge' ? session.judgeId : null, writes,
  )

  const clearSubs = () => {
    clearList()
    clearReview()
    clearBusy()
  }

  return {
    rows: subs ?? [],
    playerActions,
    judgeActions: { reviewing, review },
    loadSubs,
    clearSubs,
  }
}

function useSubmissionList(setErr: SetError) {
  const [subs, setSubs] = useState<SubmissionWithRefs[] | null>(null)
  const loads = useRef(createLoadGate())

  const loadSubs = useCallback(async (): Promise<string | null> => {
    const gen = loads.current.start()
    try {
      const { data, error } = await sb
        .from('submissions')
        .select('*, teams(team_name), players(player_name)')
        .order('created_at', { ascending: false })
      if (error) throw error
      if (!loads.current.isCurrent(gen)) return null
      setSubs(data)
      setErr(prev => prev === SUBMISSIONS_ERR ? '' : prev)
      return null
    } catch {
      if (!loads.current.isCurrent(gen)) return null
      setErr(SUBMISSIONS_ERR)
      return SUBMISSIONS_ERR
    }
  }, [setErr])

  const clearList = () => {
    loads.current.start()
    setSubs(null)
  }

  return { subs, loadSubs, clearList }
}

function usePlayerSubmissions(
  options: SubmissionOptions,
  subs: SubmissionWithRefs[] | null,
  writes: SubmissionWrites,
) {
  const { session, photosOpen } = options
  const player = session?.role === 'player' ? session.player : null
  const teamId = player?.fk_team_id
  const [busy, setBusy] = useState<BusyItems>({})
  const busyIds = useRef(new Set<string>())

  const clearBusy = () => {
    busyIds.current = new Set()
    setBusy({})
  }

  const updateBusy: SetBusy = update => {
    if (!writes.signal?.aborted) setBusy(update)
  }

  const validate = (item: Item, kind: MediaKind, file?: File) => {
    if (!teamId || writes.signal?.aborted) return 'Join a team first'
    if (!photosOpen) return SUBMISSIONS_CLOSED
    const typeError = itemTypeError(item.item_type, kind)
    if (typeError) return typeError
    const current = subs?.find(
      (s) => s.fk_item_id === item.item_id && s.fk_team_id === teamId,
    )
    if (current?.submission_status === STATUS.accepted) return PHOTO_ACCEPTED
    if (busyIds.current.has(item.item_id)) return ITEM_BUSY
    if (!file) return null
    return kind === 'photo' ? photoSizeError(file.size)
      : videoSizeError(file.size) ?? videoTypeError(file.type)
  }

  const { capture, drafts } = useUploadDrafts({
    ...options, player, subs, validate,
    withBusy: ({ itemId, kind }, run) => withItemBusy(updateBusy, busyIds.current, itemId, kind, run),
    send: (draft, retry, canUpload) => uploadCapture(draft, writes, retry, canUpload),
  })

  const checkOff = async (item: Item, expectedRevision?: string) => {
    const blocked = validate(item, 'checkoff')
    if (blocked || !teamId) return blocked
    const target = submissionTarget(item.item_id, teamId, writes, expectedRevision)
    return withItemBusy(updateBusy, busyIds.current, item.item_id, 'checkoff', () => checkOffTeamItem(target))
  }

  const remove = async (s: SubmissionWithRefs) => {
    if (!teamId || writes.signal?.aborted) return 'Join a team first'
    if (!photosOpen) return SUBMISSIONS_CLOSED
    if (s.submission_status === STATUS.accepted) return PHOTO_ACCEPTED
    if (s.fk_team_id !== teamId) {
      return 'That submission belongs to another team'
    }
    const run = () => removeSubmission(s, writes)
    return withItemBusy(
      updateBusy, busyIds.current, s.fk_item_id, 'delete', run,
    )
  }

  return {
    clearBusy,
    playerActions: {
      busy,
      drafts,
      uploadPhoto: (item: Item, file: File, expectedRevision?: string) =>
        capture(item, 'photo', file, expectedRevision),
      uploadVideo: (item: Item, file: File, expectedRevision?: string) =>
        capture(item, 'video', file, expectedRevision),
      checkOff,
      remove,
    },
  }
}

function useSubmissionReview(
  judgeId: string | null,
  { signal, refresh }: SubmissionWrites,
) {
  const [reviewingId, setReviewingId] = useState<string | null>(null)
  const reviewLock = useRef(new Set<string>())
  const clearReview = () => {
    setReviewingId(null)
    reviewLock.current.clear()
  }

  const review = async (s: SubmissionWithRefs, status: ReviewStatus, reason?: string) => {
    if (!judgeId || signal?.aborted) return JUDGES_ONLY
    const nextReason = status === STATUS.rejected ? reason?.trim() || null : null
    if (nextReason && [...nextReason].length > MAX_REJECTION_REASON_LENGTH) {
      return `Use ${MAX_REJECTION_REASON_LENGTH} characters or fewer for the rejection reason.`
    }
    const id = s.submission_id
    if (!claimAction(reviewLock.current, id)) return null
    setReviewingId(id)
    try {
      return await reviewSubmission({
        signal,
        judgeId,
        submission: s,
        nextStatus: status,
        nextReason,
        update: () => updateReview(s, status, nextReason),
        readCurrent: async () => {
          const { data, error } = await sb
            .from('submissions')
            .select('media_path, submission_status, rejection_reason, fk_last_judge_id, revision')
            .eq('submission_id', id)
            .maybeSingle()
          return { error, row: data }
        },
        refresh,
      })
    } finally {
      if (!signal?.aborted) {
        reviewLock.current.delete(id)
        setReviewingId(current => current === id ? null : current)
      }
    }
  }

  return { reviewing: reviewingId !== null, review, clearReview }
}

async function updateReview(s: SubmissionWithRefs, status: ReviewStatus, reason: string | null) {
  const fields = status === STATUS.rejected
    ? { submission_status: status, rejection_reason: reason }
    : { submission_status: status }
  const matchStatus = sb.from('submissions')
    .update(fields)
    .eq('submission_id', s.submission_id)
    .eq('revision', s.revision)
    .eq('submission_status', s.submission_status)
  const matchPath = s.media_path === null
    ? matchStatus.is('media_path', null)
    : matchStatus.eq('media_path', s.media_path)
  const { data, error } = await matchPath.select('submission_id')
  return { error, updated: !error && data.length > 0 }
}

function itemTypeError(type: ItemType, kind: MediaKind): string | null {
  if (kind === 'photo' && !allowsPhoto(type)) {
    return type === ITEM_TYPE.irl ? ITEM_NEEDS_CHECKOFF : ITEM_NEEDS_VIDEO
  }
  if (kind === 'video' && !allowsVideo(type)) {
    return type === ITEM_TYPE.irl ? ITEM_NEEDS_CHECKOFF : ITEM_NEEDS_PHOTO
  }
  if (kind === 'checkoff' && !allowsCheckoff(type)) return ITEM_NEEDS_FILE
  return null
}

const ITEM_BUSY = 'This item is already being updated.'

/** The ref guards against a second click before React renders the busy flag. */
export async function withItemBusy(
  setBusy: SetBusy,
  inFlight: Set<string>,
  itemId: string,
  kind: BusyKind,
  run: () => Promise<string | null>,
): Promise<string | null> {
  if (inFlight.has(itemId)) return ITEM_BUSY
  inFlight.add(itemId)
  setBusy(b => ({ ...b, [itemId]: kind }))
  try {
    return await run()
  } finally {
    inFlight.delete(itemId)
    setBusy(b => {
      const next = { ...b }
      delete next[itemId]
      return next
    })
  }
}

function uploadCapture(
  { itemId, teamId, kind, file, expectedRevision, startedAt, path }: Capture,
  writes: SubmissionWrites,
  retry: boolean,
  canUpload: () => boolean,
) {
  const target: UploadTarget = {
    ...submissionTarget(itemId, teamId, writes, expectedRevision, startedAt),
    intendedPath: path,
    canUpload,
    async uploadNew(kind, _extension, body) {
      const bucket = sb.storage.from(`${kind}s`)
      const contentType = kind === 'photo' ? 'image/jpeg' : body.type
      if (retry) {
        const stored = await fetch(bucket.getPublicUrl(path).data.publicUrl, {
          method: 'HEAD', cache: 'no-store', credentials: 'omit', redirect: 'error',
          signal: writes.signal,
        })
        if (matchesStoredMedia(stored, contentType, kind === 'video' ? file.size : null)) {
          return { error: null, path, reused: true }
        }
        if (stored.status !== 400 && stored.status !== 404) {
          throw Error(`Could not verify stored media (HTTP ${stored.status})`)
        }
        if (!canUpload()) return { error: Error(SUBMISSIONS_CLOSED), path }
      }
      const { error } = await bucket.upload(path, body, { contentType })
      return { error, path }
    },
  }
  return kind === 'photo' ? saveTeamPhoto(target, file) : saveTeamVideo(target, file)
}

function matchesStoredMedia(stored: Response, contentType: string, expectedSize: number | null) {
  if (stored.status !== 200 || stored.headers.has('content-range')) return false
  const type = stored.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  const length = stored.headers.get('content-length')
  if (type !== contentType || !length || !/^\d+$/.test(length)) return false
  const bytes = Number(length)
  return Number.isSafeInteger(bytes) && bytes > 0 && (expectedSize === null || bytes === expectedSize)
}

function submissionTarget(
  itemId: string,
  teamId: string,
  writes: SubmissionWrites,
  expectedRevision?: string,
  startedAt?: string | null,
): Omit<UploadTarget, 'uploadNew'> {
  const args = {
    p_item_id: itemId,
    ...(expectedRevision === undefined
      ? {} : { p_expected_revision: expectedRevision }),
  }
  return {
    expectedRevision,
    async lookup() {
      const { data, error } = await sb
        .from('submissions')
        .select('kind, media_path, submission_status, revision')
        .eq('fk_item_id', itemId)
        .eq('fk_team_id', teamId)
        .maybeSingle()
      return { error, current: data }
    },
    async saveRow(entry) {
      const request = entry.kind === 'checkoff'
        ? sb.rpc('check_off_team_item', args)
        : startedAt && sb.rpc('replace_team_photo', {
            ...args,
            p_media_path: entry.path,
            p_kind: entry.kind,
            p_expected_started_at: startedAt,
          })
      if (!request) return { error: Error(SUBMISSIONS_CLOSED) }
      const { data, error } = await request
      const old = data?.[0]
      const previous = old && {
        kind: old.previous_kind, media_path: old.previous_path,
      }
      return { error, previous }
    },
    removeFile: (path, kind) => removeStoredPath(path, kind, writes.signal),
    ...writes,
  }
}

function removeSubmission(s: SubmissionWithRefs, writes: SubmissionWrites) {
  return deleteTeamPhoto({
    submission: s,
    deleteRow: async () => {
      const matchId = sb.from('submissions').delete()
        .eq('submission_id', s.submission_id)
        .eq('revision', s.revision)
      const matchPath = s.media_path === null
        ? matchId.is('media_path', null)
        : matchId.eq('media_path', s.media_path)
      const { data, error } = await matchPath.select('submission_id')
      return { error, deleted: !error && data.length > 0 }
    },
    readCurrent: async () => {
      const { data, error } = await sb
        .from('submissions')
        .select('media_path, revision')
        .eq('submission_id', s.submission_id)
        .maybeSingle()
      return { error, row: data }
    },
    removeFile: (path, kind) => removeStoredPath(path, kind, writes.signal),
    ...writes,
  })
}

async function removeStoredPath(path: string, kind: UploadKind, signal?: AbortSignal) {
  const bucket = sb.storage.from(`${kind}s`)
  try {
    const result = await bucket.remove([path])
    if (result.error) throw result.error
    return result
  } catch (error) {
    if (signal?.aborted || !transientRemovalError(error)) throw error
    return bucket.remove([path])
  }
}

function transientRemovalError(error: unknown) {
  if (!error || typeof error !== 'object') return false
  const status = ('status' in error ? error.status : null)
    ?? ('statusCode' in error ? error.statusCode : null)
  if (status != null) return [502, 503, 504].includes(Number(status))
  const cause = 'originalError' in error ? error.originalError : error
  return cause instanceof TypeError
    || (cause instanceof DOMException && ['NetworkError', 'TimeoutError'].includes(cause.name))
}
