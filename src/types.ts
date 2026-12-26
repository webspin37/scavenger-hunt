import type { Enums, Tables } from './database.types'

export type Screen = 'loading' | 'error' | 'join' | 'conflict' | 'app'

export type MediaKind = Enums<'submission_kind'>
export type SubmissionStatus = Enums<'submission_status'>
export const STATUS = {
  submitted: 'Submitted',
  accepted: 'Approved',
  rejected: 'Rejected',
} as const satisfies Record<string, SubmissionStatus>
export const MAX_REJECTION_REASON_LENGTH = 250

/** Values of the item_type enum. */
export type ItemType = Enums<'item_type'>
export const ITEM_TYPE = {
  irl: 'IRL',
  photo: 'Photo',
  video: 'Video',
  any: 'Any',
} as const satisfies Record<string, ItemType>

export const ITEM_TYPE_ORDER = [
  ITEM_TYPE.irl,
  ITEM_TYPE.photo,
  ITEM_TYPE.video,
  ITEM_TYPE.any,
] as const satisfies readonly ItemType[]

type ScoreInputSub = Pick<Submission, 'fk_item_id' | 'fk_team_id' | 'submission_status' | 'kind'>
export type TeamScore = Record<MediaKind, number> & { total: number; n: number }

export const countsForScore = (s: Pick<Submission, 'submission_status'>) =>
  s.submission_status === STATUS.submitted || s.submission_status === STATUS.accepted

export function scoreTeam(
  items: readonly Pick<Item, 'item_id' | 'item_points'>[],
  subs: readonly ScoreInputSub[],
  teamId: string,
): TeamScore {
  const score: TeamScore = { photo: 0, video: 0, checkoff: 0, total: 0, n: 0 }
  const byItem = new Map<string, ScoreInputSub>()
  for (const sub of subs) {
    if (sub.fk_team_id === teamId) byItem.set(sub.fk_item_id, sub)
  }
  for (const item of items) {
    const sub = byItem.get(item.item_id)
    if (!sub || !countsForScore(sub)) continue
    score[sub.kind] += item.item_points
    score.total += item.item_points
    score.n += 1
    byItem.delete(item.item_id)
  }
  return score
}

export function allowsCheckoff(itemType: ItemType): boolean {
  return itemType === ITEM_TYPE.irl || itemType === ITEM_TYPE.any
}

export function allowsPhoto(itemType: ItemType): boolean {
  return itemType === ITEM_TYPE.photo || itemType === ITEM_TYPE.any
}

export function allowsVideo(itemType: ItemType): boolean {
  return itemType === ITEM_TYPE.video || itemType === ITEM_TYPE.any
}

export function anySelectionWouldOverwrite(
  itemType: ItemType,
  submission: Pick<Submission, 'kind'> | undefined,
  next: MediaKind,
): boolean {
  return itemType === ITEM_TYPE.any && !!submission && submission.kind !== next
}

// Table rows come from the generated database types.
export type Team = Tables<'teams'>
export type Player = Tables<'players'>
export type Item = Tables<'items'>
export type Submission = Tables<'submissions'>

// ---- Shapes returned by the app's queries (with related rows embedded) -------

export type TeamRef = Pick<Team, 'team_id' | 'team_name'>

/** The team ID establishes membership even when the team name is hidden. */
export type TeamMember = Player & { teams: TeamRef | null }

export type SubmissionWithRefs = Submission & {
  teams: Pick<Team, 'team_name'> | null
  players: Pick<Player, 'player_name'> | null
}
