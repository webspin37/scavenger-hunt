import { useEffect, useState } from 'react'
import {
  ITEM_TYPE, ITEM_TYPE_ORDER, STATUS, countsForScore,
  type Item, type ItemType, type SubmissionWithRefs, type TeamMember,
} from '../types'

export type HuntFilters = {
  search: string
  hideCompleted: boolean
  sort: 'original' | 'highest' | 'lowest' | 'alphabetical'
  types: Exclude<ItemType, typeof ITEM_TYPE.any>[]
}

export const defaultFilters: HuntFilters = {
  search: '', hideCompleted: false, sort: 'original', types: [],
}

export function filterClues(
  items: readonly Item[],
  mine: ReadonlyMap<string, SubmissionWithRefs>,
  filters: HuntFilters,
): Item[] {
  const search = filters.search.trim().toLowerCase()
  const rejected: Item[] = []
  const matching: Item[] = []
  for (const item of items) {
    const submission = mine.get(item.item_id)
    if (submission?.submission_status === STATUS.rejected) {
      rejected.push(item)
      continue
    }
    if (filters.types.length && item.item_type !== ITEM_TYPE.any && !filters.types.includes(item.item_type)) continue
    if (search && !item.item_name.toLowerCase().includes(search)) continue
    if (filters.hideCompleted && submission && countsForScore(submission)) continue
    matching.push(item)
  }
  return sortClues(rejected, filters.sort).concat(sortClues(matching, filters.sort))
}

function sortClues(visible: Item[], sort: HuntFilters['sort']) {
  switch (sort) {
    case 'original': return visible
    case 'highest': return visible.sort((a, b) => b.item_points - a.item_points)
    case 'lowest': return visible.sort((a, b) => a.item_points - b.item_points)
    case 'alphabetical':
      return visible.sort((a, b) => a.item_name.localeCompare(b.item_name, undefined, { sensitivity: 'base' }))
  }
}

export function useHuntFilters(player: TeamMember) {
  const key = storageKey(player)
  const [previousKey, setPreviousKey] = useState(key)
  const [filters, setFilters] = useState(() => readFilters(key))
  if (previousKey !== key) {
    setPreviousKey(key)
    setFilters(readFilters(key))
  }

  useEffect(() => {
    try {
      sessionStorage.setItem(key, JSON.stringify(filters))
    } catch {
      return
    }
  }, [key, filters])

  return { filters, setFilters }
}

export function clearHuntFilters(player: TeamMember) {
  try {
    sessionStorage.removeItem(storageKey(player))
  } catch {
    return
  }
}

function storageKey(player: TeamMember) {
  return `hunt:filters:${player.player_id}:${player.fk_team_id}`
}

function readFilters(key: string): HuntFilters {
  try {
    const raw = sessionStorage.getItem(key)
    if (!raw) return defaultFilters
    const saved = JSON.parse(raw)
    if (typeof saved?.search === 'string' && typeof saved.hideCompleted === 'boolean' &&
        ['original', 'highest', 'lowest', 'alphabetical'].includes(saved.sort) &&
        Array.isArray(saved.types) && saved.types.every((type: ItemType) => ITEM_TYPE_ORDER.includes(type))) {
      return { ...saved, types: saved.types.filter((type: ItemType) => type !== ITEM_TYPE.any) }
    }
  } catch {
    return defaultFilters
  }
  return defaultFilters
}
