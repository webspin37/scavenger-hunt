import type { Enums, Tables } from './database.types'

export type Screen = 'loading' | 'error' | 'join' | 'app'

/** Values of the "Item Status" enum. */
export type SubmissionStatus = Enums<'Item Status'>
export const STATUS = {
  notStarted: 'Not Started',
  submitted: 'Submitted',
  /** Database enum value is Approved; the UI label may still say Accepted. */
  accepted: 'Approved',
  rejected: 'Rejected',
} as const satisfies Record<string, SubmissionStatus>

/** Which submissions earn points. Change this one line if only accepted photos should count. */
export const countsForScore = (s: Pick<Submission, 'submission_status'>) =>
  s.submission_status === STATUS.submitted || s.submission_status === STATUS.accepted

// Table rows come from the generated database types.
export type Team = Tables<'teams'>
export type Player = Tables<'players'>
export type Item = Tables<'items'>
export type Submission = Tables<'submissions'>

// ---- Shapes returned by the app's queries (with related rows embedded) -------

export type TeamRef = Pick<Team, 'team_id' | 'team_name'>

export type PlayerWithTeam = Player & { teams: TeamRef | null }

export type SubmissionWithRefs = Submission & {
  teams: Pick<Team, 'team_name'> | null
  players: Pick<Player, 'player_name'> | null
}