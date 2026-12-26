import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { Item, SubmissionWithRefs, TeamMember } from '../types'
import { clearHuntFilters, defaultFilters, filterClues, useHuntFilters } from './useHuntFilters'

const items: Item[] = [
  { item_id: 'a', item_name: 'Red car', item_type: 'Photo', item_points: 3, sort_by: 4 },
  { item_id: 'b', item_name: 'Bell', item_type: 'Video', item_points: 1, sort_by: 3 },
  { item_id: 'c', item_name: 'Red car', item_type: 'Any', item_points: 2, sort_by: 2 },
  { item_id: 'd', item_name: 'Red card', item_type: 'IRL', item_points: 3, sort_by: 1 },
]

it('includes Any clues once for each type and for multiple selections', () => {
  const visible = (...types: typeof defaultFilters.types) => filterClues(items, new Map(), { ...defaultFilters, types })
  expect(visible()).toEqual(items)
  expect(visible('Photo')).toEqual([items[0], items[2]])
  expect(visible('Video')).toEqual([items[1], items[2]])
  expect(visible('IRL')).toEqual([items[2], items[3]])
  expect(visible('Photo', 'Video')).toEqual([items[0], items[1], items[2]])
})

it('combines trimmed substring search with type choices', () => {
  const filters = { ...defaultFilters, search: '  D CaR  ' }
  expect(filterClues(items, new Map(), filters)).toEqual([items[0], items[2], items[3]])
  expect(filterClues(items, new Map(), { ...filters, types: ['Photo', 'Video'] }))
    .toEqual([items[0], items[2]])
})

it('preserves input order for ties and original, even after sorting', () => {
  const ids = (sort: typeof defaultFilters.sort) =>
    filterClues(items, new Map(), { ...defaultFilters, sort }).map(item => item.item_id)
  expect(ids('highest')).toEqual(['a', 'd', 'c', 'b'])
  expect(ids('lowest')).toEqual(['b', 'c', 'a', 'd'])
  expect(ids('alphabetical')).toEqual(['b', 'a', 'c', 'd'])
  expect(ids('original')).toEqual(['a', 'b', 'c', 'd'])
})

const submission: SubmissionWithRefs = {
  fk_team_id: 'red', fk_item_id: 'a', submission_status: 'Submitted', kind: 'photo',
  rejection_reason: null,
  fk_player_id: 'other', fk_last_judge_id: null, created_at: '', last_modified: null,
  submission_id: 's', revision: '', media_path: null, teams: null, players: null,
}
const hide = { ...defaultFilters, hideCompleted: true }

it('optionally hides team submissions and approvals, keeping rejected and empty clues', () => {
  const rows: SubmissionWithRefs[] = [
    submission,
    { ...submission, fk_item_id: 'b', kind: 'video', submission_status: 'Rejected' },
    { ...submission, fk_item_id: 'c', kind: 'checkoff', submission_status: 'Approved' },
  ]
  const mine = new Map(rows.map(row => [row.fk_item_id, row]))
  expect(filterClues(items, mine, defaultFilters)).toEqual([items[1], items[0], items[2], items[3]])
  expect(filterClues(items, mine, hide)).toEqual([items[1], items[3]])
})

it('hides IRL clues marked Found', () => {
  const found: SubmissionWithRefs = { ...submission, fk_item_id: 'd', kind: 'checkoff' }
  expect(filterClues(items, new Map([['d', found]]), hide)).toEqual(items.slice(0, 3))
})

it('pins rejected clues and sorts each group stably', () => {
  const mine = new Map<string, SubmissionWithRefs>([
    ['b', { ...submission, fk_item_id: 'b', kind: 'video', submission_status: 'Rejected' }],
    ['c', { ...submission, fk_item_id: 'c', submission_status: 'Rejected' }],
  ])
  const ids = (sort: typeof defaultFilters.sort) =>
    filterClues(items, mine, { ...defaultFilters, sort }).map(item => item.item_id)
  expect(ids('highest')).toEqual(['c', 'b', 'a', 'd'])
  expect(ids('lowest')).toEqual(['b', 'c', 'a', 'd'])
  expect(ids('alphabetical')).toEqual(['b', 'c', 'a', 'd'])
  expect(ids('original')).toEqual(['b', 'c', 'a', 'd'])
})

it('bypasses all filters for a rejected IRL clue until cleared or resubmitted', () => {
  const rejected: SubmissionWithRefs = {
    ...submission, fk_item_id: 'd', kind: 'checkoff', submission_status: 'Rejected',
  }
  const mine = new Map([['d', rejected]])
  const visible = () => filterClues(items, mine, { ...hide, types: ['Video'], search: 'Bell' })
  expect(visible()).toEqual([items[3], items[1]])
  mine.delete('d')
  expect(visible()).toEqual([items[1]])
  mine.set('d', { ...rejected, submission_status: 'Submitted' })
  expect(visible()).toEqual([items[1]])
})

const player = { player_id: 'p', player_name: 'Pat', fk_team_id: 'red', teams: null }

it('removes saved Any selections while retaining the other preferences', async () => {
  const preferences = { search: 'car', hideCompleted: true, sort: 'lowest' }
  let saved = JSON.stringify({ ...preferences, types: ['Photo', 'Any', 'IRL'] })
  vi.stubGlobal('sessionStorage', {
    getItem: () => saved, setItem: (_key: string, value: string) => { saved = value },
  })
  const render = mountFilters()
  const expected = { ...preferences, types: ['Photo', 'IRL'] }
  expect((await render(player)).filters).toEqual(expected)
  expect(JSON.parse(saved)).toEqual(expected)
  saved = JSON.stringify({ ...preferences, types: ['Any'] })
  expect((await render(player, 'remount')).filters).toEqual({ ...preferences, types: [] })
})

it('restores settings on remount and clears only the departing player and team', async () => {
  const store = new Map<string, string>()
  vi.stubGlobal('sessionStorage', {
    getItem: store.get.bind(store), setItem: store.set.bind(store), removeItem: store.delete.bind(store),
  })
  const render = mountFilters()
  const first = await render(player)
  await act(async () => {
    first.setFilters(hide)
    first.setFilters(prev => ({ ...prev, search: 'car' }))
  })
  const saved = { ...hide, search: 'car' }
  expect((await render(player, 'remount')).filters).toEqual(saved)
  const blue = { ...player, fk_team_id: 'blue' }
  expect((await render(blue)).filters).toEqual(defaultFilters)
  const other = await render({ ...player, player_id: 'q' })
  expect(other.filters).toEqual(defaultFilters)
  await act(async () => other.setFilters(hide))
  clearHuntFilters(player)
  expect((await render(player)).filters).toEqual(defaultFilters)
  expect((await render({ ...player, player_id: 'q' })).filters).toEqual(hide)
})

it('keeps filters usable when session storage is unavailable', async () => {
  vi.stubGlobal('sessionStorage', undefined)
  const render = mountFilters()
  const first = await render(player)
  expect(first.filters).toEqual(defaultFilters)
  await act(async () => first.setFilters(hide))
  expect((await render(player)).filters).toEqual(hide)
  clearHuntFilters(player)
})

function mountFilters() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('document', Object.assign(new EventTarget(), { nodeType: 9 }))
  vi.stubGlobal('window', { document, HTMLIFrameElement: class {} })
  const root = createRoot(document)
  onTestFinished(async () => {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  })
  let current!: ReturnType<typeof useHuntFilters>
  function Probe({ member }: { member: TeamMember }) {
    current = useHuntFilters(member)
    return null
  }
  return async (member: TeamMember, key = 'initial') => {
    await act(async () => root.render(createElement(Probe, { member, key })))
    return current
  }
}
