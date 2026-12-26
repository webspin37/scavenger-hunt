import { SUBMISSIONS_CLOSED, submissionsClosedMessage } from '../hunt-clock'
import { STATUS, type MediaKind, type Submission } from '../types'
import {
  CONNECTION_UNSURE,
  isPermissionFailure,
  isUncertainFailure,
  logFailure,
  PERMISSION_ERR,
  refreshQuietly,
} from './requests'

export const MAX_PHOTO_BYTES = 15 * 1024 * 1024
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024
export const VIDEO_MIME_TYPES = [
  'video/mp4', 'video/webm', 'video/quicktime',
] as const
const VIDEO_EXTENSIONS: Record<typeof VIDEO_MIME_TYPES[number], string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
}
export const PHOTO_ACCEPTED = 'That submission was already accepted.'
const SUBMISSION_CHANGED = 'This submission changed. Please try again.'
const EARLIER_HUNT = 'This capture belongs to an earlier hunt.'
const UPLOAD_ERR = 'Couldn’t save that photo. Try again.'
const VIDEO_UPLOAD_ERR = 'Couldn’t save that video. Try again.'
const CHECKOFF_ERR = 'Couldn’t mark that item complete. Try again.'
const LOOKUP_ERR = 'Couldn’t check the current submission. Try again.'
export const UNREADABLE_PHOTO = 'That file isn’t a photo this phone can read'
const UNREADABLE_VIDEO = 'That file isn’t a video this phone can use'
const OLD_FILE_ERR =
  'Your submission is saved, but the previous file could not be removed.'
const TOO_LARGE = 'That photo is too large. Choose one under 15 MB.'
const VIDEO_TOO_LARGE = 'That video is too large. Choose one that’s 100 MB or smaller.'

type MediaRef = Pick<Submission, 'kind' | 'media_path'>
type Snapshot = MediaRef & Pick<Submission, 'revision' | 'submission_status'>
type LookupResult = { error: unknown; current: Snapshot | null }
export type UploadKind = Exclude<MediaKind, 'checkoff'>
type SubmissionWrite =
  | { kind: 'checkoff'; path: null }
  | { kind: UploadKind; path: string; reused?: boolean }
type StorageResult = { error: unknown }
type UploadResult = StorageResult & { path: string; reused?: boolean }
type SaveResult = { error: unknown; previous?: MediaRef }

type SubmissionTarget = {
  /** Follow-up requests use the browser's current credentials. */
  signal?: AbortSignal
  canUpload?: () => boolean
  expectedRevision?: string
  lookup: () => Promise<LookupResult>
  saveRow: (entry: SubmissionWrite) => Promise<SaveResult>
  removeFile: (path: string, kind: UploadKind) => Promise<StorageResult>
  refresh: () => Promise<void>
  notify: (message: string) => void
}

export type UploadTarget = SubmissionTarget & {
  intendedPath?: string
  uploadNew: (
    kind: UploadKind,
    extension: string,
    body: Blob,
  ) => Promise<UploadResult>
}

export function saveTeamPhoto(target: UploadTarget, file: File) {
  return saveUpload(target, 'photo', 'jpg', file)
}

export async function saveTeamVideo(target: UploadTarget, file: File) {
  const ext = videoMimeExtension(file.type)
  if (!ext) return UNREADABLE_VIDEO
  return saveUpload(target, 'video', ext, file)
}

export async function checkOffTeamItem(target: SubmissionTarget) {
  const { before, failure } = await preflight(target)
  if (failure) return failure
  return saveSubmission(target, { kind: 'checkoff', path: null }, before)
}

async function saveUpload(
  target: UploadTarget,
  kind: UploadKind,
  extension: string,
  file: File,
): Promise<string | null> {
  const { before, failure } = await preflight(target)
  if (target.signal?.aborted) return CONNECTION_UNSURE
  if (target.intendedPath && before?.kind === kind && before.media_path === target.intendedPath) return null
  if (failure) return failure
  if (target.canUpload && !target.canUpload()) return SUBMISSIONS_CLOSED
  try {
    const body = kind === 'photo' ? await shrink(file) : file
    if (target.signal?.aborted) return CONNECTION_UNSURE
    if (target.canUpload && !target.canUpload()) return SUBMISSIONS_CLOSED
    if (!body) return UNREADABLE_PHOTO
    const uploaded = await target.uploadNew(kind, extension, body)
    if (uploaded.error) throw uploaded.error
    const { path, reused } = uploaded
    return saveSubmission(target, { kind, path, reused }, before)
  } catch (e) {
    logFailure(`Could not upload ${kind}`, e)
    return rejectionMessage(e) ?? (kind === 'photo' ? UPLOAD_ERR : VIDEO_UPLOAD_ERR)
  }
}

async function preflight(target: SubmissionTarget) {
  const { error, blocked, current } = await lookup(target)
  if (error) return { before: null, failure: rejectionMessage(error) ?? LOOKUP_ERR }
  if (blocked) await refreshQuietly(target.refresh, target.notify)
  return { before: current, failure: blocked }
}

async function lookup(target: SubmissionTarget) {
  try {
    const { error, current } = await target.lookup()
    if (error) throw error
    const blocked = submissionError(current, target.expectedRevision)
    return { error, current, blocked }
  } catch (error) {
    logFailure('Could not read the current submission', error)
    return { error: error ?? LOOKUP_ERR, current: null, blocked: null }
  }
}

export function submissionError(
  current: Pick<Submission, 'submission_status' | 'revision'> | null,
  expectedRevision?: string,
): string | null {
  if (current?.submission_status === STATUS.accepted) return PHOTO_ACCEPTED
  const matches = expectedRevision === undefined
    ? !current
    : current?.revision === expectedRevision
  return matches ? null : SUBMISSION_CHANGED
}

async function saveSubmission(
  target: SubmissionTarget,
  entry: SubmissionWrite,
  before: Snapshot | null,
): Promise<string | null> {
  if (target.signal?.aborted) return CONNECTION_UNSURE
  if (target.canUpload && !target.canUpload()) return SUBMISSIONS_CLOSED
  let saved: SaveResult
  try {
    saved = await target.saveRow(entry)
    if (saved.error) throw saved.error
  } catch (error) {
    logFailure(`Could not save ${entry.kind}`, error)
    return settleSave(target, entry, before, error)
  }
  return finishSave(target, entry, saved.previous)
}

async function finishSave(
  target: SubmissionTarget,
  entry: SubmissionWrite,
  previous: MediaRef | null | undefined,
) {
  await refreshQuietly(target.refresh, target.notify)
  if (
    previous?.media_path && previous.kind !== 'checkoff'
    && previous.media_path !== entry.path
  ) {
    await cleanup(target, previous.media_path, previous.kind, OLD_FILE_ERR)
  }
  return null
}

/** A timed-out write can commit after the read. Keep its upload intact. */
async function settleSave(
  target: SubmissionTarget,
  entry: SubmissionWrite,
  before: Snapshot | null,
  error: unknown,
): Promise<string | null> {
  if (target.signal?.aborted) return CONNECTION_UNSURE
  const { kind, path } = entry
  const rejection = rejectionMessage(error)
  const uncertain = !rejection && isUncertainFailure(error)
  const conflict = isCheckViolation(error, SUBMISSION_CHANGED) ? SUBMISSION_CHANGED : null
  if (kind === 'checkoff' && rejection) return rejection
  if (kind === 'checkoff' && uncertain && !before?.media_path) {
    await refreshQuietly(target.refresh, target.notify)
    return CONNECTION_UNSURE
  }

  const check = await lookup(target)
  if (target.signal?.aborted) return CONNECTION_UNSURE
  const { current, blocked } = check
  const saved = current?.kind === kind && current.media_path === path
  if (uncertain && saved && current.revision !== before?.revision) {
    // A new checkoff displaces the old file but could be a teammate's write.
    await finishSave(target, entry, before)
    return kind === 'checkoff' ? CONNECTION_UNSURE : null
  }
  if (uncertain || saved || blocked || conflict || kind === 'checkoff') {
    await refreshQuietly(target.refresh, target.notify)
  }
  if (uncertain) return CONNECTION_UNSURE
  if (kind === 'checkoff') return blocked ?? conflict ?? CHECKOFF_ERR
  // A previous request can still commit a path reused by a retry.
  if (!entry.reused && current?.media_path !== path && (conflict || !check.error)) {
    await cleanup(target, path, kind)
  }
  if (isCheckViolation(error, EARLIER_HUNT)) return EARLIER_HUNT
  if (saved) return null
  const failure = kind === 'photo' ? UPLOAD_ERR : VIDEO_UPLOAD_ERR
  return rejection ?? blocked ?? conflict ?? failure
}

function isCheckViolation(error: unknown, message: string) {
  if (!error || typeof error !== 'object') return false
  return 'code' in error && error.code === '23514'
    && 'message' in error && error.message === message
}

function rejectionMessage(error: unknown) {
  if (isPermissionFailure(error)) return PERMISSION_ERR
  return submissionsClosedMessage(error)
}

async function cleanup(
  target: SubmissionTarget,
  path: string,
  kind: UploadKind,
  warning?: string,
) {
  if (target.signal?.aborted) return
  try {
    const removed = await target.removeFile(path, kind)
    if (removed.error) throw removed.error
  } catch (error) {
    logFailure(`Could not remove ${kind}`, error)
    if (warning) target.notify(warning)
  }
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

export function videoTypeError(mime: string): string | null {
  return videoMimeExtension(mime) ? null : UNREADABLE_VIDEO
}

export function videoMimeExtension(mime: string): string | null {
  const type = VIDEO_MIME_TYPES.find(candidate => candidate === mime)
  return type ? VIDEO_EXTENSIONS[type] : null
}

export function photoSizeError(bytes: number): string | null {
  return bytes > MAX_PHOTO_BYTES ? TOO_LARGE : null
}

export function videoSizeError(bytes: number): string | null {
  if (bytes === 0) return UNREADABLE_VIDEO
  return bytes > MAX_VIDEO_BYTES ? VIDEO_TOO_LARGE : null
}
