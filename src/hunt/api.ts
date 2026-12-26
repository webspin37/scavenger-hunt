import type { Tables } from '../database.types'
import type { HuntClockDisplay, HuntDurations } from '../hunt-clock'
import type { Item, Screen, STATUS, SubmissionWithRefs, TeamMember, TeamRef } from '../types'
import type { SetError } from './requests'
import type { BusyKind } from './use-submissions'

type PlayerSession = { role: 'player'; player: TeamMember }
type JudgeSession = { role: 'judge'; judgeId: Tables<'judges'>['judge_id'] }
export type HuntSession = PlayerSession | JudgeSession

export type Hunt = {
  auth: HuntAuth
  notifications: HuntNotifications
} & (
  | { screen: Exclude<Screen, 'app'>; session: null; clock: HuntClockState }
  | { screen: 'app'; session: PlayerHunt | JudgeHunt }
)

/** Player submissions belong to the signed-in team. */
export type PlayerHunt = PlayerSession & {
  items: Item[]
  clock: HuntClockState
  submissions: PlayerSubmissions
}

export type JudgeHunt = JudgeSession & {
  items: Item[]
  teams: TeamRef[]
  clock: HuntClock
  submissions: JudgeSubmissions
}

/** Await the action for a message to show the user, or null when there's nothing to report. */
type ActionResult = Promise<string | null>

export type HuntAuth = {
  /** Joins a team by code. Sign-in errors appear in notifications.error. */
  join: (playerName: string, teamCode: string) => Promise<void>
  /** Checks the judge PIN and refreshes access. Errors appear in notifications.error. */
  judgeLogin: (pin: string) => Promise<void>
  /** Starts a fresh anonymous session for the next sign-in. */
  leave: () => ActionResult
}

/** The countdown shown in the UI, calculated using the server's time. */
export type HuntClockState = HuntClockDisplay & {
  /** True once a server clock has loaded. Until then, the minutes are placeholders. */
  ready: boolean
  /** Message if the first clock load failed, otherwise an empty string. */
  error: string
}

export type HuntClock = {
  /** Current phase, countdown, and whether teams can change submissions. */
  state: HuntClockState
  /** Exact server timestamp identifying the displayed run, or null before the start. */
  startedAt: string | null
  /** Applies the chosen minutes and starts the clock in one update using server time. */
  start: (durations: HuntDurations) => ActionResult
  /** Freezes the countdown and closes submissions. */
  pause: () => ActionResult
  /** Continues from the time left when the judge paused the clock. */
  resume: () => ActionResult
  /** Ends and clears the run identified by startedAt when the judge opened the confirmation. */
  end: (expectedStartedAt: string) => ActionResult
}

/** Pass the revision the player saw to replace an entry. Omit to create. */
export type PlayerSubmissions = {
  rows: SubmissionWithRefs[]
  drafts?: {
    rows: UploadDraft[]
    retry: (id: string) => ActionResult
    discard: (id: string) => Promise<void>
  }
  /** Each busy item ID has its own action in progress. */
  busy: Record<string, BusyKind>
  /** Saves a resized JPEG and returns the entry to Submitted. */
  uploadPhoto: Upload
  /** Saves the original video and returns the entry to Submitted. */
  uploadVideo: Upload
  /** Completes an Any or IRL clue. */
  checkOff: (item: Item, expectedRevision?: string) => ActionResult
  /** Removes an unapproved entry and its file, or undoes a checkoff. */
  remove: (submission: SubmissionWithRefs) => ActionResult
}

/** The original capture stays available for download until saved or discarded. */
export type UploadDraft = {
  id: string
  itemId: string
  /** Time of the original selection in milliseconds since the Unix epoch. */
  createdAt: number
  kind: 'photo' | 'video'
  file: File
  /** True once this browser has committed the local copy. */
  durable: boolean
  message: string
  canRetry: boolean
  saving: boolean
}

type Upload = (
  item: Item,
  file: File,
  expectedRevision?: string,
) => ActionResult

export type ReviewStatus = typeof STATUS.rejected | typeof STATUS.submitted

export type JudgeSubmissions = {
  rows: SubmissionWithRefs[]
  /** The gallery saves one decision at a time. */
  reviewing: boolean
  /** Rejects the displayed revision with an optional reason, or undoes its rejection. */
  review: (submission: SubmissionWithRefs, status: ReviewStatus, reason?: string) => ActionResult
}

export type HuntNotifications = {
  /** Current sign-in, loading, or storage message. An empty string hides it. */
  error: string
  /** Replace the message or pass an empty string to clear it. */
  setError: SetError
}
