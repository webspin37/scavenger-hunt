import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { GalleryTab } from './App'
import { ITEM_TYPE, STATUS } from './types'
import type { Item, SubmissionWithRefs } from './types'

const item = (id: string, name: string, itemType: Item['item_type']): Item => ({
  item_id: id,
  item_name: name,
  item_points: 3,
  item_type: itemType,
  sort_by: 1,
})

function submission(
  itemId: string,
  photoPath: string | null,
  teamName = 'Red',
): SubmissionWithRefs {
  return {
    submission_id: `${teamName}-${itemId}`,
    fk_item_id: itemId,
    fk_team_id: 'team-1',
    fk_player_id: 'player-1',
    fk_last_judge_id: null,
    photo_path: photoPath,
    submission_status: STATUS.submitted,
    created_at: '2026-12-19T00:00:00.000Z',
    last_modified: null,
    teams: { team_name: teamName },
    players: { player_name: 'Ada' },
  }
}

const items = [
  item('leaf', 'Pressed leaf', ITEM_TYPE.irl),
  item('pic', 'Photo clue', ITEM_TYPE.photo),
  item('clip', 'Video clue', ITEM_TYPE.video),
  item('any', 'Any clue', ITEM_TYPE.any),
]
const itemsById = new Map(items.map((row) => [row.item_id, row]))

describe('gallery', () => {
  it('hides IRL items for players and judges', () => {
    const subs = [
      submission('leaf', null),
      submission('pic', 'team-1/pic.jpg'),
      submission('clip', 'team-1/clip.mp4'),
      submission('any', null),
    ]
    const playerHtml = renderToStaticMarkup(
      <GalleryTab
        itemsById={itemsById}
        subs={subs}
        me={null}
        judge={false}
        busy={{}}
        reviewing={{}}
        photosOpen
        onReview={() => {}}
        onDelete={() => {}}
      />,
    )
    const judgeHtml = renderToStaticMarkup(
      <GalleryTab
        itemsById={itemsById}
        subs={subs}
        me={null}
        judge
        busy={{}}
        reviewing={{}}
        photosOpen
        onReview={() => {}}
        onDelete={() => {}}
      />,
    )
    for (const html of [playerHtml, judgeHtml]) {
      expect(html).not.toContain('Pressed leaf')
      expect(html).toContain('Photo clue')
      expect(html).toContain('Video clue')
      expect(html).toContain('Any clue')
    }
  })

  it('shows the empty gallery message when only IRL items were submitted', () => {
    const html = renderToStaticMarkup(
      <GalleryTab
        itemsById={itemsById}
        subs={[submission('leaf', null)]}
        me={null}
        judge
        busy={{}}
        reviewing={{}}
        photosOpen
        onReview={() => {}}
        onDelete={() => {}}
      />,
    )
    expect(html).toContain('No submissions yet')
    expect(html).not.toContain('Pressed leaf')
  })
})
