import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { IrlReceivingTab } from './App'
import { ITEM_TYPE, STATUS } from './types'
import type { IrlReceipt, Item, SubmissionWithRefs } from './types'

const irl = (id: string, name: string, points: number): Item => ({
  item_id: id,
  item_name: name,
  item_points: points,
  item_type: ITEM_TYPE.irl,
  sort_by: 1,
})

const photo = (id: string): Item => ({
  ...irl(id, 'Photo clue', 9),
  item_type: ITEM_TYPE.photo,
})

function found(itemId: string, teamId: string): SubmissionWithRefs {
  return {
    submission_id: `${teamId}-${itemId}`,
    fk_item_id: itemId,
    fk_team_id: teamId,
    fk_player_id: 'player-1',
    fk_last_judge_id: null,
    photo_path: null,
    submission_status: STATUS.submitted,
    created_at: '2026-12-18T00:00:00.000Z',
    last_modified: null,
    teams: { team_name: teamId },
    players: { player_name: 'Ada' },
  }
}

function receipt(itemId: string, teamId: string): IrlReceipt {
  return {
    receipt_id: `r-${teamId}-${itemId}`,
    fk_item_id: itemId,
    fk_team_id: teamId,
    received_by: 'judge-1',
    received_at: '2026-12-18T00:00:00.000Z',
  }
}

const items = [irl('leaf', 'Pressed leaf', 4), irl('coin', 'Old coin', 7), photo('pic')]
const teams = [
  { team_id: 'team-1', team_name: 'Red' },
  { team_id: 'team-2', team_name: 'Blue' },
]

describe('IRL receiving screen', () => {
  it('shows each team’s awaiting count, found status, and a receive action', () => {
    const html = renderToStaticMarkup(
      <IrlReceivingTab
        items={items}
        teams={teams}
        subs={[found('leaf', 'team-1'), found('coin', 'team-2')]}
        receipts={[]}
        receiptsActive
        receiving={false}
        onReceive={() => {}}
        onUnreceive={() => {}}
      />,
    )
    expect(html).toContain('Red')
    expect(html).toContain('Blue')
    expect(html).toContain('Official IRL points: 0')
    expect(html).toContain('Pending: 4')
    expect(html).toContain('Pressed leaf')
    expect(html).toContain('4 points · Found')
    expect(html).toContain('Old coin')
    expect(html).toContain('7 points · Not found')
    expect(html).toContain('>Receive<')
    expect(html).not.toContain('Photo clue')
  })

  it('marks a received item and offers Unreceive', () => {
    const html = renderToStaticMarkup(
      <IrlReceivingTab
        items={[irl('leaf', 'Pressed leaf', 4)]}
        teams={[{ team_id: 'team-1', team_name: 'Red' }]}
        subs={[found('leaf', 'team-1')]}
        receipts={[receipt('leaf', 'team-1')]}
        receiptsActive
        receiving={false}
        onReceive={() => {}}
        onUnreceive={() => {}}
      />,
    )
    expect(html).toContain('class="item received"')
    expect(html).toContain('4 points · Found · Received')
    expect(html).toContain('Official IRL points: 4')
    expect(html).toContain('Pending: 0')
    expect(html).toContain('>Unreceive<')
    expect(html).not.toContain('>Receive<')
  })

  it('does not offer receiving before the receipt table exists', () => {
    const html = renderToStaticMarkup(
      <IrlReceivingTab
        items={items}
        teams={teams}
        subs={[]}
        receipts={[]}
        receiptsActive={false}
        receiving={false}
        onReceive={() => {}}
        onUnreceive={() => {}}
      />,
    )
    expect(html).toContain('database update is applied')
    expect(html).not.toContain('>Receive<')
  })
})
