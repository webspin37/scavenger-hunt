import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { Item, ItemType, MediaKind, SubmissionStatus, SubmissionWithRefs } from '../types'
import { ScoresTab } from './ScoresTab'

it('shows only the player team’s score with checkoffs included immediately', () => {
  const items = [item('pic', 'Photo', 3), item('coin', 'IRL', 9), item('leaf', 'Any', 2)]
  const subs = [
    sub('pic', 'photo'), sub('coin', 'checkoff'), sub('leaf', 'checkoff'),
    { ...sub('pic', 'photo'), fk_team_id: 'Blue' },
  ]
  const html = renderToStaticMarkup(<ScoresTab playerTeamId="Red" items={items} subs={subs} />)

  expect(html).toContain('<h2>SCORE: 14</h2>')
  expect(html).toContain('aria-label="Your team points"')
  expect(html).not.toMatch(/<thead|<tfoot/)
  expect(html.split(/<[^>]+>/).filter(Boolean)).toEqual([
    'SCORE: 14', 'Photos', '3', 'Videos', '0', 'Checkoffs', '11',
  ])
})

it('shows a zero score and a full table before the player team has any activity', () => {
  const html = renderToStaticMarkup(<ScoresTab playerTeamId="Red" items={[]} subs={[]} />)

  expect(html).toContain('<h2>SCORE: 0</h2>')
  expect(html).toContain('Photos</th><td>0</td>')
  expect(html).toContain('Videos</th><td>0</td>')
  expect(html).toContain('Checkoffs</th><td>0</td>')
  expect(html).not.toContain('TOTAL')
})

it('keeps the empty leaderboard message for judges', () => {
  const html = renderToStaticMarkup(<ScoresTab items={[]} subs={[]} />)
  expect(html).toContain('No scores yet.')
})

it('groups Any points by submission method and includes legacy Approved rows', () => {
  const items = [
    item('a', 'Photo', 2), item('b', 'Video', 3), item('c', 'Any', 5),
    item('d', 'Any', 7), item('e', 'Any', 11), item('f', 'Video', 13),
  ]
  const subs = [
    sub('a', 'photo'), sub('b', 'video', 'Approved'),
    sub('c', 'photo', 'Approved'), sub('d', 'video'),
    sub('e', 'checkoff'), sub('f', 'video', 'Rejected'),
  ]
  const html = renderToStaticMarkup(<ScoresTab items={items} subs={subs} />)

  expect(html).toContain('<th scope="row">Red</th><td>11</td><td>7</td><td>10</td><td>28</td>')
})

it('shows one judge table sorted by score then name and counts each find once', () => {
  const items = [item('leaf', 'IRL', 4), item('coin', 'IRL', 9), item('pic', 'Any', 2)]
  const subs = [
    sub('leaf', 'checkoff'), sub('leaf', 'checkoff'), sub('pic', 'photo'),
    sub('coin', 'checkoff', 'Rejected'), { ...sub('coin', 'checkoff'), fk_team_id: 'team-2', teams: null },
  ]
  const teams = [
    { team_id: 'team-3', team_name: 'Violet' },
    { team_id: 'team-2', team_name: 'Blue' },
    { team_id: 'team-4', team_name: 'Amber' },
  ]
  const html = renderToStaticMarkup(<ScoresTab items={items} subs={subs} teams={teams} />)

  expect(html.match(/<table/g)).toHaveLength(1)
  expect(html.match(/<th scope="col"/g)).toHaveLength(5)
  expect(html.match(/<th scope="row"/g)).toHaveLength(4)
  expect(html.split(/<[^>]+>/).filter(Boolean)).toEqual([
    'Team', 'IRL', 'Photos', 'Videos', 'Totals',
    'Blue', '9', '0', '0', '9',
    'Red', '4', '2', '0', '6',
    'Amber', '0', '0', '0', '0',
    'Violet', '0', '0', '0', '0',
  ])
})

it('shows configured teams before the first submission', () => {
  const teams = [{ team_id: 'team-1', team_name: 'Green' }]
  const html = renderToStaticMarkup(<ScoresTab items={[]} subs={[]} teams={teams} />)
  expect(html).toContain('<th scope="row">Green</th><td>0</td><td>0</td><td>0</td><td>0</td>')
})

function item(id: string, type: ItemType, points: number): Item {
  return { item_id: id, item_name: id, item_type: type, item_points: points, sort_by: 1 }
}

function sub(id: string, kind: MediaKind, status: SubmissionStatus = 'Submitted'): SubmissionWithRefs {
  return {
    submission_id: id, revision: '1', fk_team_id: 'Red', fk_item_id: id, fk_player_id: 'ada',
    kind, submission_status: status, fk_last_judge_id: null, rejection_reason: null,
    media_path: kind === 'checkoff' ? null : `Red/${id}.${kind === 'photo' ? 'jpg' : 'mp4'}`,
    created_at: '2026-12-20T00:00:00Z', last_modified: null, teams: { team_name: 'Red' }, players: null,
  }
}
