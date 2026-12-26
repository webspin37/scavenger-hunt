import { renderToStaticMarkup } from 'react-dom/server'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { ITEM_TYPE, MAX_REJECTION_REASON_LENGTH, STATUS, type Item, type SubmissionWithRefs } from './types'
import { createReviewGuard, GalleryTab } from './ui/GalleryTab'
import { defaultGalleryFilters, type GalleryFilters } from './ui/galleryFilters'

vi.mock('react', { spy: true })

const leaf: Item = { item_id: 'leaf', item_name: 'Leaf', item_type: ITEM_TYPE.any, item_points: 2, sort_by: 1 }
const items = [
  leaf,
  { ...leaf, item_id: 'coin', item_name: 'Coin', item_type: ITEM_TYPE.irl },
  { ...leaf, item_id: 'pic', item_name: 'Photo clue', item_type: ITEM_TYPE.photo },
  { ...leaf, item_id: 'clip', item_name: 'Video clue', item_type: ITEM_TYPE.video },
]
const checkoff: SubmissionWithRefs = {
  submission_id: 'sub', revision: '1', fk_team_id: 'red', fk_item_id: 'leaf', fk_player_id: 'ada',
  kind: 'checkoff', media_path: null, submission_status: STATUS.submitted, rejection_reason: null, fk_last_judge_id: null,
  created_at: '2026-12-20T00:00:00Z', last_modified: null, teams: null, players: null,
}
const found = { ...checkoff, submission_id: 'found', fk_item_id: 'coin' }
const photo: SubmissionWithRefs = {
  ...checkoff, submission_id: 'pic', fk_item_id: 'pic', kind: 'photo', media_path: 'red/pic.jpg',
}
const video: SubmissionWithRefs = {
  ...checkoff, submission_id: 'clip', fk_item_id: 'clip', kind: 'video', media_path: 'red/clip.mov',
}
const approved = { ...photo, submission_status: STATUS.accepted }
const rejected = { ...video, submission_status: STATUS.rejected }
const rejectedFound = { ...found, submission_status: STATUS.rejected }
const removal = { kind: 'remove', teamId: 'red', photosOpen: true, busy: {}, onDelete() {} } as const
const teams = [{ team_id: 'red', team_name: 'Red' }, { team_id: 'blue', team_name: 'Blue' }]
const favorites = { isFavorite: () => false, toggleFavorite() {}, warning: '' }
const controls = { filters: defaultGalleryFilters, setFilters() {}, teams }
const review = {
  kind: 'review', startedAt: null, reviewBusy: false, async onReview() { return null }, controls, favorites,
} as const

describe('Player Gallery', () => {
  it('shows only photos and videos, excluding IRL items and Any checkoffs', () => {
    const subs = [found, checkoff, photo, video]
    const html = renderToStaticMarkup(<GalleryTab items={items} subs={subs} actions={removal} />)
    expect(html).not.toContain('Coin')
    expect(html).not.toContain('Leaf')
    expect(html).not.toContain('Undo rejection')
    expect(html).toContain('Photo clue')
    expect(html).toContain('Video clue')
    expect(html).toContain('<img ')
    expect(html).toContain('<video ')
  })

  it('describes missing media when the team has only submitted checkoffs', () => {
    const html = renderToStaticMarkup(<GalleryTab items={items} subs={[found, checkoff]} actions={removal} />)
    expect(html).toContain('No photos or videos yet.')
    expect(html).not.toContain('No submissions yet')
    expect(html).not.toContain('<button')
  })

  it('puts the team’s rejected media first only in the player Gallery', () => {
    const leafPhoto = { ...photo, submission_id: 'leaf', fk_item_id: 'leaf', submission_status: STATUS.rejected }
    const other = { ...rejected, submission_id: 'other', fk_team_id: 'blue', teams: { team_name: 'Blue' } }
    const subs = [photo, other, rejectedFound, rejected, leafPhoto]
    const html = renderToStaticMarkup(<GalleryTab items={items} subs={subs} actions={removal} />)
    expect(html).toMatch(/>Video clue<.*>Leaf<.*>Photo clue<.*>Blue,/)
    expect(html).not.toContain('Coin')
    expect(judgeGallery(subs)).toMatch(/>Photo clue<.*>Blue,.*>Coin<.*>Video clue<.*>Leaf</)
  })

  it('allows deletion of submitted and rejected media only on the player’s team', () => {
    const subs = [
      photo, rejected,
      { ...photo, submission_id: 'other', fk_team_id: 'blue' },
      { ...approved, submission_id: 'locked', fk_item_id: 'leaf' },
    ]
    const html = renderToStaticMarkup(<GalleryTab items={items} subs={subs} actions={removal} />)
    expect(html.match(/aria-label="Delete /g)).toHaveLength(2)
    expect(html).toContain('Delete photo for Photo clue')
    expect(html).toContain('Delete video for Video clue')
    expect(html).not.toContain('Delete photo for Leaf')
    expect(html).not.toContain('disabled')
    expect(html).not.toMatch(/>Approve<|>Reject<|Undo rejection/)
    expect(html).not.toMatch(/Favorite|Awaiting review|Show highlights|<select/)
    expect(html.match(/>Accepted</g)).toHaveLength(3)
    expect(html).toContain('class="shot rej"')
    expect(html).toContain('>Rejected<')
  })

  it('disables deletion while team edits are closed', () => {
    const html = renderToStaticMarkup(
      <GalleryTab items={items} subs={[video]} actions={{ ...removal, photosOpen: false }} />,
    )
    expect(html).toMatch(/<button [^>]*aria-label="Delete video for Video clue"[^>]*disabled/)
  })

  it('disables deletion only for the busy item', () => {
    const html = renderToStaticMarkup(
      <GalleryTab items={items} subs={[photo, video]} actions={{ ...removal, busy: { pic: 'delete' } }} />,
    )
    expect(html).toMatch(/<button [^>]*aria-label="Delete photo for Photo clue"[^>]*disabled/)
    expect(html).toContain('Delete video for Video clue')
    expect(html.match(/disabled/g)).toHaveLength(1)
  })
})

it.each([removal, review])('keeps photos and videos for Any items with $kind actions', actions => {
  const subs = [
    { ...photo, fk_item_id: 'leaf' },
    { ...video, fk_item_id: 'leaf', fk_team_id: 'blue' },
  ]
  const html = renderToStaticMarkup(<GalleryTab items={items} subs={subs} actions={actions} />)
  expect(html).toContain('<img ')
  expect(html).toContain('<video ')
})

it.each([removal, review])('shows reasons as plain text only on rejected media with $kind actions', actions => {
  const subs = [
    { ...photo, submission_status: STATUS.rejected, rejection_reason: '  Include a teammate.  ' },
    { ...rejected, rejection_reason: 'Show the <whole> leaf\n& its stem.' },
    { ...photo, submission_id: 'new', fk_item_id: 'leaf', rejection_reason: 'Stale reason' },
  ]
  const html = renderToStaticMarkup(<GalleryTab items={items} subs={subs} actions={actions} />)
  expect(html).toContain('>Rejected: Include a teammate.<')
  expect(html).toContain('>Rejected: Show the &lt;whole&gt; leaf\n&amp; its stem.<')
  expect(html).not.toContain('Stale reason')
})

describe('Judge decisions', () => {
  it('shows rejection reasons for IRL and Any checkoffs without adding empty labels', () => {
    const html = judgeGallery([
      { ...rejectedFound, rejection_reason: 'Bring back the coin.' },
      { ...checkoff, submission_status: STATUS.rejected, rejection_reason: 'Wrong tree.' },
      { ...rejected, rejection_reason: '   ' },
    ])
    expect(html).toContain('>Rejected: Bring back the coin.<')
    expect(html).toContain('>Rejected: Wrong tree.<')
    expect(html.match(/Rejected:/g)).toHaveLength(2)
    expect(html.match(/>Undo rejection</g)).toHaveLength(3)
    expect(html).not.toMatch(/<textarea|aria-haspopup="dialog"/)
  })

  it('opens a confirmation only for Reject, with the team, clue, optional reason and Cancel first', () => {
    const closed = judgeGallery([found, rejected])
    expect(closed.match(/aria-haspopup="dialog"/g)).toHaveLength(1)
    expect(closed).not.toContain('<textarea')

    vi.mocked(useState).mockReturnValueOnce(['ready', vi.fn()]).mockReturnValueOnce([true, vi.fn()])
    const html = judgeGallery([found])
    expect(html).toContain('Reject this checkoff?')
    expect(html).toContain('Team Red</strong> · Coin')
    expect(html).toMatch(/<label for="reject-reason">Reason for the team \(optional\)<\/label><textarea id="reject-reason"/)
    expect(html).toContain(`0 of ${MAX_REJECTION_REASON_LENGTH} characters`)
    expect(html).toMatch(/class="confirm-actions"><button[^>]*>Cancel<\/button><button[^>]*class="danger">Reject</)
    expect(html).not.toMatch(/required|disabled/)
  })

  it('keeps the draft visible with an error and counts Unicode code points', () => {
    vi.mocked(useState)
      .mockReturnValueOnce(['ready', vi.fn()])
      .mockReturnValueOnce([true, vi.fn()])
      .mockReturnValueOnce(['𠮷!', vi.fn()])
      .mockReturnValueOnce([false, vi.fn()])
      .mockReturnValueOnce(['Could not save.', vi.fn()])
    const html = judgeGallery([photo])
    expect(html).toContain('Reject this photo?')
    expect(html).toContain('𠮷!</textarea>')
    expect(html).toContain(`2 of ${MAX_REJECTION_REASON_LENGTH} characters`)
    expect(html).toContain('role="alert">Could not save.')
    expect(html).not.toContain('disabled')
  })

  it('lets judges reject or restore checkoffs without waiting for media', () => {
    const html = judgeGallery([{ ...checkoff, teams: { team_name: 'Red' }, players: { player_name: 'Ada' } }, rejectedFound])
    expect(html).toContain('>Leaf<')
    expect(html).toContain('Red, 2 points · Any checkoff · by Ada')
    expect(html).toContain('>Coin<')
    expect(html).toContain('2 points · IRL')
    expect(html.match(/>Reject</g)).toHaveLength(1)
    expect(html.match(/>Undo rejection</g)).toHaveLength(1)
    expect(html).not.toMatch(/disabled|shot-photo|<img |<video |Retry|aria-label="Favorite |Delete/)
  })

  it('gates reject and undo until the photo or video is ready', () => {
    const html = judgeGallery([photo, rejected])
    expect(html).toMatch(/<button [^>]*disabled[^>]*>Reject</)
    expect(html).toMatch(/<button [^>]*disabled[^>]*>Undo rejection</)
  })

  it('offers retry and keeps decisions disabled when media fails', () => {
    vi.mocked(useState).mockReturnValueOnce(['error', vi.fn()])
    const html = judgeGallery([video])
    expect(html).toContain('Couldn’t load this video.')
    expect(html).toContain('>Retry<')
    expect(html).toMatch(/<button [^>]*disabled[^>]*>Reject</)
  })

  it('locks checkoffs and ready media together during a write, leaving favorites available', () => {
    vi.mocked(useState).mockReturnValueOnce(['ready', vi.fn()])
    const html = renderToStaticMarkup(
      <GalleryTab items={items} subs={[photo, checkoff, rejectedFound]} actions={{ ...review, reviewBusy: true }} />,
    )
    expect(html.match(/<button [^>]*disabled[^>]*>Reject</g)).toHaveLength(2)
    expect(html).toMatch(/<button [^>]*disabled[^>]*>Undo rejection</)
    expect(html.match(/disabled/g)).toHaveLength(3)
  })
})

describe('Gallery review gestures', () => {
  const tap = { detail: 1, clientX: 249, clientY: 422, timeStamp: 100 }

  it('ignores a click retargeted to a loaded replacement until a new press', () => {
    const guard = createReviewGuard()
    const original = { disabled: false }
    const replacement = { disabled: false }
    guard.onPointerDown({ currentTarget: original })
    expect(guard.accept({ ...tap, currentTarget: replacement })).toBe(false)
    guard.onPointerDown({ currentTarget: replacement })
    expect(guard.accept({ ...tap, currentTarget: replacement, timeStamp: 110 })).toBe(true)
  })

  it('ignores cancelled presses and presses that began before media was ready', () => {
    const guard = createReviewGuard()
    const currentTarget = { disabled: true }
    guard.onPointerDown({ currentTarget })
    currentTarget.disabled = false
    expect(guard.accept({ ...tap, currentTarget })).toBe(false)
    guard.onPointerDown({ currentTarget })
    guard.onPointerCancel()
    expect(guard.accept({ ...tap, currentTarget })).toBe(false)
  })

  it('blocks a second nearby tap on the next card but permits a later decision', () => {
    const guard = createReviewGuard()
    const first = { disabled: false }
    const next = { disabled: false }
    guard.onPointerDown({ currentTarget: first })
    expect(guard.accept({ ...tap, currentTarget: first })).toBe(true)
    guard.onPointerDown({ currentTarget: next })
    expect(guard.accept({ ...tap, currentTarget: next, clientX: 255, timeStamp: 250 })).toBe(false)
    guard.onPointerDown({ currentTarget: next })
    expect(guard.accept({ ...tap, currentTarget: next, timeStamp: 600 })).toBe(true)
  })

  it('accepts keyboard and assistive activation without any pointer press', () => {
    const guard = createReviewGuard()
    const click = { ...tap, currentTarget: { disabled: false }, detail: 0 }
    expect(guard.accept(click)).toBe(true)
    expect(guard.accept(click)).toBe(true)
  })
})

function judgeGallery(subs: SubmissionWithRefs[], selected: Partial<GalleryFilters> = {}, saved = favorites) {
  const filters = { ...defaultGalleryFilters, ...selected }
  const actions = { ...review, favorites: saved, controls: { ...controls, filters } }
  return renderToStaticMarkup(<GalleryTab items={items} subs={subs} actions={actions} />)
}

describe('Judge Gallery views', () => {
  it('opens on All with checkoffs, media, and rejections, without an approval queue', () => {
    const html = judgeGallery([found, checkoff, photo, rejected])
    expect(html).toMatch(/aria-pressed="true">All<.*>Favorites<.*>Rejected</)
    expect(html).toContain('>Coin<')
    expect(html).toContain('>Leaf<')
    expect(html).toContain('Photo clue')
    expect(html).toContain('Video clue')
    expect(html.match(/>Accepted</g)).toHaveLength(3)
    expect(html.match(/>Reject</g)).toHaveLength(3)
    expect(html.match(/>Undo rejection</g)).toHaveLength(1)
    expect(html.match(/aria-label="Favorite /g)).toHaveLength(2)
    expect(html).not.toMatch(/Awaiting|Approve|Delete|Receive|Show highlights/)
  })

  it('never offers an action for an unsubmitted clue', () => {
    const html = judgeGallery([])
    expect(html).toContain('No submissions yet.')
    expect(html).not.toMatch(/Coin|Leaf|Photo clue|Video clue|>Reject<|Undo rejection|aria-label="Favorite /)
    expect(judgeGallery([found], { view: STATUS.rejected })).toContain('No rejected submissions.')
  })

  it('separates IRL, Any checkoffs, photos and videos and shows a count with active filters', () => {
    const html = judgeGallery([checkoff, found, photo, video], { teamId: 'red', type: 'irl' })
    expect(html).toMatch(/<select aria-label="Submission type".*>All types<.*>IRL<.*>Any checkoff<.*>Photo<.*>Video</)
    expect(html).toContain('1 shown')
    expect(html).toContain('>Coin<')
    expect(html).not.toMatch(/Leaf|Photo clue|Video clue/)
    expect(html).toContain('Clear filters')
  })

  it('allows clearing filters with no team or type matches', () => {
    const html = judgeGallery([photo, rejected], { teamId: 'blue', type: 'video' })
    expect(html).toContain('0 shown')
    expect(html).toContain('No matches for these filters.')
    expect(html).toContain('Clear filters')
  })

  it('shows rejected checkoffs and full-opacity media with only undo available', () => {
    vi.mocked(useState).mockReturnValueOnce(['ready', vi.fn()])
    const html = judgeGallery([approved, rejected, checkoff, rejectedFound], { view: STATUS.rejected })
    expect(html).toContain('<video ')
    expect(html).toContain('>Coin<')
    expect(html).not.toContain('shot rej')
    expect(html.match(/>Undo rejection</g)).toHaveLength(2)
    expect(html).not.toMatch(/>Reject<|<img |Leaf|disabled/)
  })

  it('shows a legacy Approved photo as accepted and available for rejection or favoriting', () => {
    vi.mocked(useState).mockReturnValueOnce(['ready', vi.fn()])
    const html = judgeGallery([approved])
    expect(html).toContain('aria-label="Favorite photo for Photo clue"')
    expect(html).toContain('>Accepted<')
    expect(html).toContain('>Reject<')
    expect(html).not.toMatch(/Approve|Undo rejection|disabled/)
  })

  it('offers highlights only for favorite media in the current selection', () => {
    const saved = { ...favorites, isFavorite: () => true }
    const subs = [approved, rejected, found, checkoff]
    const html = judgeGallery(subs, { view: 'Favorites', type: 'video' }, saved)
    expect(html).toContain('aria-label="Favorite video for Video clue" aria-pressed="true"')
    expect(html).not.toContain('<img ')
    expect(html).toContain('Show highlights')
    expect(judgeGallery(subs, { view: 'Favorites', teamId: 'blue' }, saved)).not.toContain('Show highlights')
    expect(judgeGallery([found, checkoff], { view: 'Favorites' }, saved)).not.toMatch(/Show highlights|Coin|Leaf/)
    expect(judgeGallery(subs, { view: 'Favorites' })).toContain('No favorites yet')
  })

  it('surfaces storage trouble without blocking review', () => {
    vi.mocked(useState).mockReturnValueOnce(['ready', vi.fn()])
    const html = judgeGallery([photo], {}, { ...favorites, warning: 'Storage unavailable' })
    expect(html).toContain('role="alert">Storage unavailable')
    expect(html).toContain('>Reject<')
    expect(html).not.toContain('disabled')
  })
})
