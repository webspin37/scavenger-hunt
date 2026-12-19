import { useCallback, useEffect, useRef, useState } from 'react'
import {
  durationFieldError,
  describeClock,
  huntTimingMessage,
  submissionsClosedMessage,
  SUBMISSIONS_CLOSED,
} from './hunt-clock'
import type { HuntClockView, HuntDurations } from './hunt-clock'
import { sb } from './supabase'
import { ITEM_TYPE, STATUS, allowsCheckoff, allowsPhoto, allowsVideo, mediaKind } from './types'
import type { IrlReceipt, Item, ItemType, PlayerWithTeam, Screen, SubmissionStatus, SubmissionWithRefs, TeamRef } from './types'

export const MAX_PHOTO_BYTES = 15 * 1024 * 1024
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024
export const VIDEO_MIME_TYPES = ['video/mp4', 'video/webm', 'video/quicktime'] as const
const SIGN_IN_ERR = 'Couldn’t sign in. Refresh and try again.'
const PHOTOS_ERR = 'Couldn’t load photos. Check your connection and try again.'

const UPLOAD_ERR = 'Couldn’t save that photo. Try again.'
const VIDEO_UPLOAD_ERR = 'Couldn’t save that video. Try again.'
const CHECKOFF_ERR = 'Couldn’t mark that item complete. Try again.'
const DELETE_ERR = 'Couldn’t delete that photo. Try again.'
const REVIEW_ERR = 'Couldn’t update that photo'
const LOOKUP_ERR = 'Couldn’t check the current photo, so it was left unchanged. Try again.'
const UNREADABLE_PHOTO = 'That file isn’t a photo this phone can read'
const UNREADABLE_VIDEO = 'That file isn’t a video this phone can use'
const OLD_FILE_ERR = 'Your new photo is saved, but the previous file could not be removed.'
const STORED_FILE_ERR = 'The photo was removed from the hunt, but the file is still stored.'
export const JUDGES_ONLY = 'Judges only'
export const IRL_USE_RECEIVE = 'IRL items are received on the Receive tab.'
export const RECEIVE_ERR = 'Couldn’t record that receipt. Try again.'
export const ALREADY_RECEIVED = 'Another judge already received that item.'
export const SOME_ALREADY_RECEIVED = 'Some items were already received. Points were awarded once.'
export const NOTHING_RECEIVED = 'Nothing was received.'
export const UNRECEIVE_ERR = 'Couldn’t unreceive that item. Try again.'
export const RECEIPTS_ERR = 'Couldn’t load IRL receipts. Check your connection and try again.'
export const RECEIPTS_UNAVAILABLE = 'IRL receiving is not available until the database update is applied.'
export const PERMISSION_ERR = 'You no longer have permission to perform this action.'
export const CONFLICT_ACCEPTED = 'Another judge already accepted this photo.'
export const CONFLICT_REJECTED = 'Another judge already rejected this photo.'
export const CONFLICT_REPLACED = 'This photo was replaced by another user.'
export const CONFLICT_DELETED = 'This photo was already deleted.'
export const CONFLICT_CHANGED = 'Someone else changed this record. The latest information has been loaded.'
export const CONNECTION_UNSURE = 'Your request may have succeeded, but the connection was interrupted. Please refresh to verify.'
export const TIMING_CONFLICT = 'Another judge changed the timing. The latest minutes are shown.'
export const HUNT_ALREADY_STARTED = 'The hunt has already started.'
const CLOCK_LOAD_ERR = 'Couldn’t load the hunt clock. Refresh and try again.'
const CLOCK_SAVE_ERR = 'Couldn’t save the hunt timing. Try again.'
const CLOCK_RESET_ERR = 'Couldn’t reset the hunt clock. Try again.'
export const HUNT_ALREADY_STOPPED = 'The hunt clock is already stopped.'
export const HUNT_ALREADY_PAUSED = 'The hunt is already paused.'
export const HUNT_NOT_PAUSED = 'The hunt is not paused.'
export const PHOTO_ACCEPTED = 'That photo was already accepted.'
export const ITEM_NEEDS_FILE = 'That item needs a photo or video.'
export const ITEM_NEEDS_CHECKOFF = 'That item is completed in person, not with a file.'
export const ITEM_NEEDS_PHOTO = 'That item needs a photo.'
export const ITEM_NEEDS_VIDEO = 'That item needs a video.'
const CLOCK_PAUSE_ERR = 'Couldn’t pause the hunt. Try again.'
const CLOCK_RESUME_ERR = 'Couldn’t resume the hunt. Try again.'

type StoredClock = {
  strategyMinutes: number
  activeMinutes: number
  graceMinutes: number
  startedAt: string | null
  pausedAt: string | null
  pausedMs: number
}

type PhotoSnapshot = {
  photo_path: string | null
  submission_status: SubmissionStatus | null
}

/** A load applies only when no later load has started. */
export function createLoadGate() {
  let latest = 0
  return {
    start() {
      latest += 1
      return latest
    },
    isCurrent(gen: number) {
      return gen === latest
    },
  }
}

/** True when the failure may mean the write reached the database. Postgres and PostgREST codes are definite. */
export function isUncertainFailure(error: unknown): boolean {
  if (error == null || typeof error !== 'object' || !('code' in error)) return true
  const code = (error as { code: unknown }).code
  if (code == null || code === '') return true
  const text = String(code)
  if (/^[0-9A-Z]{5}$/.test(text)) return false
  if (text.startsWith('PGRST')) return false
  return true
}

function isPermissionFailure(error: unknown): boolean {
  if (error == null || typeof error !== 'object' || !('code' in error)) return false
  const code = String((error as { code: unknown }).code ?? '')
  return code === '42501' || code === 'PGRST301'
}

/** While one review is in flight, another click in this browser does not start a second request. */
export function claimAction(inflight: Set<string>, id: string): boolean {
  if (inflight.size > 0) return false
  inflight.add(id)
  return true
}

export function reviewConflictMessage(current: PhotoSnapshot | null, expectedPath: string | null): string {
  if (!current) return CONFLICT_DELETED
  if (current.photo_path !== expectedPath) return CONFLICT_REPLACED
  if (current.submission_status === STATUS.accepted) return CONFLICT_ACCEPTED
  if (current.submission_status === STATUS.rejected) return CONFLICT_REJECTED
  return CONFLICT_CHANGED
}

export function deleteConflictMessage(current: { photo_path: string | null } | null, expectedPath: string | null): string {
  if (!current) return CONFLICT_DELETED
  if (current.photo_path !== expectedPath) return CONFLICT_REPLACED
  return DELETE_ERR
}

const logFailure = (what: string, detail: unknown) => {
  console.error(what, detail)
}

const TOO_LARGE = 'That photo is too large. Choose one under 15 MB.'
const VIDEO_TOO_LARGE = 'That video is too large. Choose one under 50 MB.'

/** Returns the user-facing message when a file is over the photo limit, or null. */
export function photoSizeError(bytes: number): string | null {
  return bytes > MAX_PHOTO_BYTES ? TOO_LARGE : null
}

/** Returns the user-facing message when a file is over the video limit, or null. */
export function videoSizeError(bytes: number): string | null {
  return bytes > MAX_VIDEO_BYTES ? VIDEO_TOO_LARGE : null
}

export function videoTypeError(mime: string): string | null {
  return (VIDEO_MIME_TYPES as readonly string[]).includes(mime) ? null : UNREADABLE_VIDEO
}

export function videoExtension(file: File): string | null {
  if (file.type === 'video/mp4') return 'mp4'
  if (file.type === 'video/webm') return 'webm'
  if (file.type === 'video/quicktime') return 'mov'
  const name = file.name.toLowerCase()
  if (name.endsWith('.mp4')) return 'mp4'
  if (name.endsWith('.webm')) return 'webm'
  if (name.endsWith('.mov')) return 'mov'
  return null
}

export function storageBucketForPath(path: string): 'photos' | 'videos' {
  return mediaKind(path) === 'video' ? 'videos' : 'photos'
}

type StorageResult = { error: unknown }
export type BusyKind = 'upload' | 'delete' | 'checkoff'
type SetBusy = (update: (b: Record<string, BusyKind>) => Record<string, BusyKind>) => void

/** Sets the item busy flag for the duration of run, including when run throws. */
export async function withItemBusy<T>(
  setBusy: SetBusy,
  itemId: string,
  kind: BusyKind,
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
  }) => Promise<{ error: unknown; previousPath?: string | null }>
  removeFile: (path: string) => Promise<StorageResult>
  refresh: () => Promise<void>
  notify: (message: string) => void
}

async function finishSavedPhoto(
  input: SaveTeamPhotoInput,
  path: string,
  previousPath: string | null,
): Promise<string | null> {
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
}

/**
 * Deletes a new file only after a lookup shows the submission does not point at it.
 * A failed lookup leaves the file in place. A lost response does not delete the
 * previous file, because only the database function knows which path it replaced.
 */
async function settleUpload(
  input: SaveTeamPhotoInput,
  uploadedPath: string,
  uncertain: boolean,
): Promise<string | null> {
  let check: { error: unknown; photoPath: string | null }
  try {
    check = await input.lookup()
  } catch (lookupErr) {
    logFailure('Could not check whether the photo was saved', lookupErr)
    return uncertain ? CONNECTION_UNSURE : UPLOAD_ERR
  }
  if (check.error) {
    logFailure('Could not check whether the photo was saved', check.error)
    return uncertain ? CONNECTION_UNSURE : UPLOAD_ERR
  }
  if (check.photoPath === uploadedPath) return finishSavedPhoto(input, uploadedPath, null)
  try {
    const removed = await input.removeFile(uploadedPath)
    if (removed.error) logFailure('Could not remove uncommitted photo', removed.error)
  } catch (cleanupErr) {
    logFailure('Could not remove uncommitted photo', cleanupErr)
  }
  return UPLOAD_ERR
}

/** Uploads a team photo. Deletes the previous file only after the database names it. */
export async function saveTeamPhoto(input: SaveTeamPhotoInput): Promise<string | null> {
  let uploadedPath: string | null = null
  try {
    const existing = await input.lookup()
    if (existing.error) {
      logFailure('Could not look up the current photo', existing.error)
      const message = String((existing.error as { message?: unknown }).message ?? '')
      if (message.includes(PHOTO_ACCEPTED)) return PHOTO_ACCEPTED
      return LOOKUP_ERR
    }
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
      const settled = await settleUpload(input, path, isUncertainFailure(saved.error))
      if (settled == null) return null
      return submissionsClosedMessage(saved.error) ?? settled
    }
    return finishSavedPhoto(input, path, saved.previousPath ?? null)
  } catch (e) {
    logFailure('Photo upload failed', e)
    if (!uploadedPath) return submissionsClosedMessage(e) ?? UPLOAD_ERR
    const settled = await settleUpload(input, uploadedPath, true)
    if (settled == null) return null
    return submissionsClosedMessage(e) ?? settled
  }
}

type SaveTeamVideoInput = {
  file: File
  itemId: string
  teamId: string
  playerId: string
  lookup: () => Promise<{ error: unknown; photoPath: string | null }>
  uploadNew: (path: string, file: File) => Promise<StorageResult>
  saveRow: (row: {
    fk_item_id: string
    fk_team_id: string
    fk_player_id: string
    fk_last_judge_id: null
    photo_path: string
    submission_status: typeof STATUS.submitted
    last_modified: string
  }) => Promise<{ error: unknown; previousPath?: string | null }>
  removeFile: (path: string) => Promise<StorageResult>
  refresh: () => Promise<void>
  notify: (message: string) => void
}

async function finishSavedVideo(
  input: SaveTeamVideoInput,
  path: string,
  previousPath: string | null,
): Promise<string | null> {
  try {
    await input.refresh()
  } catch (refreshErr) {
    logFailure('Could not refresh photos after video upload', refreshErr)
    input.notify(PHOTOS_ERR)
  }
  if (previousPath && previousPath !== path) {
    try {
      const removed = await input.removeFile(previousPath)
      if (removed.error) {
        logFailure('Could not remove the previous file', removed.error)
        input.notify(OLD_FILE_ERR)
      }
    } catch (removeErr) {
      logFailure('Could not remove the previous file', removeErr)
      input.notify(OLD_FILE_ERR)
    }
  }
  return null
}

async function settleVideoUpload(
  input: SaveTeamVideoInput,
  uploadedPath: string,
  uncertain: boolean,
): Promise<string | null> {
  let check: { error: unknown; photoPath: string | null }
  try {
    check = await input.lookup()
  } catch (lookupErr) {
    logFailure('Could not check whether the video was saved', lookupErr)
    return uncertain ? CONNECTION_UNSURE : VIDEO_UPLOAD_ERR
  }
  if (check.error) {
    logFailure('Could not check whether the video was saved', check.error)
    return uncertain ? CONNECTION_UNSURE : VIDEO_UPLOAD_ERR
  }
  if (check.photoPath === uploadedPath) return finishSavedVideo(input, uploadedPath, null)
  try {
    const removed = await input.removeFile(uploadedPath)
    if (removed.error) logFailure('Could not remove uncommitted video', removed.error)
  } catch (cleanupErr) {
    logFailure('Could not remove uncommitted video', cleanupErr)
  }
  return VIDEO_UPLOAD_ERR
}

/** Uploads a team video. No shrink. Deletes the previous file only after the database names it. */
export async function saveTeamVideo(input: SaveTeamVideoInput): Promise<string | null> {
  let uploadedPath: string | null = null
  try {
    const typeError = videoTypeError(input.file.type)
    if (typeError) return typeError
    const ext = videoExtension(input.file)
    if (!ext) return UNREADABLE_VIDEO
    const existing = await input.lookup()
    if (existing.error) {
      logFailure('Could not look up the current submission', existing.error)
      const message = String((existing.error as { message?: unknown }).message ?? '')
      if (message.includes(PHOTO_ACCEPTED)) return PHOTO_ACCEPTED
      return LOOKUP_ERR
    }
    const path = `${input.teamId}/${input.itemId}-${Date.now()}.${ext}`
    const up = await input.uploadNew(path, input.file)
    if (up.error) {
      logFailure('Video storage upload failed', up.error)
      return VIDEO_UPLOAD_ERR
    }
    uploadedPath = path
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
      logFailure('Video record update failed', saved.error)
      const settled = await settleVideoUpload(input, path, isUncertainFailure(saved.error))
      if (settled == null) return null
      return submissionsClosedMessage(saved.error) ?? settled
    }
    return finishSavedVideo(input, path, saved.previousPath ?? null)
  } catch (e) {
    logFailure('Video upload failed', e)
    if (!uploadedPath) return submissionsClosedMessage(e) ?? VIDEO_UPLOAD_ERR
    const settled = await settleVideoUpload(input, uploadedPath, true)
    if (settled == null) return null
    return submissionsClosedMessage(e) ?? settled
  }
}

type CheckOffInput = {
  itemId: string
  teamId: string
  playerId: string
  lookup: () => Promise<{ error: unknown; photoPath: string | null }>
  saveRow: () => Promise<{ error: unknown; previousPath?: string | null }>
  removeFile: (path: string) => Promise<StorageResult>
  refresh: () => Promise<void>
  notify: (message: string) => void
}

/**
 * Marks an item complete without a file. Deletes a previous file only after the
 * database names it. A failed checkoff never deletes the previous file.
 */
export async function checkOffTeamItem(input: CheckOffInput): Promise<string | null> {
  try {
    const existing = await input.lookup()
    if (existing.error) {
      logFailure('Could not look up the current submission', existing.error)
      const message = String((existing.error as { message?: unknown }).message ?? '')
      if (message.includes(PHOTO_ACCEPTED)) return PHOTO_ACCEPTED
      return LOOKUP_ERR
    }
    const saved = await input.saveRow()
    if (saved.error) {
      logFailure('Checkoff record update failed', saved.error)
      return submissionsClosedMessage(saved.error)
        ?? (isPermissionFailure(saved.error) ? PERMISSION_ERR : CHECKOFF_ERR)
    }
    try {
      await input.refresh()
    } catch (refreshErr) {
      logFailure('Could not refresh after checkoff', refreshErr)
      input.notify(PHOTOS_ERR)
    }
    const previousPath = saved.previousPath ?? null
    if (previousPath) {
      try {
        const removed = await input.removeFile(previousPath)
        if (removed.error) {
          logFailure('Could not remove the previous file after checkoff', removed.error)
          input.notify(OLD_FILE_ERR)
        }
      } catch (removeErr) {
        logFailure('Could not remove the previous file after checkoff', removeErr)
        input.notify(OLD_FILE_ERR)
      }
    }
    return null
  } catch (e) {
    logFailure('Checkoff failed', e)
    return submissionsClosedMessage(e) ?? CHECKOFF_ERR
  }
}

type DeleteTeamPhotoInput = {
  submissionId: string
  photoPath: string | null
  deleteRow: () => Promise<{ error: unknown; deleted: boolean }>
  readCurrent: () => Promise<{ error: unknown; row: { photo_path: string | null } | null }>
  removeFile: (path: string) => Promise<StorageResult>
  refresh: () => Promise<void>
  notify: (message: string) => void
}

type ReviewInput = {
  judgeId: string | null
  expectedPath: string | null
  nextStatus: SubmissionStatus
  update: () => Promise<{ error: unknown; updated: boolean }>
  readCurrent: () => Promise<{ error: unknown; row: PhotoSnapshot | null }>
  refresh: () => Promise<void>
}

async function refreshQuietly(refresh: () => Promise<void>, notify?: (message: string) => void) {
  try {
    await refresh()
  } catch (refreshErr) {
    logFailure('Could not refresh photos', refreshErr)
    notify?.(PHOTOS_ERR)
  }
}

async function removeStoredFile(input: DeleteTeamPhotoInput): Promise<string | null> {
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
  await refreshQuietly(input.refresh, input.notify)
  return storageWarning
}

async function explainDeleteMiss(input: DeleteTeamPhotoInput): Promise<string> {
  try {
    const current = await input.readCurrent()
    if (current.error) return CONFLICT_CHANGED
    return deleteConflictMessage(current.row, input.photoPath)
  } catch (readErr) {
    logFailure('Could not reload the photo after a delete conflict', readErr)
    return CONFLICT_CHANGED
  }
}

/** A thrown or transport-level delete may already have removed the row. Check before touching storage. */
async function settleUncertainDelete(input: DeleteTeamPhotoInput): Promise<string | null> {
  try {
    const current = await input.readCurrent()
    if (current.error) return CONNECTION_UNSURE
    if (!current.row) return removeStoredFile(input)
    await refreshQuietly(input.refresh, input.notify)
    if (current.row.photo_path !== input.photoPath) return CONFLICT_REPLACED
    return DELETE_ERR
  } catch (readErr) {
    logFailure('Could not check the photo after a delete error', readErr)
    return CONNECTION_UNSURE
  }
}

/** Deletes the submission row first, then the stored file. A miss leaves a replaced photo in place. */
export async function deleteTeamPhoto(input: DeleteTeamPhotoInput): Promise<string | null> {
  try {
    const deleted = await input.deleteRow()
    if (deleted.error) {
      logFailure('Photo delete failed', deleted.error)
      if (isUncertainFailure(deleted.error)) return settleUncertainDelete(input)
      if (submissionsClosedMessage(deleted.error)) return SUBMISSIONS_CLOSED
      return isPermissionFailure(deleted.error) ? PERMISSION_ERR : DELETE_ERR
    }
    if (!deleted.deleted) {
      const message = await explainDeleteMiss(input)
      await refreshQuietly(input.refresh, input.notify)
      return message
    }
    return removeStoredFile(input)
  } catch (e) {
    logFailure('Photo delete failed', e)
    if (submissionsClosedMessage(e)) return SUBMISSIONS_CLOSED
    return settleUncertainDelete(input)
  }
}

async function explainReviewMiss(input: ReviewInput): Promise<string> {
  try {
    const current = await input.readCurrent()
    if (current.error) return CONFLICT_CHANGED
    return reviewConflictMessage(current.row, input.expectedPath)
  } catch (readErr) {
    logFailure('Could not reload the photo after a review conflict', readErr)
    return CONFLICT_CHANGED
  }
}

/** A thrown review may already have changed the row. Read it back instead of sending the decision again. */
async function settleReview(input: ReviewInput): Promise<string | null> {
  try {
    const current = await input.readCurrent()
    if (current.error) return CONNECTION_UNSURE
    await refreshQuietly(input.refresh)
    if (!current.row) return CONFLICT_DELETED
    if (current.row.photo_path !== input.expectedPath) return CONFLICT_REPLACED
    if (current.row.submission_status === input.nextStatus) return null
    return reviewConflictMessage(current.row, input.expectedPath)
  } catch (readErr) {
    logFailure('Could not check the photo after a review error', readErr)
    return CONNECTION_UNSURE
  }
}

/** Photo and video review stays on submission status. IRL points come from a receipt. */
export function reviewAllowed(itemType: ItemType | undefined): string | null {
  if (itemType === ITEM_TYPE.irl) return IRL_USE_RECEIVE
  return null
}

/** True when the receipt table is not in the API schema yet. */
export function receiptsUnavailable(error: unknown): boolean {
  if (error == null || typeof error !== 'object') return false
  const code = 'code' in error ? String((error as { code: unknown }).code ?? '') : ''
  const message = 'message' in error ? String((error as { message: unknown }).message ?? '') : ''
  if (code === 'PGRST205' || code === '42P01' || code === 'PGRST204' || code === 'PGRST202') return true
  return /irl_receipts|unreceive_irl_item/i.test(message) && /schema cache|does not exist|could not find/i.test(message)
}

export type ReceiptWrite = { item_id: string; inserted: boolean }

/**
 * Records judge receipts. The database inserts each item once; a second judge
 * gets inserted false and does not add a second set of points.
 */
export async function receiveIrlItems(input: {
  judgeId: string | null
  teamId: string
  itemIds: string[]
  receive: (itemIds: string[]) => Promise<{ error: unknown; rows: ReceiptWrite[] | null }>
  refresh: () => Promise<void>
}): Promise<string | null> {
  if (!input.judgeId) return JUDGES_ONLY
  const ids = [...new Set(input.itemIds)]
  if (ids.length === 0) return 'Select an item to receive.'
  let result: { error: unknown; rows: ReceiptWrite[] | null }
  try {
    result = await input.receive(ids)
  } catch (e) {
    logFailure('IRL receive failed', e)
    await refreshQuietly(input.refresh)
    return CONNECTION_UNSURE
  }
  if (result.error) {
    logFailure('IRL receive failed', result.error)
    if (isUncertainFailure(result.error)) {
      await refreshQuietly(input.refresh)
      return CONNECTION_UNSURE
    }
    if (receiptsUnavailable(result.error)) return RECEIPTS_UNAVAILABLE
    return isPermissionFailure(result.error) ? PERMISSION_ERR : RECEIVE_ERR
  }
  await refreshQuietly(input.refresh)
  const byId = new Map((result.rows ?? []).map((row) => [row.item_id, row.inserted]))
  const inserted = ids.filter((id) => byId.get(id) === true)
  const already = ids.filter((id) => byId.get(id) === false)
  if (inserted.length === 0 && already.length === 0) return NOTHING_RECEIVED
  if (inserted.length === 0) return ids.length === 1 ? ALREADY_RECEIVED : SOME_ALREADY_RECEIVED
  if (already.length > 0) return SOME_ALREADY_RECEIVED
  return null
}

/**
 * Removes the current receipt row. A missing row is already Not Received.
 * Found stays on the team's submission.
 */
export async function unreceiveIrlItem(input: {
  judgeId: string | null
  teamId: string
  itemId: string
  unreceive: () => Promise<{ error: unknown; deleted: boolean | null }>
  refresh: () => Promise<void>
}): Promise<string | null> {
  if (!input.judgeId) return JUDGES_ONLY
  if (!input.teamId || !input.itemId) return 'Select an item to unreceive.'
  let result: { error: unknown; deleted: boolean | null }
  try {
    result = await input.unreceive()
  } catch (e) {
    logFailure('IRL unreceive failed', e)
    await refreshQuietly(input.refresh)
    return CONNECTION_UNSURE
  }
  if (result.error) {
    logFailure('IRL unreceive failed', result.error)
    if (isUncertainFailure(result.error)) {
      await refreshQuietly(input.refresh)
      return CONNECTION_UNSURE
    }
    if (receiptsUnavailable(result.error)) return RECEIPTS_UNAVAILABLE
    return isPermissionFailure(result.error) ? PERMISSION_ERR : UNRECEIVE_ERR
  }
  await refreshQuietly(input.refresh)
  return null
}

/** Applies a judge decision only when the caller reports that the expected row changed. */
export async function reviewSubmission(input: ReviewInput): Promise<string | null> {
  if (!input.judgeId) return JUDGES_ONLY
  let result: { error: unknown; updated: boolean }
  try {
    result = await input.update()
  } catch (e) {
    logFailure('Photo review failed', e)
    return settleReview(input)
  }
  if (result.error) {
    if (isUncertainFailure(result.error)) {
      logFailure('Photo review failed', result.error)
      return settleReview(input)
    }
    return isPermissionFailure(result.error) ? PERMISSION_ERR : REVIEW_ERR
  }
  if (!result.updated) {
    const message = await explainReviewMiss(input)
    await refreshQuietly(input.refresh)
    return message
  }
  await refreshQuietly(input.refresh)
  return null
}

export function useHunt() {
  const [screen, setScreen] = useState<Screen>('loading')
  const [me, setMe] = useState<PlayerWithTeam | null>(null)
  const [judgeId, setJudgeId] = useState<string | null>(null)
  const [items, setItems] = useState<Item[]>([])
  const [subs, setSubs] = useState<SubmissionWithRefs[]>([])
  const [receipts, setReceipts] = useState<IrlReceipt[]>([])
  const [receiptsActive, setReceiptsActive] = useState(false)
  const [teams, setTeams] = useState<TeamRef[]>([])
  const [busy, setBusy] = useState<Record<string, BusyKind>>({})
  const [reviewing, setReviewing] = useState<Record<string, true>>({})
  const [receiving, setReceiving] = useState(false)
  const [err, setErr] = useState('')
  const [clock, setClock] = useState<StoredClock | null>(null)
  const [clockError, setClockError] = useState('')
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [offsetMs, setOffsetMs] = useState(0)
  const started = useRef(false)
  const loads = useRef(createLoadGate())
  const receiptLoads = useRef(createLoadGate())
  const reviewingIds = useRef(new Set<string>())
  const receivingIds = useRef(new Set<string>())
  const clockGen = useRef(0)
  const clockRef = useRef<StoredClock | null>(null)

  const loadSubs = useCallback(async (): Promise<string | null> => {
    const gen = loads.current.start()
    const { data, error } = await sb
      .from('submissions')
      .select('*, teams(team_name), players(player_name)')
      .order('created_at', { ascending: false })
    if (!loads.current.isCurrent(gen)) return null
    if (error) {
      setErr(PHOTOS_ERR)
      return PHOTOS_ERR
    }
    setSubs(data ?? [])
    setErr((prev) => (prev === PHOTOS_ERR ? '' : prev))
    return null
  }, [])

  const loadReceipts = useCallback(async () => {
    const gen = receiptLoads.current.start()
    const { data, error } = await sb
      .from('irl_receipts')
      .select('receipt_id, fk_team_id, fk_item_id, received_by, received_at')
    if (!receiptLoads.current.isCurrent(gen)) return
    if (error) {
      if (receiptsUnavailable(error)) {
        setReceiptsActive(false)
        return
      }
      setErr(RECEIPTS_ERR)
      return
    }
    setReceipts(data ?? [])
    setReceiptsActive(true)
    setErr((prev) => (prev === RECEIPTS_ERR ? '' : prev))
  }, [])

  const loadTeams = useCallback(async () => {
    const { data, error } = await sb.from('teams').select('team_id, team_name').order('team_name')
    if (error) return
    setTeams(data ?? [])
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
    if (inGame) await loadReceipts()
    if (jid) await loadTeams()
    if (!subsError && teamError) setErr('Couldn’t load your team name. Refresh and try again.')
    else if (!subsError && judgeError) setErr('Couldn’t verify judge access. Refresh and try again.')
    setScreen(inGame ? 'app' : 'join')
    return { player, judgeId: jid, error: null }
  }, [loadSubs, loadReceipts, loadTeams])

  const loadClock = useCallback(async (): Promise<StoredClock | null> => {
    const gen = ++clockGen.current
    const { data, error } = await sb.rpc('hunt_state')
    if (gen !== clockGen.current) return clockRef.current
    const row = data?.[0]
    if (error || !row) {
      if (clockRef.current == null) setClockError(CLOCK_LOAD_ERR)
      return null
    }
    const now = Date.now()
    const offset = Date.parse(row.server_now) - now
    if (Number.isNaN(offset)) {
      if (clockRef.current == null) setClockError(CLOCK_LOAD_ERR)
      return null
    }
    const stored: StoredClock = {
      strategyMinutes: row.strategy_minutes,
      activeMinutes: row.active_minutes,
      graceMinutes: row.grace_minutes,
      startedAt: row.started_at,
      pausedAt: row.paused_at,
      pausedMs: Number(row.paused_ms) || 0,
    }
    clockRef.current = stored
    setClock(stored)
    setNowMs(now)
    setOffsetMs(offset)
    setClockError('')
    return stored
  }, [])

  const clockView: HuntClockView | null = clock ? describeClock(clock, nowMs, offsetMs) : null
  const photosOpen = clockView?.open ?? false

  // Start once: anonymous sign-in, then load items and who I am
  useEffect(() => {
    if (started.current) return
    started.current = true
    ;(async () => {
      try {
        const signInError = await ensureSession()
        if (signInError) { setErr(signInError); setScreen('error'); return }
        void loadClock()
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
  }, [loadMe, loadClock])

  // Live updates while the app screen is showing
  useEffect(() => {
    if (screen !== 'app') return
    let t: number | undefined
    const refresh = () => {
      window.clearTimeout(t)
      t = window.setTimeout(() => {
        void loadSubs()
        void loadReceipts()
        if (judgeId) void loadTeams()
      }, 300)
    }
    const ch = sb.channel('subs')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'submissions' }, refresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'irl_receipts' }, refresh)
      .subscribe()
    const onVisible = () => { if (!document.hidden) refresh() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearTimeout(t)
      sb.removeChannel(ch)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [screen, judgeId, loadSubs, loadReceipts, loadTeams])

  // The row is the clock. The interval only redraws; it does not decide the phase.
  useEffect(() => {
    if (screen !== 'app' && screen !== 'join') return
    const refresh = () => { void loadClock() }
    const slow = window.setInterval(refresh, 30_000)
    const onVisible = () => { if (!document.hidden) refresh() }
    document.addEventListener('visibilitychange', onVisible)
    const ch = sb.channel('hunt').on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'hunt' },
      (payload) => {
        const next = clockFromChange(payload.new)
        if (!next) {
          void loadClock()
          return
        }
        clockGen.current += 1
        clockRef.current = next
        setClock(next)
        setNowMs(Date.now())
        setClockError('')
      },
    ).subscribe()
    return () => {
      window.clearInterval(slow)
      document.removeEventListener('visibilitychange', onVisible)
      sb.removeChannel(ch)
    }
  }, [screen, loadClock])

  useEffect(() => {
    if (!clock?.startedAt || clockView?.phase === 'closed' || clockView?.paused) return
    const id = window.setInterval(() => setNowMs(Date.now()), 250)
    return () => window.clearInterval(id)
  }, [clock?.startedAt, clockView?.phase, clockView?.paused])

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
    setReceipts([])
    setReceiptsActive(false)
    setTeams([])
    setReviewing({})
    reviewingIds.current.clear()
    receivingIds.current.clear()
    setReceiving(false)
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

  const lookupSubmission = async (itemId: string, teamId: string) => {
    const existing = await sb
      .from('submissions')
      .select('photo_path, submission_status')
      .eq('fk_item_id', itemId)
      .eq('fk_team_id', teamId)
      .maybeSingle()
    if (existing.data?.submission_status === STATUS.accepted) {
      return { error: { code: '23514', message: PHOTO_ACCEPTED }, photoPath: existing.data.photo_path ?? null }
    }
    return { error: existing.error, photoPath: existing.data?.photo_path ?? null }
  }

  const removeStoredPath = async (path: string) => {
    const removed = await sb.storage.from(storageBucketForPath(path)).remove([path])
    return { error: removed.error }
  }

  /** Returns an error message, or null on success. */
  const upload = async (item: Item, file: File): Promise<string | null> => {
    const teamId = me?.fk_team_id
    if (!me || !teamId) return 'Join a team first'
    if (!photosOpen) return SUBMISSIONS_CLOSED
    if (!allowsPhoto(item.item_type)) {
      return item.item_type === 'IRL' ? ITEM_NEEDS_CHECKOFF : ITEM_NEEDS_VIDEO
    }
    const current = subs.find((s) => s.fk_item_id === item.item_id && s.fk_team_id === teamId)
    if (current?.submission_status === STATUS.accepted) return PHOTO_ACCEPTED
    const sizeError = photoSizeError(file.size)
    if (sizeError) return sizeError
    return withItemBusy(setBusy, item.item_id, 'upload', () => saveTeamPhoto({
      file,
      itemId: item.item_id,
      teamId,
      playerId: me.player_id,
      lookup: () => lookupSubmission(item.item_id, teamId),
      uploadNew: async (path, blob) => {
        const up = await sb.storage.from('photos').upload(path, blob, { contentType: 'image/jpeg' })
        return { error: up.error }
      },
      saveRow: async (row) => {
        const { data, error } = await sb.rpc('replace_team_photo', {
          p_item_id: row.fk_item_id,
          p_team_id: row.fk_team_id,
          p_player_id: row.fk_player_id,
          p_photo_path: row.photo_path,
        })
        return { error, previousPath: typeof data === 'string' && data ? data : null }
      },
      removeFile: removeStoredPath,
      refresh: async () => { await loadSubs() },
      notify: setErr,
    }))
  }

  /** Returns an error message, or null on success. */
  const uploadVideo = async (item: Item, file: File): Promise<string | null> => {
    const teamId = me?.fk_team_id
    if (!me || !teamId) return 'Join a team first'
    if (!photosOpen) return SUBMISSIONS_CLOSED
    if (!allowsVideo(item.item_type)) {
      return item.item_type === 'IRL' ? ITEM_NEEDS_CHECKOFF : ITEM_NEEDS_PHOTO
    }
    const current = subs.find((s) => s.fk_item_id === item.item_id && s.fk_team_id === teamId)
    if (current?.submission_status === STATUS.accepted) return PHOTO_ACCEPTED
    const sizeError = videoSizeError(file.size)
    if (sizeError) return sizeError
    const typeError = videoTypeError(file.type)
    if (typeError) return typeError
    return withItemBusy(setBusy, item.item_id, 'upload', () => saveTeamVideo({
      file,
      itemId: item.item_id,
      teamId,
      playerId: me.player_id,
      lookup: () => lookupSubmission(item.item_id, teamId),
      uploadNew: async (path, video) => {
        const up = await sb.storage.from('videos').upload(path, video, { contentType: video.type })
        return { error: up.error }
      },
      saveRow: async (row) => {
        const { data, error } = await sb.rpc('replace_team_photo', {
          p_item_id: row.fk_item_id,
          p_team_id: row.fk_team_id,
          p_player_id: row.fk_player_id,
          p_photo_path: row.photo_path,
        })
        return { error, previousPath: typeof data === 'string' && data ? data : null }
      },
      removeFile: removeStoredPath,
      refresh: async () => { await loadSubs() },
      notify: setErr,
    }))
  }

  /** Marks an IRL / Any item complete without uploading a file. */
  const checkOff = async (item: Item): Promise<string | null> => {
    const teamId = me?.fk_team_id
    if (!me || !teamId) return 'Join a team first'
    if (!photosOpen) return SUBMISSIONS_CLOSED
    if (!allowsCheckoff(item.item_type)) return ITEM_NEEDS_FILE
    const current = subs.find((s) => s.fk_item_id === item.item_id && s.fk_team_id === teamId)
    if (current?.submission_status === STATUS.accepted) return PHOTO_ACCEPTED
    return withItemBusy(setBusy, item.item_id, 'checkoff', () => checkOffTeamItem({
      itemId: item.item_id,
      teamId,
      playerId: me.player_id,
      lookup: () => lookupSubmission(item.item_id, teamId),
      saveRow: async () => {
        const { data, error } = await sb.rpc('check_off_team_item', {
          p_item_id: item.item_id,
          p_team_id: teamId,
          p_player_id: me.player_id,
        })
        return { error, previousPath: typeof data === 'string' && data ? data : null }
      },
      removeFile: removeStoredPath,
      refresh: async () => { await loadSubs() },
      notify: setErr,
    }))
  }

  /** Removes this team's photo without uploading a replacement. */
  const removePhoto = async (s: SubmissionWithRefs): Promise<string | null> => {
    const teamId = me?.fk_team_id
    if (!me || !teamId) return 'Join a team first'
    if (!photosOpen) return SUBMISSIONS_CLOSED
    if (s.submission_status === STATUS.accepted) return PHOTO_ACCEPTED
    if (s.fk_team_id !== teamId) return 'That photo belongs to another team'
    const run = () => deleteTeamPhoto({
      submissionId: s.submission_id,
      photoPath: s.photo_path,
      deleteRow: async () => {
        const matchId = sb.from('submissions').delete().eq('submission_id', s.submission_id)
        const matchPath = s.photo_path == null ? matchId.is('photo_path', null) : matchId.eq('photo_path', s.photo_path)
        const { data, error } = await matchPath.select('submission_id')
        return { error, deleted: !!data?.length }
      },
      readCurrent: async () => {
        const { data, error } = await sb
          .from('submissions')
          .select('photo_path')
          .eq('submission_id', s.submission_id)
          .maybeSingle()
        return { error, row: data }
      },
      removeFile: removeStoredPath,
      refresh: async () => { await loadSubs() },
      notify: setErr,
    })
    const itemId = s.fk_item_id
    if (!itemId) return run()
    return withItemBusy(setBusy, itemId, 'delete', run)
  }

  /** Judges only. Returns an error message, or null on success. A second click while this photo is saving is ignored. */
  const review = async (s: SubmissionWithRefs, status: SubmissionStatus): Promise<string | null> => {
    if (!judgeId) return JUDGES_ONLY
    const item = s.fk_item_id ? items.find((i) => i.item_id === s.fk_item_id) : undefined
    const blocked = reviewAllowed(item?.item_type)
    if (blocked) return blocked
    if (!claimAction(reviewingIds.current, s.submission_id)) return null
    setReviewing(current => ({ ...current, [s.submission_id]: true }))
    try {
      return await reviewSubmission({
        judgeId,
        expectedPath: s.photo_path,
        nextStatus: status,
        update: async () => {
          const patch = {
            submission_status: status,
            fk_last_judge_id: judgeId,
            last_modified: new Date().toISOString(),
          }
          const matchId = sb.from('submissions').update(patch).eq('submission_id', s.submission_id)
          const matchStatus = s.submission_status == null
            ? matchId.is('submission_status', null)
            : matchId.eq('submission_status', s.submission_status)
          const matchPath = s.photo_path == null
            ? matchStatus.is('photo_path', null)
            : matchStatus.eq('photo_path', s.photo_path)
          const { data, error } = await matchPath.select('submission_id')
          return { error, updated: !!data?.length }
        },
        readCurrent: async () => {
          const { data, error } = await sb
            .from('submissions')
            .select('photo_path, submission_status')
            .eq('submission_id', s.submission_id)
            .maybeSingle()
          return { error, row: data }
        },
        refresh: async () => { await loadSubs() },
      })
    } finally {
      reviewingIds.current.delete(s.submission_id)
      setReviewing(current => {
        const next = { ...current }
        delete next[s.submission_id]
        return next
      })
    }
  }

  const saveHuntTiming = async (d: HuntDurations): Promise<string | null> => {
    if (!judgeId) return JUDGES_ONLY
    const invalid = durationFieldError(d)
    if (invalid) return invalid
    const baseline = clockRef.current
    if (!baseline) return CLOCK_LOAD_ERR
    if (baseline.startedAt) return HUNT_ALREADY_STARTED
    const { data, error } = await sb.from('hunt').update({
      strategy_minutes: d.strategyMinutes,
      active_minutes: d.activeMinutes,
      grace_minutes: d.graceMinutes,
    }).eq('hunt_id', 1)
      .is('started_at', null)
      .eq('strategy_minutes', baseline.strategyMinutes)
      .eq('active_minutes', baseline.activeMinutes)
      .eq('grace_minutes', baseline.graceMinutes)
      .select('hunt_id')
    if (error) {
      if (isPermissionFailure(error)) return PERMISSION_ERR
      return huntTimingMessage(error) ?? CLOCK_SAVE_ERR
    }
    if (!data?.length) {
      const latest = await loadClock()
      if (latest?.startedAt) return HUNT_ALREADY_STARTED
      return TIMING_CONFLICT
    }
    await loadClock()
    return null
  }

  const startHunt = async (d: HuntDurations): Promise<string | null> => {
    if (!judgeId) return JUDGES_ONLY
    const invalid = durationFieldError(d)
    if (invalid) return invalid
    if (!clockRef.current) return CLOCK_LOAD_ERR
    if (clockRef.current.startedAt) return HUNT_ALREADY_STARTED
    const { data, error } = await sb.from('hunt').update({
      strategy_minutes: d.strategyMinutes,
      active_minutes: d.activeMinutes,
      grace_minutes: d.graceMinutes,
      started_at: '1970-01-01T00:00:00.000Z',
    }).eq('hunt_id', 1).is('started_at', null).select('hunt_id')
    if (error) {
      if (isPermissionFailure(error)) return PERMISSION_ERR
      return huntTimingMessage(error) ?? CLOCK_SAVE_ERR
    }
    await loadClock()
    if (!data?.length) return HUNT_ALREADY_STARTED
    return null
  }

  /** Stops the clock and unlocks the durations. Does not delete photos. */
  const resetHunt = async (): Promise<string | null> => {
    if (!judgeId) return JUDGES_ONLY
    const { data, error } = await sb.from('hunt').update({ started_at: null })
      .eq('hunt_id', 1)
      .not('started_at', 'is', null)
      .select('hunt_id')
    if (error) {
      if (isPermissionFailure(error)) return PERMISSION_ERR
      return huntTimingMessage(error) ?? CLOCK_RESET_ERR
    }
    await loadClock()
    if (!data?.length) return HUNT_ALREADY_STOPPED
    return null
  }

  const pauseHunt = async (): Promise<string | null> => {
    if (!judgeId) return JUDGES_ONLY
    if (!clockRef.current?.startedAt) return 'The hunt has not started.'
    if (clockRef.current.pausedAt) return HUNT_ALREADY_PAUSED
    const { data, error } = await sb.from('hunt').update({
      paused_at: '1970-01-01T00:00:00.000Z',
    }).eq('hunt_id', 1)
      .not('started_at', 'is', null)
      .is('paused_at', null)
      .select('hunt_id')
    if (error) {
      if (isPermissionFailure(error)) return PERMISSION_ERR
      return huntTimingMessage(error) ?? CLOCK_PAUSE_ERR
    }
    const latest = await loadClock()
    if (!data?.length) {
      if (latest?.pausedAt) return HUNT_ALREADY_PAUSED
      return 'The hunt cannot be paused in this state.'
    }
    return null
  }

  const resumeHunt = async (): Promise<string | null> => {
    if (!judgeId) return JUDGES_ONLY
    if (!clockRef.current?.pausedAt) return HUNT_NOT_PAUSED
    const { data, error } = await sb.from('hunt').update({ paused_at: null })
      .eq('hunt_id', 1)
      .not('paused_at', 'is', null)
      .select('hunt_id')
    if (error) {
      if (isPermissionFailure(error)) return PERMISSION_ERR
      return huntTimingMessage(error) ?? CLOCK_RESUME_ERR
    }
    await loadClock()
    if (!data?.length) return HUNT_NOT_PAUSED
    return null
  }

  /** Judges only. One receipt row per team and item, including when several items are selected. */
  const receiveItems = async (teamId: string, itemIds: string[]): Promise<string | null | undefined> => {
    if (!judgeId) return JUDGES_ONLY
    if (!receiptsActive) return RECEIPTS_UNAVAILABLE
    if (!claimAction(receivingIds.current, teamId)) return undefined
    setReceiving(true)
    try {
      return await receiveIrlItems({
        judgeId,
        teamId,
        itemIds,
        receive: async (ids) => {
          const { data, error } = await sb.rpc('receive_irl_items', {
            p_team_id: teamId,
            p_item_ids: ids,
          })
          return { error, rows: data ?? null }
        },
        refresh: async () => { await loadReceipts() },
      })
    } finally {
      receivingIds.current.delete(teamId)
      setReceiving(false)
    }
  }

  /** Judges only. Deletes the current receipt row and leaves Found unchanged. */
  const unreceiveItem = async (teamId: string, itemId: string): Promise<string | null | undefined> => {
    if (!judgeId) return JUDGES_ONLY
    if (!receiptsActive) return RECEIPTS_UNAVAILABLE
    if (!claimAction(receivingIds.current, teamId)) return undefined
    setReceiving(true)
    try {
      return await unreceiveIrlItem({
        judgeId,
        teamId,
        itemId,
        unreceive: async () => {
          const { data, error } = await sb.rpc('unreceive_irl_item', {
            p_team_id: teamId,
            p_item_id: itemId,
          })
          return { error, deleted: data ?? null }
        },
        refresh: async () => { await loadReceipts() },
      })
    } finally {
      receivingIds.current.delete(teamId)
      setReceiving(false)
    }
  }

  return {
    screen,
    me,
    judge: judgeId !== null,
    items,
    subs,
    receipts,
    receiptsActive,
    teams,
    busy,
    reviewing,
    receiving,
    err,
    setErr,
    join,
    leave,
    judgeLogin,
    upload,
    uploadVideo,
    checkOff,
    removePhoto,
    review,
    receiveItems,
    unreceiveItem,
    saveHuntTiming,
    startHunt,
    resetHunt,
    pauseHunt,
    resumeHunt,
    huntClock: {
      ready: clock != null,
      error: clockError,
      strategyMinutes: clockView?.strategyMinutes ?? 0,
      activeMinutes: clockView?.activeMinutes ?? 0,
      graceMinutes: clockView?.graceMinutes ?? 0,
      started: clockView?.started ?? false,
      phase: clockView?.phase ?? 'waiting',
      timeLabel: clockView?.timeLabel ?? '',
      progressRemaining: clockView?.progressRemaining ?? 0,
      open: photosOpen,
      paused: clockView?.paused ?? false,
      background: clockView?.background ?? null,
      text: clockView?.text ?? null,
    },
  }
}

function clockFromChange(value: unknown): StoredClock | null {
  if (value == null || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  if (typeof row.strategy_minutes !== 'number') return null
  if (typeof row.active_minutes !== 'number') return null
  if (typeof row.grace_minutes !== 'number') return null
  if (row.started_at != null && typeof row.started_at !== 'string') return null
  if (row.paused_at != null && typeof row.paused_at !== 'string') return null
  if (row.paused_ms != null && typeof row.paused_ms !== 'number' && typeof row.paused_ms !== 'string') return null
  return {
    strategyMinutes: row.strategy_minutes,
    activeMinutes: row.active_minutes,
    graceMinutes: row.grace_minutes,
    startedAt: typeof row.started_at === 'string' ? row.started_at : null,
    pausedAt: typeof row.paused_at === 'string' ? row.paused_at : null,
    pausedMs: Number(row.paused_ms) || 0,
  }
}