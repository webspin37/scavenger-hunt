// Types mirror the Supabase tables (column names are the real snake_case names).
// Optional shortcut: `npx supabase gen types typescript --project-id <id> > src/database.types.ts`
// generates these automatically from the live database.

export type Screen = 'loading' | 'error' | 'join' | 'app'

/** Values of the "Item Status" enum. */
export type SubmissionStatus = 'Not Started' | 'Submitted' | 'Approved' | 'Rejected'
export const STATUS = {
  notStarted: 'Not Started',
  submitted: 'Submitted',
  approved: 'Approved',
  rejected: 'Rejected',
} as const satisfies Record<string, SubmissionStatus>

/** Which submissions earn points. Change this one line if only approved photos should count. */
export const countsForScore = (s: Pick<Submission, 'submission_status'>) =>
  s.submission_status === STATUS.submitted || s.submission_status === STATUS.approved

// ---- Table rows ------------------------------------------------------------

export type Team = {
  team_id: string            // PK
  team_name: string
  created_at: string
  team_join_code: string     // never sent to players (column access is revoked); organizers see it in the dashboard
}

export type Player = {
  player_id: string          // PK, equals the anonymous auth user id
  player_name: string
  fk_team_id: string | null  // -> teams.team_id
}

export type Judge = {
  judge_id: string           // PK, equals the anonymous auth user id
  judge_name: string | null
}

export type Item = {
  item_id: string            // PK
  item_name: string
  item_points: number
  sort_by: number
}

export type Submission = {
  submission_id: string          // PK
  fk_item_id: string             // -> items.item_id
  fk_team_id: string             // -> teams.team_id
  fk_player_id: string           // -> players.player_id (who uploaded it)
  fk_last_judge_id: string | null // -> judges.judge_id (last judge to review it)
  photo_path: string | null
  submission_status: SubmissionStatus
  created_at: string
  last_modified: string | null
}

// ---- Shapes returned by the app's queries (with related rows embedded) -------

export type TeamRef = Pick<Team, 'team_id' | 'team_name'>

export type PlayerWithTeam = Player & { teams: TeamRef | null }

export type SubmissionWithRefs = Submission & {
  teams: Pick<Team, 'team_name'> | null
  players: Pick<Player, 'player_name'> | null
}