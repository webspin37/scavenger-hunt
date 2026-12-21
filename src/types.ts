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

/** Photo, video, and Any submissions earn points when submitted or approved. */
export const countsForScore = (s: Pick<Submission, 'submission_status'>) =>
  s.submission_status === STATUS.submitted || s.submission_status === STATUS.accepted

export type ScoreInputItem = Pick<Item, 'item_id' | 'item_type' | 'item_points'>
export type ScoreInputSub = Pick<Submission, 'fk_item_id' | 'fk_team_id' | 'submission_status'>
export type ScoreInputReceipt = {
  fk_item_id: string | null
  fk_team_id: string | null
  received_at: string | null
}

/**
 * Official points for one item.
 * IRL counts only after a judge receipt. Photo, video, and Any keep the status rule.
 * Before the receipt table exists, pass receiptsActive false so an IRL checkoff still scores.
 */
export function countsOfficial(
  item: Pick<Item, 'item_type'>,
  submission: Pick<Submission, 'submission_status'> | undefined,
  received: boolean,
  receiptsActive = true,
): boolean {
  if (item.item_type === ITEM_TYPE.irl) {
    if (!receiptsActive) return !!submission && countsForScore(submission)
    return received
  }
  return !!submission && countsForScore(submission)
}

export type TeamScore = {
  official: ScoreBuckets
  pendingIrlPoints: number
  pendingIrlCount: number
}

/** One team’s official and pending totals, derived from items, submissions, and receipts. */
export function scoreTeam(
  items: readonly ScoreInputItem[],
  subs: readonly ScoreInputSub[],
  receipts: readonly ScoreInputReceipt[],
  teamId: string,
  receiptsActive = true,
): TeamScore {
  const official = emptyScoreBuckets()
  const found = new Set<string>()
  for (const s of subs) {
    if (s.fk_team_id === teamId && s.fk_item_id) found.add(s.fk_item_id)
  }
  const received = new Set<string>()
  for (const r of receipts) {
    if (r.fk_team_id === teamId && r.fk_item_id && r.received_at) received.add(r.fk_item_id)
  }
  let pendingIrlPoints = 0
  let pendingIrlCount = 0
  for (const item of items) {
    const submission = found.has(item.item_id)
      ? subs.find((s) => s.fk_team_id === teamId && s.fk_item_id === item.item_id)
      : undefined
    const got = received.has(item.item_id)
    if (countsOfficial(item, submission, got, receiptsActive)) addScorePoints(official, item)
    if (
      receiptsActive
      && item.item_type === ITEM_TYPE.irl
      && found.has(item.item_id)
      && !got
    ) {
      pendingIrlPoints += item.item_points
      pendingIrlCount += 1
    }
  }
  return { official, pendingIrlPoints, pendingIrlCount }
}

/** Player-reported Found rows that a judge has not received. */
export function irlAwaitingCount(
  items: readonly ScoreInputItem[],
  subs: readonly ScoreInputSub[],
  receipts: readonly ScoreInputReceipt[],
  teamId: string,
): number {
  return scoreTeam(items, subs, receipts, teamId, true).pendingIrlCount
}

/** Judges see every team. Players see only their own team’s rows. */
export function rowsForViewer<T extends { fk_team_id: string | null }>(
  rows: readonly T[],
  viewer: { judge: boolean; teamId: string | null },
): T[] {
  if (viewer.judge) return [...rows]
  if (!viewer.teamId) return []
  return rows.filter((row) => row.fk_team_id === viewer.teamId)
}

export type ScoreBuckets = Record<ItemType, number> & { total: number; n: number }

export function emptyScoreBuckets(): ScoreBuckets {
  return {
    [ITEM_TYPE.irl]: 0,
    [ITEM_TYPE.photo]: 0,
    [ITEM_TYPE.video]: 0,
    [ITEM_TYPE.any]: 0,
    total: 0,
    n: 0,
  }
}

/** Adds one scoring submission into buckets keyed by the item's category. */
export function addScorePoints(buckets: ScoreBuckets, item: Pick<Item, 'item_type' | 'item_points'>): void {
  buckets[item.item_type] += item.item_points
  buckets.total += item.item_points
  buckets.n += 1
}

/** How a submission was completed, inferred from the stored path. */
export type MediaKind = 'checkoff' | 'photo' | 'video'

export function mediaKind(photoPath: string | null | undefined): MediaKind {
  if (!photoPath) return 'checkoff'
  // Photos are always .jpg from shrink. Videos keep their original extension.
  const lower = photoPath.toLowerCase()
  if (lower.endsWith('.mp4') || lower.endsWith('.webm') || lower.endsWith('.mov') || lower.endsWith('.qt')) {
    return 'video'
  }
  return 'photo'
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

/** True when an Any item already has a different completion method selected. */
export function anySelectionWouldOverwrite(
  itemType: ItemType,
  submission: Pick<Submission, 'photo_path'> | undefined,
  next: MediaKind,
): boolean {
  if (itemType !== ITEM_TYPE.any || !submission) return false
  return mediaKind(submission.photo_path) !== next
}

// Table rows come from the generated database types.
export type Team = Tables<'teams'>
export type Player = Tables<'players'>
export type Item = Tables<'items'>
export type Submission = Tables<'submissions'>
export type IrlReceipt = Tables<'irl_receipts'>

// ---- Shapes returned by the app's queries (with related rows embedded) -------

export type TeamRef = Pick<Team, 'team_id' | 'team_name'>

export type PlayerWithTeam = Player & { teams: TeamRef | null }

export type SubmissionWithRefs = Submission & {
  teams: Pick<Team, 'team_name'> | null
  players: Pick<Player, 'player_name'> | null
}
