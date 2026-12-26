import { submissionsClosedMessage } from '../hunt-clock'
import { STATUS, type Submission } from '../types'
import type { ReviewStatus } from './api'
import {
  CONNECTION_UNSURE,
  isPermissionFailure,
  isUncertainFailure,
  JUDGES_ONLY,
  logFailure,
  PERMISSION_ERR,
  refreshQuietly,
} from './requests'
import type { UploadKind } from './save-submission'

export const CONFLICT_ACCEPTED =
  'Another judge already accepted this submission.'
export const CONFLICT_REJECTED =
  'Another judge already rejected this submission.'
export const CONFLICT_REPLACED = 'Another user replaced this submission.'
export const CONFLICT_DELETED = 'This submission was already deleted.'
export const CONFLICT_CHANGED =
  'Someone else changed this record. The latest information has been loaded.'
const DELETE_ERR = 'Couldn’t delete that submission. Try again.'
const STORED_FILE_ERR =
  'The submission was removed from the hunt, but the file is still stored.'
const REVIEW_ERR = 'Couldn’t update that submission. Try again.'

type PathSnapshot = Pick<Submission, 'media_path' | 'revision'>
type ReadCurrent<Row> = () => Promise<{ error: unknown; row: Row | null }>

type DeleteTeamPhotoInput = {
  signal?: AbortSignal
  submission: PathSnapshot & Pick<Submission, 'kind'>
  deleteRow: () => Promise<{ error: unknown; deleted: boolean }>
  readCurrent: ReadCurrent<PathSnapshot>
  removeFile: (path: string, kind: UploadKind) => Promise<{ error: unknown }>
  refresh: () => Promise<void>
  notify: (message: string) => void
}

/** Delete the row first so a stale request leaves a replacement in place. */
export async function deleteTeamPhoto(input: DeleteTeamPhotoInput) {
  try {
    const deleted = await input.deleteRow()
    if (input.signal?.aborted) return CONNECTION_UNSURE
    if (deleted.error) {
      logFailure('Submission delete failed', deleted.error)
      if (isUncertainFailure(deleted.error)) return settleUncertainDelete(input)
      return submissionsClosedMessage(deleted.error)
        ?? (isPermissionFailure(deleted.error) ? PERMISSION_ERR : DELETE_ERR)
    }
    if (!deleted.deleted) {
      const message = await explainDeleteMiss(input)
      await refreshQuietly(input.refresh, input.notify)
      return message
    }
    return removeStoredFile(input)
  } catch (e) {
    logFailure('Submission delete failed', e)
    return submissionsClosedMessage(e) ?? settleUncertainDelete(input)
  }
}

/** A transport failure can hide a successful delete. Check before cleanup. */
async function settleUncertainDelete(input: DeleteTeamPhotoInput) {
  if (input.signal?.aborted) return CONNECTION_UNSURE
  try {
    const current = await input.readCurrent()
    if (current.error) return CONNECTION_UNSURE
    if (!current.row) return removeStoredFile(input)
    await refreshQuietly(input.refresh, input.notify)
    return deleteConflictMessage(current.row, input.submission)
  } catch (readErr) {
    logFailure('Could not check the submission after a delete error', readErr)
    return CONNECTION_UNSURE
  }
}

async function explainDeleteMiss(input: DeleteTeamPhotoInput): Promise<string> {
  try {
    const current = await input.readCurrent()
    if (current.error) return CONFLICT_CHANGED
    return deleteConflictMessage(current.row, input.submission)
  } catch (readErr) {
    logFailure('Could not reload submission after a delete conflict', readErr)
    return CONFLICT_CHANGED
  }
}

async function removeStoredFile(input: DeleteTeamPhotoInput) {
  if (input.signal?.aborted) return CONNECTION_UNSURE
  let storageWarning: string | null = null
  const { kind, media_path: path } = input.submission
  if (kind !== 'checkoff' && path) {
    try {
      const removed = await input.removeFile(path, kind)
      if (removed.error) throw removed.error
    } catch (removeErr) {
      logFailure('Could not remove stored file', removeErr)
      storageWarning = STORED_FILE_ERR
    }
  }
  await refreshQuietly(input.refresh, input.notify)
  return storageWarning
}

export function deleteConflictMessage(
  current: PathSnapshot | null,
  expected: PathSnapshot,
): string {
  if (!current) return CONFLICT_DELETED
  if (current.media_path !== expected.media_path) return CONFLICT_REPLACED
  if (current.revision !== expected.revision) return CONFLICT_CHANGED
  return DELETE_ERR
}

type ReviewSnapshot = PathSnapshot & Pick<Submission, 'submission_status' | 'rejection_reason' | 'fk_last_judge_id'>
type ReviewResult = { error: unknown; updated: boolean }

type ReviewInput = {
  signal?: AbortSignal
  judgeId: string | null
  submission: ReviewSnapshot
  nextStatus: ReviewStatus
  nextReason: Submission['rejection_reason']
  update: () => Promise<ReviewResult>
  readCurrent: ReadCurrent<ReviewSnapshot>
  refresh: () => Promise<void>
}

/** Apply a judge decision only to the submission shown to that judge. */
export async function reviewSubmission(input: ReviewInput) {
  if (!input.judgeId) return JUDGES_ONLY
  let result: ReviewResult
  try {
    result = await input.update()
    if (input.signal?.aborted) return CONNECTION_UNSURE
  } catch (e) {
    logFailure('Submission review failed', e)
    return settleReview(input)
  }
  if (result.error) {
    if (isUncertainFailure(result.error)) {
      logFailure('Submission review failed', result.error)
      return settleReview(input)
    }
    return isPermissionFailure(result.error) ? PERMISSION_ERR : REVIEW_ERR
  }
  const message = result.updated ? null : await explainReviewMiss(input)
  await refreshQuietly(input.refresh)
  return message
}

/** A review can commit before a timeout. Read it back instead of retrying. */
async function settleReview(input: ReviewInput): Promise<string | null> {
  if (input.signal?.aborted) return CONNECTION_UNSURE
  try {
    const { error, row } = await input.readCurrent()
    if (error) return CONNECTION_UNSURE
    await refreshQuietly(input.refresh)
    if (row?.revision === input.submission.revision) return CONNECTION_UNSURE
    if (
      row?.media_path === input.submission.media_path
      && row.submission_status === input.nextStatus
      && row.rejection_reason === input.nextReason
      && row.fk_last_judge_id === input.judgeId
    ) return null
    return reviewConflictMessage(row, input.submission.media_path)
  } catch (readErr) {
    logFailure('Could not check the submission after a review error', readErr)
    return CONNECTION_UNSURE
  }
}

async function explainReviewMiss(input: ReviewInput): Promise<string> {
  try {
    const current = await input.readCurrent()
    if (current.error) return CONFLICT_CHANGED
    return reviewConflictMessage(current.row, input.submission.media_path)
  } catch (readErr) {
    logFailure('Could not reload submission after a review conflict', readErr)
    return CONFLICT_CHANGED
  }
}

export function reviewConflictMessage(
  current: ReviewSnapshot | null,
  expectedPath: Submission['media_path'],
): string {
  if (!current) return CONFLICT_DELETED
  if (current.media_path !== expectedPath) return CONFLICT_REPLACED
  if (current.submission_status === STATUS.accepted) return CONFLICT_ACCEPTED
  if (current.submission_status === STATUS.rejected) return CONFLICT_REJECTED
  return CONFLICT_CHANGED
}
