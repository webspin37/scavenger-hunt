import { beforeEach, expect, it, vi } from 'vitest'
import { CONNECTION_UNSURE } from './requests'
import { fetchSession, sessionActions } from './session'

const sb = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }))
vi.mock('../supabase', () => ({ sb }))

const team = { team_id: 'red', team_name: 'Red' }
const player = {
  player_id: 'u', player_name: 'Ian', fk_team_id: 'red', teams: team,
}
const judge = { judge_id: 'u' }
const offline = new Error('offline')

beforeEach(() => {
  sb.from.mockReset()
  sb.rpc.mockReset()
})

it('asks the player to refresh after a lost join response without replaying the join', async () => {
  sb.rpc.mockResolvedValueOnce({ error: { code: '', message: 'TypeError: Failed to fetch' } })
  expect(await joinError()).toBe(CONNECTION_UNSURE)
  expect(sb.rpc).toHaveBeenCalledTimes(1)
})

it('asks the player to refresh when the join request throws offline', async () => {
  sb.rpc.mockRejectedValueOnce(offline)
  expect(await joinError()).toBe(CONNECTION_UNSURE)
})

it('asks the player to check a rejected team code', async () => {
  sb.rpc.mockResolvedValueOnce({ error: { code: '23514' } })
  expect(await joinError()).toBe('Couldn’t join that team. Check the code and try again.')
})

async function joinError() {
  const setErr = vi.fn()
  const { join } = sessionActions({
    screen: 'join', setErr, setScreen: vi.fn(), loadMe: vi.fn(),
    ensureSession: async () => ({ id: 'u', signal: new AbortController().signal }),
  })
  await join('Ian', 'red')
  return setErr.mock.calls[0]?.[0]
}

it('reads the player and team together, separately from judges', async () => {
  const players = lookup(player)
  const judges = lookup(null)
  const session = await fetchSession('u')

  expect(sb.from.mock.calls).toEqual([['players'], ['judges']])
  expect(players.select).toHaveBeenCalledWith(
    'player_id, player_name, fk_team_id, teams(team_id, team_name)',
  )
  expect(players.eq).toHaveBeenCalledWith('player_id', 'u')
  expect(judges.eq).toHaveBeenCalledWith('judge_id', 'u')
  expect(session).toEqual({ role: 'player', player })
})

it('allows a guest to join', async () => {
  lookup(null)
  lookup(null)
  expect(await fetchSession('u')).toBeNull()
})

it('recognizes a judge', async () => {
  lookup(null)
  lookup(judge)
  expect(await fetchSession('u')).toEqual({ role: 'judge', judgeId: 'u' })
})

it('reports conflicting memberships even when the team name is hidden', async () => {
  lookup({ ...player, teams: null })
  lookup(judge)
  expect(await fetchSession('u')).toBe('conflict')
})

it('rejects the profile if either row belongs to another user', async () => {
  lookup(player)
  lookup({ judge_id: 'other' })
  expect(await fetchSession('u')).toBe('error')
  lookup({ ...player, player_id: 'other' })
  lookup(judge)
  expect(await fetchSession('u')).toBe('error')
})

it('discards judge access on a player lookup error', async () => {
  lookup(null, offline)
  lookup(judge)
  expect(await fetchSession('u')).toBe('error')
})

it('discards team membership on a judge lookup error', async () => {
  lookup(player)
  lookup(null, offline)
  expect(await fetchSession('u')).toBe('error')
})

function lookup(data: unknown, error: Error | null = null) {
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: async () => ({ data, error }),
  }
  sb.from.mockReturnValueOnce(query)
  return query
}
