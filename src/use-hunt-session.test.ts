import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { SUBMISSIONS_CLOSED } from './hunt-clock'
import * as captures from './hunt/upload-drafts'
import { ITEM_TYPE, STATUS } from './types'
import { JUDGES_ONLY, PERMISSION_ERR, TIMING_CONFLICT, useHunt, type Hunt } from './use-hunt'

const sb = vi.hoisted(() => ({
  auth: {
    getSession: vi.fn().mockResolvedValue({
      data: { session: { user: { id: 'u' } } }, error: null,
    }),
    signOut: vi.fn().mockResolvedValue({ error: null }),
    signInAnonymously: vi.fn(),
    onAuthStateChange: vi.fn().mockReturnValue({
      data: { subscription: { unsubscribe: vi.fn() } },
    }),
  },
  from: vi.fn(),
  storage: { from: vi.fn() },
  rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
  channel: vi.fn().mockImplementation(() => ({
    on: vi.fn().mockReturnThis(), subscribe: vi.fn().mockReturnThis(),
  })),
  removeChannel: vi.fn(),
}))
vi.mock('./supabase', () => ({ sb }))

const team = { team_id: 'red', team_name: 'Red' }
const player = {
  player_id: 'u', player_name: 'Ian', fk_team_id: 'red', teams: team,
}
const judge = { judge_id: 'u' }
const profileError = 'Couldn’t load your profile. Refresh and try again.'
const signInError = 'Couldn’t sign in. Refresh and try again.'
const offline = new Error('offline')
const signedOut = { data: { session: null }, error: null }
const schedule = vi.fn<(callback: () => void, delay: number) => void>()
const leaf = { item_id: 'leaf', item_name: 'Leaf', item_type: ITEM_TYPE.any, item_points: 1, sort_by: 1 }
const activeClock = {
  strategy_minutes: 0, active_minutes: 120, grace_minutes: 5,
  started_at: '2026-12-16T15:00:00.123456+00:00', ended_at: null,
  paused_at: null, paused_ms: 0, server_now: '2026-12-16T15:10:00+00:00',
}
const endedClock = { ...activeClock, ended_at: activeClock.server_now }
const elapsedClock = { ...activeClock, server_now: '2026-12-16T17:06:00+00:00' }
const waitingClock = { ...activeClock, started_at: null }
const restartedClock = { ...activeClock, started_at: '2026-12-16T15:00:00.123457+00:00' }

beforeEach(() => { vi.clearAllMocks() })

it('takes a guest to join without an error or game data', async () => {
  const db = tables()
  const hunt = await mountHunt()
  expect(sb.auth.getSession).toHaveBeenCalledOnce()
  expect(sb.auth.signInAnonymously).not.toHaveBeenCalled()
  expect(hunt()).toMatchObject({ screen: 'join', session: null })
  expect(hunt().notifications.error).toBe('')
  expect(db.submissions.select).not.toHaveBeenCalled()
  expect(db.teams.select).not.toHaveBeenCalled()
})

it('limits the player to team rows and submission actions', async () => {
  const db = tables()
  db.players = query(player)
  const red = { fk_team_id: 'red' }
  const blue = { fk_team_id: 'blue' }
  db.submissions = query([blue, red])
  const hunt = await mountHunt()
  const { session } = hunt()
  expect(session).toMatchObject({
    role: 'player', player,
    submissions: { rows: [red], uploadPhoto: expect.any(Function), remove: expect.any(Function) },
  })
  expect(session).not.toHaveProperty('teams')
  expect(session).not.toHaveProperty('judgeId')
  expect(session?.clock).not.toHaveProperty('start')
  expect(session?.clock).not.toHaveProperty('startedAt')
  expect(session?.clock).not.toHaveProperty('end')
  expect(session?.submissions).not.toHaveProperty('review')
  expect(session?.submissions).toHaveProperty('drafts.rows', [])
  expect(db.teams.select).not.toHaveBeenCalled()
})

it('gives judges all teams, review, and timing controls without player writes', async () => {
  const db = tables()
  db.judges = query(judge)
  const rows = [{ fk_team_id: 'red' }, { fk_team_id: 'blue' }]
  db.submissions = query(rows)
  const hunt = await mountHunt()
  const { session } = hunt()
  expect(session).toMatchObject({
    role: 'judge', judgeId: 'u', teams: [team],
    clock: { start: expect.any(Function), end: expect.any(Function), startedAt: null },
    submissions: { rows, review: expect.any(Function) },
  })
  expect(session).not.toHaveProperty('player')
  expect(session?.clock).not.toHaveProperty('reset')
  expect(session?.clock).not.toHaveProperty('saveTiming')
  expect(session?.submissions).not.toHaveProperty('uploadPhoto')
  expect(session?.submissions).not.toHaveProperty('checkOff')
  expect(session?.submissions).not.toHaveProperty('remove')
  expect(session?.submissions).not.toHaveProperty('drafts')
})

it.each(['player', 'judge'] as const)('refreshes %s data without resolving the session again', async role => {
  const db = tables()
  if (role === 'player') db.players = query(player)
  else db.judges = query(judge)
  const hunt = await mountHunt()
  const channel = liveChannel('subs')
  const [,, refresh] = channel.on.mock.calls[0]
  expect(channel.on).toHaveBeenCalledExactlyOnceWith('postgres_changes', expect.objectContaining({ table: 'submissions' }), refresh)
  refresh()
  const [run, delay] = schedule.mock.calls[0]
  expect(delay).toBe(300)
  const red = { fk_team_id: 'red' }
  const blue = { fk_team_id: 'blue' }
  db.submissions.order.mockResolvedValueOnce({ data: [red, blue], error: null })
  await act(async () => run())
  const visible = role === 'player' ? [red] : [red, blue]
  expect(hunt().session?.submissions.rows).toEqual(visible)
  expect(db.teams.select).toHaveBeenCalledTimes(role === 'player' ? 0 : 2)
  expect(db.players.select).toHaveBeenCalledOnce()
  expect(db.judges.select).toHaveBeenCalledOnce()
  const [changed] = sb.auth.onAuthStateChange.mock.calls[0]
  await act(async () => changed('SIGNED_OUT', null))
  expect(sb.removeChannel).toHaveBeenCalledWith(channel)
  expect(hunt().session).toBeNull()
})

it('catches an IRL rejection between the first load and the first subscription', async () => {
  const db = tables()
  db.players = query(player)
  db.items = query([{ ...leaf, item_type: ITEM_TYPE.irl }])
  const found = {
    fk_team_id: 'red', fk_item_id: leaf.item_id, kind: 'checkoff', media_path: null,
    submission_status: STATUS.submitted, rejection_reason: null, revision: 'found',
  }
  db.submissions = query([found])
  const hunt = await mountHunt()
  expect(hunt().session?.submissions.rows).toEqual([found])

  const rejected = {
    ...found, submission_status: STATUS.rejected, rejection_reason: 'Wrong leaf', revision: 'reviewed',
  }
  db.submissions = query([rejected])
  const [status] = liveChannel('subs').subscribe.mock.calls[0]
  status('SUBSCRIBED')
  const [refresh, delay] = schedule.mock.calls[0]
  expect(delay).toBe(300)
  await act(async () => refresh())
  expect(hunt().session?.submissions.rows).toEqual([rejected])
})

it('catches an end between the first clock load and the first successful subscription', async () => {
  const { hunt, retry, lookup, upload } = await mountSavedVideo()
  const [status] = liveChannel('hunt').subscribe.mock.calls[0]
  sb.rpc.mockResolvedValueOnce({ data: [endedClock], error: null })
  await act(async () => status('SUBSCRIBED'))
  const { session } = hunt()
  if (session?.role !== 'player') throw new Error('Expected a player')
  expect(session.clock).toMatchObject({ started: true, phase: 'closed', open: false })
  expect(session.submissions.drafts?.rows[0]).toMatchObject({ canRetry: false, message: SUBMISSIONS_CLOSED })
  expect(await session.submissions.checkOff(leaf)).toBe(SUBMISSIONS_CLOSED)
  expect(await retry()).toBe(SUBMISSIONS_CLOSED)
  expect(lookup).not.toHaveBeenCalled()
  expect(upload).not.toHaveBeenCalled()
})

it.each(['online', 'rejoin'])('catches a missed pause and score changes after %s while visible', async event => {
  const db = tables()
  db.players = query(player)
  const clock = openClock()
  const hunt = await mountHunt()
  expect(hunt().session?.clock).toMatchObject({ open: true })
  const [huntStatus] = liveChannel('hunt').subscribe.mock.calls[0]
  const [subsStatus] = liveChannel('subs').subscribe.mock.calls[0]
  sb.rpc.mockResolvedValueOnce({ data: [clock], error: null })
  await act(async () => huntStatus('SUBSCRIBED'))
  subsStatus('SUBSCRIBED')
  expect(sb.rpc.mock.calls).toEqual([['hunt_state'], ['hunt_state']])
  const [initialRefresh] = schedule.mock.calls[0]
  await act(async () => initialRefresh())
  schedule.mockClear()

  sb.rpc.mockResolvedValueOnce({ data: [{ ...clock, paused_at: clock.server_now }], error: null })
  const rejected = { fk_team_id: 'red', submission_status: STATUS.rejected, rejection_reason: null }
  db.submissions = query([rejected])
  await act(async () => {
    if (event === 'online') window.dispatchEvent(new Event('online'))
    else {
      huntStatus('SUBSCRIBED')
      subsStatus('SUBSCRIBED')
    }
  })
  expect(hunt().session?.clock).toMatchObject({ open: false, paused: true })
  const [refresh] = schedule.mock.calls[0]
  await act(async () => refresh())
  expect(hunt().session?.submissions.rows).toEqual([rejected])
  expect(db.teams.select).not.toHaveBeenCalled()
  expect(sb.channel).toHaveBeenCalledTimes(2)
})

it('catches up judge teams after a failed first subscription and bounds a stream of changes', async () => {
  const db = tables()
  db.judges = query(judge)
  const hunt = await mountHunt()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(() => { vi.useRealTimers() })
  Object.assign(window, { setTimeout, clearTimeout })
  const channel = liveChannel('subs')
  const [status] = channel.subscribe.mock.calls[0]
  const [,, changed] = channel.on.mock.calls[0]
  const blue = { team_id: 'blue', team_name: 'Blue' }
  db.teams = query([team, blue])
  status('TIMED_OUT')
  status('SUBSCRIBED')
  await act(async () => vi.advanceTimersByTime(300))
  expect(hunt().session).toMatchObject({ teams: [team, blue] })

  for (let i = 0; i < 15; i++) {
    changed()
    await act(async () => vi.advanceTimersByTime(100))
  }
  expect(db.teams.select).toHaveBeenCalledTimes(2)
  changed()
  const [authChanged] = sb.auth.onAuthStateChange.mock.calls[0]
  await act(async () => authChanged('SIGNED_OUT', null))
  status('SUBSCRIBED')
  window.dispatchEvent(new Event('online'))
  await act(async () => vi.advanceTimersByTime(2000))
  expect(db.teams.select).toHaveBeenCalledTimes(2)
  expect(db.submissions.select).toHaveBeenCalledTimes(3)
})

it('blocks a conflicting profile until Leave starts a fresh session', async () => {
  const db = tables()
  db.players = query(player)
  db.judges = query(judge)
  const hunt = await mountHunt()
  expect(hunt()).toMatchObject({ screen: 'conflict', session: null })
  expect(db.submissions.select).not.toHaveBeenCalled()
  expect(db.teams.select).not.toHaveBeenCalled()
  expect(sb.channel).not.toHaveBeenCalledWith('subs')
  await act(async () => hunt().auth.join('Ian', 'red'))
  await act(async () => hunt().auth.judgeLogin('1234'))
  expect(sb.rpc).not.toHaveBeenCalledWith('join_team', expect.anything())
  expect(sb.rpc).not.toHaveBeenCalledWith('judge_login', expect.anything())

  sb.auth.signOut.mockResolvedValueOnce({ error: offline })
  await act(async () => { expect(await hunt().auth.leave()).toContain('Couldn’t sign out') })
  expect(hunt().screen).toBe('conflict')
  expect(sb.auth.signInAnonymously).not.toHaveBeenCalled()

  const fresh = { data: { session: { user: { id: 'fresh' } } }, error: null }
  sb.auth.signInAnonymously.mockResolvedValueOnce(fresh)
  await act(async () => { expect(await hunt().auth.leave()).toBeNull() })
  expect(hunt()).toMatchObject({ screen: 'join', session: null })
  sb.auth.getSession.mockResolvedValueOnce(fresh)
  db.players = query({ ...player, player_id: 'fresh' })
  db.judges = query(null)
  await act(async () => hunt().auth.join('Ian', 'red'))
  expect(hunt().session).toMatchObject({ role: 'player', player: { player_id: 'fresh' } })
})

it.each(['player', 'judge'] as const)('preserves a conflict after a successful %s sign-in', async role => {
  const db = tables()
  const hunt = await mountHunt()
  db.players = query(player)
  db.judges = query(judge)
  sb.rpc.mockResolvedValueOnce({ data: true, error: null })
  if (role === 'player') await act(async () => hunt().auth.join('Ian', 'red'))
  else await act(async () => hunt().auth.judgeLogin('1234'))
  expect(hunt()).toMatchObject({ screen: 'conflict', session: null })
  expect(db.submissions.select).not.toHaveBeenCalled()
})

it('uses the new anonymous session for both startup role lookups', async () => {
  const db = tables()
  sb.auth.getSession.mockResolvedValueOnce(signedOut)
  sb.auth.signInAnonymously.mockImplementationOnce(async () => {
    const session = { user: { id: 'anonymous' } }
    const [changed] = sb.auth.onAuthStateChange.mock.calls[0]
    changed('SIGNED_IN', session)
    return { data: { session }, error: null }
  })
  const hunt = await mountHunt()
  expect(sb.auth.getSession).toHaveBeenCalledOnce()
  expect(sb.auth.signInAnonymously).toHaveBeenCalledOnce()
  expect(db.players.eq).toHaveBeenCalledWith('player_id', 'anonymous')
  expect(db.judges.eq).toHaveBeenCalledWith('judge_id', 'anonymous')
  expect(hunt().screen).toBe('join')
  expect(hunt().notifications.error).toBe('')
})

it('recovers anonymously when an expired session signs out during startup', async () => {
  const db = tables()
  const read = pending()
  sb.auth.getSession.mockReturnValueOnce(read.promise)
  sb.auth.signInAnonymously.mockResolvedValueOnce({
    data: { session: { user: { id: 'fresh' } } }, error: null,
  })
  const hunt = await mountHunt()
  const [changed] = sb.auth.onAuthStateChange.mock.calls[0]
  await act(async () => {
    changed('SIGNED_OUT', null)
    read.resolve(signedOut)
  })
  expect(sb.auth.signInAnonymously).toHaveBeenCalledOnce()
  expect(db.players.eq).toHaveBeenCalledWith('player_id', 'fresh')
  expect(hunt().screen).toBe('join')
  expect(hunt().notifications.error).toBe('')
})

it('waits for items before allowing a new user to join during startup', async () => {
  const db = tables()
  const items = pending()
  db.items.order.mockReturnValueOnce(items.promise)
  const hunt = await mountHunt()
  const [changed] = sb.auth.onAuthStateChange.mock.calls[0]
  const session = { user: { id: 'other' } }
  await act(async () => changed('SIGNED_IN', session))
  expect(hunt().screen).toBe('loading')
  await act(async () => hunt().auth.join('Ian', 'red'))
  await act(async () => hunt().auth.judgeLogin('1234'))
  expect(sb.auth.getSession).toHaveBeenCalledOnce()

  const clues = [{ item_id: 'leaf' }]
  await act(async () => items.resolve({ data: clues, error: null }))
  expect(db.players.select).not.toHaveBeenCalled()
  expect(hunt()).toMatchObject({ screen: 'join', session: null })
  sb.auth.getSession.mockResolvedValueOnce({ data: { session }, error: null })
  db.players = query({ ...player, player_id: 'other' })
  await act(async () => hunt().auth.join('Ian', 'red'))
  expect(hunt()).toMatchObject({ screen: 'app', session: { role: 'player', items: clues } })
})

it('keeps the item load error when the user changes during startup', async () => {
  const db = tables()
  const items = pending()
  db.items.order.mockReturnValueOnce(items.promise)
  const hunt = await mountHunt()
  const [changed] = sb.auth.onAuthStateChange.mock.calls[0]
  await act(async () => changed('SIGNED_OUT', null))
  expect(hunt().screen).toBe('loading')
  await act(async () => changed('SIGNED_IN', { user: { id: 'other' } }))
  await act(async () => items.resolve({ error: offline }))
  await act(async () => changed('SIGNED_OUT', null))
  await act(async () => hunt().auth.join('Ian', 'red'))
  expect(hunt().screen).toBe('error')
  expect(hunt().notifications.error).toBe(
    'Couldn’t load the hunt. Refresh and try again.',
  )
  expect(db.players.select).not.toHaveBeenCalled()
})

it('reads the current session once per join and judge login', async () => {
  const db = tables()
  const hunt = await mountHunt()
  sb.auth.getSession.mockResolvedValueOnce({
    data: { session: { user: { id: 'new' } } }, error: null,
  })
  await act(async () => hunt().auth.join('Ian', 'red'))
  expect(sb.auth.getSession).toHaveBeenCalledTimes(2)
  expect(db.players.eq).toHaveBeenCalledWith('player_id', 'new')
  expect(db.judges.eq).toHaveBeenLastCalledWith('judge_id', 'new')
  expect(hunt().notifications.error).toContain('your team did not load')

  sb.auth.getSession.mockResolvedValueOnce(signedOut)
  sb.auth.signInAnonymously.mockResolvedValueOnce({
    data: { session: { user: { id: 'anonymous' } } }, error: null,
  })
  db.judges = query({ judge_id: 'anonymous' })
  sb.rpc.mockResolvedValueOnce({ data: true, error: null })
  await act(async () => hunt().auth.judgeLogin('1234'))
  expect(sb.auth.getSession).toHaveBeenCalledTimes(3)
  expect(sb.auth.signInAnonymously).toHaveBeenCalledOnce()
  expect(db.players.eq).toHaveBeenCalledWith('player_id', 'anonymous')
  expect(db.judges.eq).toHaveBeenCalledWith('judge_id', 'anonymous')
  expect(hunt().session).toMatchObject({ role: 'judge', judgeId: 'anonymous' })
  expect(hunt().notifications.error).toBe('')
})

it('stops before loading the hunt when anonymous sign-in has no session', async () => {
  const db = tables()
  sb.auth.getSession.mockResolvedValueOnce(signedOut)
  sb.auth.signInAnonymously.mockResolvedValueOnce(signedOut)
  const hunt = await mountHunt()
  expect(sb.auth.getSession).toHaveBeenCalledOnce()
  expect(hunt().screen).toBe('error')
  expect(hunt().notifications.error).toBe(signInError)
  expect(db.items.select).not.toHaveBeenCalled()
  expect(db.players.select).not.toHaveBeenCalled()
  expect(db.judges.select).not.toHaveBeenCalled()
})

it('stays on join when a new sign-in fails before the PIN check', async () => {
  tables()
  const hunt = await mountHunt()
  sb.auth.getSession.mockResolvedValueOnce(signedOut)
  sb.auth.signInAnonymously.mockRejectedValueOnce(offline)
  await act(async () => hunt().auth.judgeLogin('1234'))
  expect(sb.auth.getSession).toHaveBeenCalledTimes(2)
  expect(sb.rpc).not.toHaveBeenCalledWith('judge_login', expect.anything())
  expect(hunt()).toMatchObject({ screen: 'join', session: null })
  expect(hunt().notifications.error).toBe(signInError)
})

it('keeps a newer sign-in when a pending session read returns signed out', async () => {
  tables()
  const hunt = await mountHunt()
  const session = pending()
  sb.auth.getSession.mockReturnValueOnce(session.promise)
  const [changed] = sb.auth.onAuthStateChange.mock.calls[0]
  await act(async () => {
    const joining = hunt().auth.join('Ian', 'red')
    changed('SIGNED_IN', { user: { id: 'other' } })
    session.resolve(signedOut)
    await joining
  })
  expect(sb.auth.signInAnonymously).not.toHaveBeenCalled()
  expect(sb.rpc).not.toHaveBeenCalledWith('join_team', expect.anything())
  expect(hunt().notifications.error).toBe(signInError)
})

it('drops a pending join when the signed-in user changes', async () => {
  const db = tables()
  const hunt = await mountHunt()
  const join = pending()
  sb.rpc.mockReturnValueOnce(join.promise)
  let joining!: Promise<void>
  await act(async () => { joining = hunt().auth.join('Ian', 'red') })
  db.players = query(player)
  const [changed] = sb.auth.onAuthStateChange.mock.calls[0]
  await act(async () => {
    changed('SIGNED_IN', { user: { id: 'other' } })
    join.resolve({ error: null })
    await joining
  })
  expect(db.players.select).not.toHaveBeenCalled()
  expect(hunt()).toMatchObject({ screen: 'join', session: null })
  expect(hunt().notifications.error).toBe(profileError)
})

it('discards both role reads if sign-out happens before they finish', async () => {
  const db = tables()
  const result = pending()
  db.players = query(player)
  db.judges.maybeSingle.mockReturnValueOnce(result.promise)
  const hunt = await mountHunt()
  const [changed] = sb.auth.onAuthStateChange.mock.calls[0]
  await act(async () => {
    changed('SIGNED_OUT', null)
    result.resolve({ data: judge, error: null })
  })
  expect(hunt()).toMatchObject({ screen: 'join', session: null })
  expect(hunt().notifications.error).toBe(profileError)
  expect(db.submissions.select).not.toHaveBeenCalled()
  expect(db.teams.select).not.toHaveBeenCalled()
  expect(hunt()).not.toHaveProperty('clock.pause')
})

it.each(['submissions', 'teams'] as const)(
  'skips late %s results after the judge signs out', async table => {
    const db = tables()
    db.judges = query(judge)
    const result = pending()
    const read = db[table].order
    read.mockReturnValueOnce(result.promise)
    const hunt = await mountHunt()
    expect(read).toHaveBeenCalledOnce()
    const [changed] = sb.auth.onAuthStateChange.mock.calls[0]
    await act(async () => {
      changed('SIGNED_OUT', null)
      result.resolve({ data: [{ id: 'previous' }], error: null })
    })
    expect(hunt()).toMatchObject({ screen: 'join', session: null })
    expect(sb.channel).not.toHaveBeenCalledWith('subs')
  },
)

it('waits for the team list before opening the app for a judge', async () => {
  const db = tables()
  db.judges = query(judge)
  const teams = pending()
  db.teams.order.mockReturnValueOnce(teams.promise)
  const hunt = await mountHunt()
  expect(hunt()).toMatchObject({ screen: 'loading', session: null })

  const [changed] = sb.auth.onAuthStateChange.mock.calls[0]
  await act(async () => changed('TOKEN_REFRESHED', { user: { id: 'u' } }))
  await act(async () => teams.resolve({ data: [team], error: null }))
  expect(hunt().session).toMatchObject({ role: 'judge', judgeId: 'u', teams: [team] })
})

it('loads judge data in order and preserves submission errors', async () => {
  const db = tables()
  db.judges = query(judge)
  const submissions = pending()
  db.submissions.order.mockReturnValueOnce(submissions.promise)
  const hunt = await mountHunt()
  expect(db.teams.order).not.toHaveBeenCalled()
  expect(hunt().screen).toBe('loading')

  await act(async () => submissions.resolve({ error: offline }))
  expect(db.teams.order).toHaveBeenCalledOnce()
  expect(hunt().session).toMatchObject({ role: 'judge', judgeId: 'u', teams: [team] })
  expect(hunt().notifications.error).toBe(
    'Couldn’t load submissions. Check your connection and try again.',
  )
})

it('opens the app by team ID when the team name is hidden', async () => {
  const db = tables()
  const member = { ...player, teams: null }
  db.players = query(member)
  const hunt = await mountHunt()
  expect(hunt().session).toMatchObject({ role: 'player', player: member })
  expect(hunt().notifications.error).toBe('')
  expect(db.submissions.select).toHaveBeenCalledOnce()
  expect(db.teams.select).not.toHaveBeenCalled()
})

it('reports a judge team list error separately from access', async () => {
  const db = tables()
  db.judges = query(judge)
  db.teams.order.mockResolvedValueOnce({ error: offline })
  const hunt = await mountHunt()
  expect(hunt().session).toMatchObject({ role: 'judge', judgeId: 'u' })
  expect(hunt().notifications.error).toBe(
    'Couldn’t load the team list. Refresh and try again.',
  )
})

it('keeps the team list after a rejected refresh until recovery', async () => {
  const db = tables()
  db.judges = query(judge)
  const hunt = await mountHunt()
  db.teams.order.mockRejectedValueOnce(offline)
  document.dispatchEvent(new Event('visibilitychange'))
  const [refresh] = schedule.mock.calls[0]
  await act(async () => refresh())
  expect(hunt().session).toMatchObject({ role: 'judge', teams: [team] })
  expect(hunt().notifications.error).toBe(
    'Couldn’t load the team list. Refresh and try again.',
  )

  const blue = { team_id: 'blue', team_name: 'Blue' }
  db.teams = query([blue, team])
  await act(async () => refresh())
  expect(hunt().session).toMatchObject({ teams: [blue, team] })
  expect(hunt().notifications.error).toBe('')
})

it('ignores a rejected team refresh after a newer load', async () => {
  const db = tables()
  db.judges = query(judge)
  const hunt = await mountHunt()
  const stale = pending()
  db.teams.order.mockReturnValueOnce(stale.promise)
  document.dispatchEvent(new Event('visibilitychange'))
  const [refresh] = schedule.mock.calls[0]
  await act(async () => refresh())
  await act(async () => refresh())
  await act(async () => stale.reject(offline))
  expect(hunt().notifications.error).toBe('')
})

it('blocks team access until a failed judge read succeeds', async () => {
  const db = tables()
  db.players = query(player)
  db.judges.maybeSingle.mockResolvedValueOnce({ error: offline })
  const hunt = await mountHunt()
  expect(hunt()).toMatchObject({ screen: 'join', session: null })
  expect(hunt().notifications.error).toBe(profileError)
  expect(db.submissions.select).not.toHaveBeenCalled()
  expect(db.teams.select).not.toHaveBeenCalled()
  expect(hunt()).not.toHaveProperty('clock.pause')

  await act(async () => hunt().auth.join('Ian', 'red'))
  expect(hunt().session).toMatchObject({ role: 'player', player })
  expect(hunt().notifications.error).toBe('')
  expect(db.submissions.select).toHaveBeenCalledOnce()
  expect(db.teams.select).not.toHaveBeenCalled()
})

it('sends the rejection and reason in one update after judge login', async () => {
  const db = tables()
  const hunt = await mountHunt()
  db.judges = query(judge)
  sb.rpc.mockResolvedValueOnce({ data: true, error: null })
  await act(async () => hunt().auth.judgeLogin('1234'))
  const { session } = hunt()
  expect(session).toMatchObject({ role: 'judge', judgeId: 'u' })
  if (session?.role !== 'judge') throw new Error('Expected a judge')
  const { submissions } = session
  await act(async () => {
    const result = await submissions.review(
      submissions.rows[0], STATUS.rejected, '  No leaf in the picture.  ',
    )
    expect(result).toBeNull()
  })
  expect(db.submissions.update).toHaveBeenCalledExactlyOnceWith({
    submission_status: STATUS.rejected, rejection_reason: 'No leaf in the picture.',
  })
  expect(db.submissions.eq).toHaveBeenCalledWith('revision', 'photo-v1')
})

it('requires a verified judge row even after the PIN is accepted', async () => {
  const db = tables()
  const hunt = await mountHunt()
  sb.rpc.mockResolvedValueOnce({ data: true, error: null })
  await act(async () => hunt().auth.judgeLogin('1234'))
  expect(hunt()).toMatchObject({ screen: 'join', session: null })
  expect(hunt().notifications.error).toContain('judge access did not load')
  expect(db.teams.select).not.toHaveBeenCalled()
})

it.each(['player', 'judge'] as const)('clears the %s before completing anonymous sign-in', async role => {
  const db = tables()
  if (role === 'player') db.players = query(player)
  else db.judges = query(judge)
  const hunt = await mountHunt()
  expect(hunt().session?.role).toBe(role)

  const signOut = pending()
  const signIn = pending()
  sb.auth.signOut.mockReturnValueOnce(signOut.promise)
  sb.auth.signInAnonymously.mockReturnValueOnce(signIn.promise)
  let leaving!: Promise<string | null>
  await act(async () => { leaving = hunt().auth.leave() })
  expect(hunt().session?.role).toBe(role)
  await act(async () => signOut.resolve({ error: null }))
  expect(hunt()).toMatchObject({ screen: 'loading', session: null })
  await act(async () => signIn.resolve({ error: null }))
  expect(await leaving).toBeNull()
  expect(hunt().screen).toBe('join')
})

it('recovers on join when SIGNED_OUT precedes a failed sign-out response', async () => {
  const purge = vi.spyOn(captures, 'purgeCaptures')
  onTestFinished(() => { purge.mockRestore() })
  const db = tables()
  db.players = query(player)
  const hunt = await mountHunt()
  const signOut = pending()
  sb.auth.signOut.mockReturnValueOnce(signOut.promise)
  let leaving!: Promise<string | null>
  await act(async () => { leaving = hunt().auth.leave() })
  const [changed] = sb.auth.onAuthStateChange.mock.calls[0]
  await act(async () => changed('SIGNED_OUT', null))
  expect(hunt().session).toBeNull()
  await act(async () => {
    signOut.resolve({ error: offline })
    await leaving
  })
  expect(hunt()).toMatchObject({ screen: 'join', session: null })
  expect(hunt().notifications.error).not.toBe('')
  expect(purge).not.toHaveBeenCalled()
})

it('purges captures only after sign-out succeeds', async () => {
  const purge = vi.spyOn(captures, 'purgeCaptures')
  onTestFinished(() => { purge.mockRestore() })
  const db = tables()
  db.players = query(player)
  const hunt = await mountHunt()
  sb.auth.signOut.mockResolvedValueOnce({ error: offline })
  await act(async () => { await hunt().auth.leave() })
  expect(hunt().session?.role).toBe('player')
  expect(purge).not.toHaveBeenCalled()

  const signOut = pending()
  sb.auth.signOut.mockReturnValueOnce(signOut.promise)
  sb.auth.signInAnonymously.mockResolvedValueOnce({ error: null })
  const [changed] = sb.auth.onAuthStateChange.mock.calls[0]
  let leaving!: Promise<string | null>
  await act(async () => { leaving = hunt().auth.leave(); changed('SIGNED_OUT', null) })
  expect(purge).not.toHaveBeenCalled()
  await act(async () => { signOut.resolve({ error: null }); await leaving })
  expect(purge).toHaveBeenCalledExactlyOnceWith(player.player_id)
})

it.each(['account switch', 'expiry'])('keeps captures private to their owner across an %s', async event => {
  vi.stubGlobal('indexedDB', undefined)
  const purge = vi.spyOn(captures, 'purgeCaptures')
  onTestFinished(async () => {
    purge.mockRestore()
    await captures.purgeCaptures(player.player_id)
  })
  const db = tables()
  db.players = query(player)
  db.items = query([leaf])
  openClock()
  const hunt = await mountHunt()
  const owner = hunt().session
  if (owner?.role !== 'player') throw new Error('Expected a player')
  const video = new File(['private clip'], 'leaf.mp4', { type: 'video/mp4' })
  await act(async () => { await owner.submissions.uploadVideo(leaf, video) })
  const [changed] = sb.auth.onAuthStateChange.mock.calls[0]
  await act(async () => changed('TOKEN_REFRESHED', { user: { id: player.player_id } }))
  expect(hunt().session?.submissions).toHaveProperty('drafts.rows.0.file', video)

  if (event === 'expiry') await act(async () => changed('SIGNED_OUT', null))
  await changeParticipant('another')
  expect(hunt().session).toBeNull()
  db.players = query({ ...player, player_id: 'another' })
  await act(async () => hunt().auth.join('Sam', 'red'))
  expect(hunt().session).toMatchObject({
    player: { player_id: 'another' }, submissions: { drafts: { rows: [] } },
  })

  await changeParticipant(player.player_id)
  db.players = query(player)
  await act(async () => hunt().auth.join('Ian', 'red'))
  expect(hunt().session?.submissions).toHaveProperty('drafts.rows.0.file', video)
  expect(purge).not.toHaveBeenCalled()
})

it('preserves an active participant after sign-out fails and honors a later SIGNED_OUT', async () => {
  const db = tables()
  db.judges = query(judge)
  const hunt = await mountHunt()
  sb.auth.signOut.mockRejectedValueOnce(offline)
  await act(async () => { expect(await hunt().auth.leave()).toContain('Couldn’t sign out') })
  expect(hunt().session).toMatchObject({ role: 'judge', judgeId: 'u' })
  const [changed] = sb.auth.onAuthStateChange.mock.calls[0]
  await act(async () => changed('SIGNED_OUT', null))
  expect(hunt()).toMatchObject({ screen: 'join', session: null })
})

it('isolates pending checkoffs and item locks across players', async () => {
  const db = tables()
  db.players = query(player)
  db.submissions.maybeSingle.mockResolvedValue({ data: null, error: null })
  openClock()
  const hunt = await mountHunt()
  const first = hunt().session
  if (first?.role !== 'player') throw new Error('Expected a player')
  const a = pending()
  sb.rpc.mockReturnValueOnce(a.promise)
  let savingA!: Promise<string | null>
  await act(async () => { savingA = first.submissions.checkOff(leaf) })
  expect(hunt().session?.submissions).toMatchObject({ busy: { leaf: 'checkoff' } })

  await changeParticipant('second')
  db.players = query({ ...player, player_id: 'second' })
  await act(async () => hunt().auth.join('Sam', 'red'))
  const second = hunt().session
  if (second?.role !== 'player') throw new Error('Expected another player')
  expect(second.submissions.busy).toEqual({})
  const b = pending()
  sb.rpc.mockReturnValueOnce(b.promise)
  let savingB!: Promise<string | null>
  await act(async () => { savingB = second.submissions.checkOff(leaf) })
  expect(sb.rpc).toHaveBeenLastCalledWith('check_off_team_item', {
    p_item_id: leaf.item_id,
  })
  await act(async () => {
    a.resolve({ data: [], error: null })
    await savingA
  })
  expect(hunt().session?.submissions).toMatchObject({ busy: { leaf: 'checkoff' } })
  expect(await second.submissions.checkOff(leaf)).toContain('already being updated')
  expect(db.submissions.order).toHaveBeenCalledTimes(2)
  await act(async () => {
    b.resolve({ data: [], error: null })
    await savingB
  })
  expect(hunt().session?.submissions).toHaveProperty('busy', {})
  expect(db.submissions.order).toHaveBeenCalledTimes(3)
})

it('stops an old player’s pending lookup and saved handlers before they write as the next player', async () => {
  const db = tables()
  db.players = query(player)
  openClock()
  const hunt = await mountHunt()
  const first = hunt().session
  if (first?.role !== 'player') throw new Error('Expected a player')
  const lookup = pending()
  db.submissions.maybeSingle.mockReturnValueOnce(lookup.promise)
  let saving!: Promise<string | null>
  await act(async () => { saving = first.submissions.checkOff(leaf) })
  await changeParticipant('second')
  db.players = query({ ...player, player_id: 'second' })
  await act(async () => hunt().auth.join('Sam', 'red'))
  await act(async () => {
    lookup.resolve({ data: null, error: null })
    await saving
    await first.submissions.checkOff(leaf)
  })
  expect(db.submissions.maybeSingle).toHaveBeenCalledOnce()
  expect(sb.rpc).not.toHaveBeenCalledWith('check_off_team_item', expect.anything())
  expect(db.submissions.order).toHaveBeenCalledTimes(2)
})

it('preserves the click revision across a live update', async () => {
  const db = tables()
  db.players = query(player)
  const shown = {
    submission_id: 'clip', fk_team_id: 'red', fk_item_id: leaf.item_id,
    kind: 'video', media_path: 'red/leaf.mp4', revision: 'shown',
    submission_status: STATUS.submitted, rejection_reason: null,
  }
  const newer = { ...shown, revision: 'newer', media_path: 'red/new.mp4' }
  db.submissions = query([shown])
  openClock()
  const hunt = await mountHunt()
  const revision = hunt().session?.submissions.rows[0].revision
  db.submissions = query([newer])
  db.submissions.maybeSingle.mockResolvedValue({ data: newer, error: null })
  document.dispatchEvent(new Event('visibilitychange'))
  const [refresh] = schedule.mock.calls[0]
  await act(async () => refresh())
  const { session } = hunt()
  if (session?.role !== 'player') throw new Error('Expected a player')
  expect(session.submissions.rows).toEqual([newer])
  await act(async () => {
    expect(await session.submissions.checkOff(leaf, revision))
      .toBe('This submission changed. Please try again.')
  })
  expect(db.submissions.order).toHaveBeenCalledTimes(2)
  expect(sb.rpc).not.toHaveBeenCalledWith(
    'check_off_team_item', expect.anything(),
  )
  expect(hunt().session?.submissions).toMatchObject({ busy: {}, rows: [newer] })
})

it('blocks an old draft when a failed online refresh supersedes its run check', async () => {
  const { clock, retry, lookup, upload, hunt } = await mountSavedVideo()
  const read = pending()
  sb.rpc.mockReturnValueOnce(read.promise).mockResolvedValueOnce({ error: offline })
  let saving!: Promise<string | null>
  await act(async () => { saving = retry() })
  await act(async () => { window.dispatchEvent(new Event('online')) })
  expect(sb.rpc.mock.calls).toEqual([['hunt_state'], ['hunt_state'], ['hunt_state']])

  const next = new Date(Date.parse(clock.started_at) + 60_000).toISOString()
  const restarted = { data: [{ ...clock, started_at: next, server_now: next }], error: null }
  await act(async () => {
    read.resolve(restarted)
    await saving
  })
  expect(upload).not.toHaveBeenCalled()
  expect(await saving).toContain('load the hunt clock')

  sb.rpc.mockResolvedValueOnce(restarted)
  await act(async () => { expect(await retry()).toBe(SUBMISSIONS_CLOSED) })
  expect(lookup).not.toHaveBeenCalled()
  expect(hunt().session?.submissions).toMatchObject({
    drafts: { rows: [{ id: 'clip', saving: false, canRetry: false }] },
  })
})

it('checks a retry at the exact server closing instant even when the display is still open', async () => {
  const { clock, retry, lookup, hunt } = await mountSavedVideo()
  const end = new Date(Date.parse(clock.started_at) + clock.active_minutes * 60_000)
  sb.rpc.mockResolvedValueOnce({ data: [{ ...clock, server_now: end.toISOString() }], error: null })
  await act(async () => { expect(await retry()).toBe(SUBMISSIONS_CLOSED) })
  expect(lookup).not.toHaveBeenCalled()
  expect(hunt().session?.clock).toMatchObject({ open: false, phase: 'grace' })
})

it('stops a retry when the server reports a manual end for the same run', async () => {
  const { retry, lookup, upload, hunt } = await mountSavedVideo()
  sb.rpc.mockResolvedValueOnce({ data: [endedClock], error: null })
  await act(async () => { expect(await retry()).toBe(SUBMISSIONS_CLOSED) })
  expect(lookup).not.toHaveBeenCalled()
  expect(upload).not.toHaveBeenCalled()
  expect(hunt().session?.clock).toMatchObject({ open: false, phase: 'closed' })
})

it.each([
  ['closed', endedClock], ['waiting', waitingClock],
] as const)('keeps the realtime %s clock when a pending retry returns an older open clock', async (phase, run) => {
  const { retry, lookup, upload, hunt } = await mountSavedVideo()
  const read = pending()
  sb.rpc.mockReturnValueOnce(read.promise)
  let saving!: Promise<string | null>
  await act(async () => { saving = retry() })
  const [,, changed] = liveChannel('hunt').on.mock.calls[0]
  await act(async () => changed({ new: run }))
  expect(hunt().session?.clock).toMatchObject({ phase, open: false, timeLabel: '0:00' })
  await act(async () => {
    read.resolve({ data: [activeClock], error: null })
    expect(await saving).toBe(SUBMISSIONS_CLOSED)
  })
  expect(hunt().session?.clock).toMatchObject({ phase, open: false })
  expect(lookup).not.toHaveBeenCalled()
  expect(upload).not.toHaveBeenCalled()
})

it('requires a fresh open clock after a rejected retry check', async () => {
  const { clock, retry, lookup, upload } = await mountSavedVideo()
  sb.rpc.mockRejectedValueOnce(offline)
  await act(async () => { expect(await retry()).toContain('load the hunt clock') })
  expect(lookup).not.toHaveBeenCalled()
  sb.rpc.mockResolvedValueOnce({ data: [clock], error: null })
  await act(async () => { expect(await retry()).toBeNull() })
  expect(upload).toHaveBeenCalledOnce()
  expect(sb.rpc).toHaveBeenLastCalledWith('replace_team_photo', {
    p_item_id: leaf.item_id, p_kind: 'video', p_media_path: 'red/leaf-clip.mp4',
    p_expected_started_at: clock.started_at,
  })
})

it('recovers from a rejected startup clock read when the network returns', async () => {
  const db = tables()
  db.players = query(player)
  sb.rpc.mockRejectedValueOnce(offline)
  const hunt = await mountHunt()
  expect(hunt().session?.clock).toMatchObject({
    ready: false, error: expect.stringContaining('load the hunt clock'),
  })
  openClock()
  await act(async () => { window.dispatchEvent(new Event('online')) })
  expect(hunt().session?.clock).toMatchObject({ ready: true, open: true, error: '' })
})

async function mountSavedVideo() {
  const db = tables()
  db.players = query(player)
  db.items = query([leaf])
  const lookup = db.submissions.maybeSingle.mockResolvedValue({ data: null, error: null })
  const clock = openClock()
  const load = vi.spyOn(captures, 'loadCaptures').mockResolvedValueOnce([{
    id: 'clip', itemId: leaf.item_id, playerId: player.player_id, teamId: player.fk_team_id,
    kind: 'video', file: new File(['clip'], 'clip.mp4', { type: 'video/mp4' }),
    createdAt: Date.now(), startedAt: clock.started_at, path: 'red/leaf-clip.mp4',
  }])
  const discard = vi.spyOn(captures, 'deleteCapture').mockResolvedValue(undefined)
  const upload = vi.fn().mockResolvedValue({ error: null })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 404 })))
  sb.storage.from.mockReturnValue({
    getPublicUrl: (path: string) => ({ data: { publicUrl: `https://game.test/videos/${path}` } }),
    upload,
  })
  onTestFinished(() => {
    load.mockRestore()
    discard.mockRestore()
    sb.storage.from.mockReset()
  })
  const hunt = await mountHunt()
  const { session } = hunt()
  const drafts = session?.role === 'player' && session.submissions.drafts
  if (!drafts) throw new Error('Expected player drafts')
  expect(drafts.rows[0]).toMatchObject({ id: 'clip', canRetry: true })
  return { clock, hunt, lookup, upload, retry: () => drafts.retry('clip') }
}

it('keeps late video cleanup warnings out of the next session', async () => {
  const keep = vi.spyOn(captures, 'keepCapture').mockResolvedValue(undefined)
  onTestFinished(() => { keep.mockRestore() })
  const db = tables()
  db.players = query(player)
  const previous = {
    submission_id: 'video', fk_team_id: 'red', fk_item_id: leaf.item_id,
    kind: 'video', media_path: 'red/old.mp4', revision: 'video-v1',
    submission_status: STATUS.submitted, rejection_reason: null,
  }
  db.submissions = query([previous])
  db.submissions.maybeSingle.mockResolvedValue({ data: previous, error: null })
  openClock()
  const hunt = await mountHunt()
  const first = hunt().session
  if (first?.role !== 'player') throw new Error('Expected a player')
  const cleanup = pending()
  const remove = vi.fn().mockReturnValue(cleanup.promise)
  const upload = vi.fn().mockResolvedValue({ error: null })
  sb.storage.from
    .mockReturnValueOnce({ upload })
    .mockReturnValueOnce({ remove })
  sb.rpc.mockResolvedValueOnce({
    data: [{ previous_kind: 'video', previous_path: previous.media_path }],
    error: null,
  })
  const video = new File(['clip'], 'new.mp4', { type: 'video/mp4' })
  let saving!: Promise<string | null>
  await act(async () => {
    saving = first.submissions.uploadVideo(leaf, video, previous.revision)
  })
  expect(remove).toHaveBeenCalledWith([previous.media_path])
  await changeParticipant('second')
  db.players = query({ ...player, player_id: 'second' })
  await act(async () => hunt().auth.join('Sam', 'red'))
  await act(async () => hunt().notifications.setError('New player message'))
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  onTestFinished(() => { log.mockRestore() })
  await act(async () => {
    cleanup.resolve({ error: offline })
    await saving
  })
  expect(hunt().notifications.error).toBe('New player message')
})

it('keeps a newer review of the same submission locked and skips stale conflict reads', async () => {
  const db = tables()
  db.judges = query(judge)
  const hunt = await mountHunt()
  const first = hunt().session
  if (first?.role !== 'judge') throw new Error('Expected a judge')
  const a = pending()
  db.submissions.select.mockReturnValueOnce(a.promise)
  let reviewingA!: Promise<string | null>
  await act(async () => { reviewingA = first.submissions.review(first.submissions.rows[0], STATUS.rejected) })
  await changeParticipant('second')
  db.judges = query({ judge_id: 'second' })
  sb.rpc.mockResolvedValueOnce({ data: true, error: null })
  await act(async () => hunt().auth.judgeLogin('1234'))
  const second = hunt().session
  if (second?.role !== 'judge') throw new Error('Expected another judge')
  const b = pending()
  db.submissions.select.mockReturnValueOnce(b.promise)
  let reviewingB!: Promise<string | null>
  await act(async () => { reviewingB = second.submissions.review(second.submissions.rows[0], STATUS.rejected) })
  await act(async () => {
    a.resolve({ data: [], error: null })
    await reviewingA
  })
  expect(hunt().session?.submissions).toMatchObject({ reviewing: true })
  expect(db.submissions.maybeSingle).not.toHaveBeenCalled()
  expect(db.submissions.order).toHaveBeenCalledTimes(2)
  await act(async () => {
    await second.submissions.review(second.submissions.rows[0], STATUS.rejected)
    b.resolve({ data: [{ submission_id: 'photo' }], error: null })
    await reviewingB
    await first.submissions.review(first.submissions.rows[0], STATUS.rejected)
  })
  expect(db.submissions.update).toHaveBeenCalledTimes(2)
  expect(hunt().session?.submissions).toMatchObject({ reviewing: false })
  expect(db.submissions.order).toHaveBeenCalledTimes(3)
})

it.each([
  ['strategy', { ...activeClock, strategy_minutes: 15 }],
  ['active', activeClock],
  ['grace', { ...activeClock, server_now: '2026-12-16T17:03:00+00:00' }],
  ['paused', { ...activeClock, paused_at: activeClock.server_now }],
] as const)('ends and clears only the confirmed %s run', async (_, run) => {
  const { clock, table, hunt } = await mountJudgeClock(run)
  sb.rpc.mockResolvedValueOnce({ data: [{ ...run, started_at: null, paused_at: null }], error: null })
  await act(async () => { expect(await clock.end(activeClock.started_at)).toBeNull() })
  expect(table.update.mock.calls).toEqual([[{ ended_at: '1970-01-01T00:00:00.000Z' }], [{ started_at: null }]])
  expect(table.eq.mock.calls).toEqual([
    ['hunt_id', 1], ['started_at', run.started_at], ['hunt_id', 1], ['started_at', run.started_at],
  ])
  expect(table.is).toHaveBeenCalledExactlyOnceWith('ended_at', null)
  expect(hunt().session?.clock).toMatchObject({
    startedAt: null, state: { phase: 'waiting', started: false, paused: false, open: false, strategyMinutes: run.strategy_minutes },
  })
})

it('starts a waiting hunt with the chosen minutes in one guarded write', async () => {
  const { clock, table, hunt } = await mountJudgeClock(waitingClock)
  const minutes = { strategyMinutes: 15, activeMinutes: 60, graceMinutes: 0 }
  sb.rpc.mockResolvedValueOnce({
    data: [{ ...activeClock, strategy_minutes: 15, active_minutes: 60, grace_minutes: 0 }], error: null,
  })
  await act(async () => { expect(await clock.start(minutes)).toBeNull() })
  expect(table.update).toHaveBeenCalledExactlyOnceWith({
    started_at: '1970-01-01T00:00:00.000Z', strategy_minutes: 15, active_minutes: 60, grace_minutes: 0,
  })
  expect(table.is).toHaveBeenCalledExactlyOnceWith('started_at', null)
  expect(table.eq.mock.calls).toEqual([
    ['hunt_id', 1], ['strategy_minutes', 0], ['active_minutes', 120], ['grace_minutes', 5],
  ])
  expect(hunt().session?.clock).toMatchObject({ startedAt: activeClock.started_at, state: { ...minutes, phase: 'strategy' } })
})

it.each([
  ['ended', endedClock], ['expired', elapsedClock],
] as const)('clears only the %s run before starting with edited minutes', async (_, run) => {
  const { clock, table, hunt } = await mountJudgeClock(run)
  expect(clock.state).toMatchObject({ phase: 'closed', started: true, open: false })
  expect(table.update).not.toHaveBeenCalled()
  sb.rpc.mockResolvedValueOnce({ data: [{ ...restartedClock, active_minutes: 45 }], error: null })
  await act(async () => { expect(await clock.start({ ...clock.state, activeMinutes: 45 })).toBeNull() })
  expect(table.update.mock.calls).toEqual([[{ started_at: null }], [{
    started_at: '1970-01-01T00:00:00.000Z', strategy_minutes: 0, active_minutes: 45, grace_minutes: 5,
  }]])
  expect(table.eq.mock.calls).toEqual([
    ['hunt_id', 1], ['started_at', run.started_at],
    ['hunt_id', 1], ['strategy_minutes', 0], ['active_minutes', 120], ['grace_minutes', 5],
  ])
  expect(table.is).toHaveBeenCalledExactlyOnceWith('started_at', null)
  expect(hunt().session?.clock).toMatchObject({ startedAt: restartedClock.started_at, state: { open: true, activeMinutes: 45 } })
})

it('validates the minutes before clearing a finished hunt', async () => {
  const { clock, table } = await mountJudgeClock(elapsedClock)
  expect(await clock.start({ ...clock.state, activeMinutes: 0 })).toMatch(/Active hunt/)
  expect(table.update).not.toHaveBeenCalled()
})

it('rejects a stale start when timing changes while the dialog is open', async () => {
  const { clock, table } = await mountJudgeClock(waitingClock)
  const [,, changed] = liveChannel('hunt').on.mock.calls[0]
  await act(async () => changed({ new: { ...waitingClock, active_minutes: 90 } }))
  expect(await clock.start({ ...clock.state, activeMinutes: 60 })).toBe(TIMING_CONFLICT)
  expect(table.update).not.toHaveBeenCalled()
})

it('reloads another judge’s minutes if the start loses a timing conflict on the server', async () => {
  const { clock, table, hunt } = await mountJudgeClock(waitingClock)
  table.select.mockResolvedValueOnce({ data: [], error: null })
  sb.rpc.mockResolvedValueOnce({ data: [{ ...waitingClock, strategy_minutes: 10 }], error: null })
  await act(async () => { expect(await clock.start({ ...clock.state, strategyMinutes: 3 })).toBe(TIMING_CONFLICT) })
  expect(table.update).toHaveBeenCalledOnce()
  expect(hunt().session?.clock).toMatchObject({ startedAt: null, state: { strategyMinutes: 10 } })
})

it('keeps another judge’s timing change between clearing and starting', async () => {
  const { clock, table, hunt } = await mountJudgeClock(elapsedClock)
  table.select.mockReturnValueOnce(table).mockResolvedValueOnce({ data: [], error: null })
  sb.rpc.mockResolvedValueOnce({ data: [{ ...waitingClock, grace_minutes: 15 }], error: null })
  await act(async () => { expect(await clock.start(clock.state)).toBe(TIMING_CONFLICT) })
  expect(hunt().session?.clock).toMatchObject({ startedAt: null, state: { graceMinutes: 15 } })
})

it.each(['end', 'start'])('rejects a stale %s after a realtime restart in the same millisecond', async action => {
  const { clock, table, hunt } = await mountJudgeClock(action === 'end' ? activeClock : endedClock)
  const [,, changed] = liveChannel('hunt').on.mock.calls[0]
  await act(async () => changed({ new: restartedClock }))
  const { session } = hunt()
  if (session?.role !== 'judge') throw new Error('Expected a judge')
  expect(session.clock.startedAt).toBe(restartedClock.started_at)
  const result = action === 'end' ? await session.clock.end(activeClock.started_at) : await clock.start(clock.state)
  expect(result).toMatch(/changed/i)
  expect(table.update).not.toHaveBeenCalled()
})

it.each(['end', 'start'])('refreshes the replacement hunt when a restart beats %s to the server', async action => {
  const { clock, table, hunt } = await mountJudgeClock(action === 'end' ? activeClock : endedClock)
  table.select.mockResolvedValueOnce({ data: [], error: null })
  sb.rpc.mockResolvedValueOnce({ data: [restartedClock], error: null })
  await act(async () => {
    const result = action === 'end' ? await clock.end(activeClock.started_at) : await clock.start(clock.state)
    expect(result).toMatch(/changed/i)
  })
  expect(table.eq).toHaveBeenCalledWith('started_at', activeClock.started_at)
  expect(table.update).toHaveBeenCalledOnce()
  expect(hunt().session?.clock).toMatchObject({ startedAt: restartedClock.started_at, state: { open: true } })
})

it('reports a concurrent end and skips a second write for that run', async () => {
  const { clock, table, hunt } = await mountJudgeClock(activeClock)
  table.select.mockResolvedValueOnce({ data: [], error: null })
  sb.rpc.mockResolvedValueOnce({ data: [endedClock], error: null })
  await act(async () => { expect(await clock.end(activeClock.started_at)).toMatch(/already ended/i) })
  expect(hunt().session?.clock).toMatchObject({ state: { phase: 'closed' } })
  expect(await clock.end(activeClock.started_at)).toMatch(/already ended/i)
  expect(table.update).toHaveBeenCalledOnce()
})

it.each(['end', 'start'])('stops %s if the judge signs out between writes', async action => {
  const { clock, table } = await mountJudgeClock(action === 'end' ? activeClock : endedClock)
  const first = pending()
  table.select.mockReturnValueOnce(first.promise)
  const result = action === 'end' ? clock.end(activeClock.started_at) : clock.start(clock.state)
  const [authChanged] = sb.auth.onAuthStateChange.mock.calls[0]
  await act(async () => authChanged('SIGNED_OUT', null))
  first.resolve(table)
  expect(await result).toBe(JUDGES_ONLY)
  expect(table.update).toHaveBeenCalledOnce()
})

it.each(['end', 'start'])('stops %s when realtime replaces the run before the second write', async action => {
  const { clock, table } = await mountJudgeClock(action === 'end' ? activeClock : endedClock)
  const [,, changed] = liveChannel('hunt').on.mock.calls[0]
  table.select.mockImplementationOnce(() => {
    changed({ new: restartedClock })
    return table
  })
  await act(async () => {
    const result = action === 'end' ? await clock.end(activeClock.started_at) : await clock.start(clock.state)
    expect(result).toMatch(/changed/i)
  })
  expect(table.update).toHaveBeenCalledOnce()
})

it('reloads the replacement run if the confirmed end matches but the clear misses', async () => {
  const { clock, table, hunt } = await mountJudgeClock(activeClock)
  table.select.mockReturnValueOnce(table).mockResolvedValueOnce({ data: [], error: null })
  sb.rpc.mockResolvedValueOnce({ data: [restartedClock], error: null })
  await act(async () => { expect(await clock.end(activeClock.started_at)).toMatch(/changed/i) })
  expect(table.eq).toHaveBeenLastCalledWith('started_at', activeClock.started_at)
  expect(table.update).toHaveBeenCalledTimes(2)
  expect(hunt().session?.clock).toMatchObject({ startedAt: restartedClock.started_at, state: { open: true } })
})

it('keeps a realtime end usable if clearing that run fails', async () => {
  const { clock, table, hunt } = await mountJudgeClock(activeClock)
  const [,, changed] = liveChannel('hunt').on.mock.calls[0]
  table.select.mockImplementationOnce(() => {
    changed({ new: endedClock })
    return table
  }).mockRejectedValueOnce(offline)
  sb.rpc.mockResolvedValueOnce({ data: [endedClock], error: null })
  await act(async () => { expect(await clock.end(activeClock.started_at)).toMatch(/hunt ended/i) })
  expect(table.update).toHaveBeenCalledTimes(2)
  const { session } = hunt()
  if (session?.role !== 'judge') throw new Error('Expected a judge')
  expect(session.clock.state).toMatchObject({ phase: 'closed', open: false })
  sb.rpc.mockResolvedValueOnce({ data: [restartedClock], error: null })
  await act(async () => { expect(await session.clock.start(session.clock.state)).toBeNull() })
  expect(hunt().session?.clock).toMatchObject({ startedAt: restartedClock.started_at, state: { open: true } })
})

it('reloads the waiting clock when starting fails after a successful clear', async () => {
  const { clock, table, hunt } = await mountJudgeClock(elapsedClock)
  table.select.mockReturnValueOnce(table).mockRejectedValueOnce(offline)
  sb.rpc.mockResolvedValueOnce({ data: [waitingClock], error: null })
  await act(async () => { expect(await clock.start(clock.state)).toMatch(/couldn’t start/i) })
  expect(hunt().session?.clock).toMatchObject({ startedAt: null, state: { phase: 'waiting' } })
})

it('reports end errors and refreshes the server clock', async () => {
  const { clock, table, hunt } = await mountJudgeClock(activeClock)
  table.select.mockResolvedValueOnce({ data: null, error: { code: '42501' } }).mockRejectedValueOnce(offline)
  sb.rpc.mockResolvedValueOnce({ data: [activeClock], error: null })
    .mockResolvedValueOnce({ data: [endedClock], error: null })
  await act(async () => { expect(await clock.end(activeClock.started_at)).toBe(PERMISSION_ERR) })
  expect(hunt().session?.clock).toMatchObject({ state: { open: true } })
  await act(async () => { expect(await clock.end(activeClock.started_at)).toMatch(/couldn’t end/i) })
  expect(hunt().session?.clock).toMatchObject({ state: { phase: 'closed' } })
  expect(table.update).toHaveBeenCalledTimes(2)
})

it('reports a failed refresh after ending the hunt until realtime catches up', async () => {
  const { clock, hunt } = await mountJudgeClock(activeClock)
  sb.rpc.mockRejectedValueOnce(offline)
  await act(async () => { expect(await clock.end(activeClock.started_at)).toMatch(/load the hunt clock/) })
  const [,, changed] = liveChannel('hunt').on.mock.calls[0]
  await act(async () => changed({ new: endedClock }))
  expect(hunt().session?.clock).toMatchObject({ state: { phase: 'closed' } })
})

async function mountJudgeClock(initial: unknown) {
  const db = tables()
  db.judges = query(judge)
  sb.rpc.mockResolvedValueOnce({ data: [initial], error: null })
  const hunt = await mountHunt()
  const { session } = hunt()
  if (session?.role !== 'judge') throw new Error('Expected a judge')
  return { clock: session.clock, table: db.hunt, hunt }
}

it('drops old clock refreshes and retained handlers after a judge changes', async () => {
  const db = tables()
  db.judges = query(judge)
  openClock()
  const hunt = await mountHunt()
  const first = hunt()
  if (first.session?.role !== 'judge') throw new Error('Expected a judge')
  const { clock } = first.session
  const write = pending()
  const update = vi.fn().mockReturnThis()
  sb.from.mockReturnValueOnce({
    update, eq: vi.fn().mockReturnThis(), not: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnValue(write.promise),
  })
  const pausing = clock.pause()
  expect(update).toHaveBeenCalledOnce()
  await changeParticipant('second')
  db.judges = query({ judge_id: 'second' })
  sb.rpc.mockResolvedValueOnce({ data: true, error: null })
  await act(async () => hunt().auth.judgeLogin('1234'))
  await act(async () => {
    write.resolve({ data: [{ hunt_id: 1 }], error: null })
    await pausing
    await clock.pause()
    expect(await clock.end(activeClock.started_at)).toBe(JUDGES_ONLY)
    await first.auth.leave()
    first.notifications.setError('Old message')
  })
  expect(sb.from.mock.calls.filter(([table]) => table === 'hunt')).toHaveLength(1)
  expect(sb.rpc.mock.calls.filter(([name]) => name === 'hunt_state')).toHaveLength(1)
  expect(sb.auth.signOut).not.toHaveBeenCalled()
  expect(hunt().notifications.error).toBe('')
  expect(hunt().session).toMatchObject({ role: 'judge', judgeId: 'second' })
})

function openClock() {
  sb.rpc.mockResolvedValueOnce({ data: [activeClock], error: null })
  return activeClock
}

function liveChannel(name: string) {
  const index = sb.channel.mock.calls.findIndex(([topic]) => topic === name)
  return sb.channel.mock.results[index].value
}

async function changeParticipant(id: string) {
  const session = { user: { id } }
  const [changed] = sb.auth.onAuthStateChange.mock.calls[0]
  await act(async () => changed('SIGNED_IN', session))
  sb.auth.getSession.mockResolvedValueOnce({ data: { session }, error: null })
}

it('keeps the clock subscription and loads team data when a guest joins', async () => {
  const db = tables()
  const hunt = await mountHunt()
  const clock = liveChannel('hunt')
  expect(hunt()).toMatchObject({ screen: 'join', session: null })
  expect(db.submissions.select).not.toHaveBeenCalled()

  db.players = query(player)
  await act(async () => hunt().auth.join('Ian', 'red'))
  expect(hunt().session).toMatchObject({ role: 'player', player })
  expect(sb.removeChannel).not.toHaveBeenCalledWith(clock)
  expect(db.submissions.select).toHaveBeenCalledOnce()
  expect(db.teams.select).not.toHaveBeenCalled()
})

it('keeps the profile error after an accepted team code', async () => {
  const db = tables()
  const hunt = await mountHunt()
  db.players.maybeSingle.mockResolvedValueOnce({ error: offline })
  db.judges = query(judge)
  await act(async () => hunt().auth.join('Ian', 'red'))
  expect(hunt()).toMatchObject({ screen: 'join', session: null })
  expect(hunt().notifications.error).toBe(profileError)
})

it('reports a rejected profile read after an accepted judge PIN', async () => {
  const db = tables()
  const hunt = await mountHunt()
  sb.rpc.mockResolvedValueOnce({ data: true, error: null })
  db.judges.maybeSingle.mockRejectedValueOnce(offline)
  await act(async () => hunt().auth.judgeLogin('1234'))
  expect(hunt()).toMatchObject({ screen: 'join', session: null })
  expect(hunt().notifications.error).toBe(profileError)
})

it('stops on a session read error instead of signing in again', async () => {
  const db = tables()
  sb.auth.getSession.mockResolvedValueOnce({
    data: { session: null }, error: offline,
  })
  const hunt = await mountHunt()
  expect(hunt().screen).toBe('error')
  expect(hunt().notifications.error).toBe(signInError)
  expect(sb.auth.signInAnonymously).not.toHaveBeenCalled()
  expect(db.players.select).not.toHaveBeenCalled()
})

it('keeps the startup error screen when loading items fails', async () => {
  const db = tables()
  db.items.order.mockResolvedValueOnce({ error: offline })
  const hunt = await mountHunt()
  expect(hunt().screen).toBe('error')
  expect(hunt().notifications.error).toBe(
    'Couldn’t load the hunt. Refresh and try again.',
  )
  expect(db.players.select).not.toHaveBeenCalled()
})

async function mountHunt() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('document', Object.assign(new EventTarget(), { nodeType: 9 }))
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    document,
    HTMLIFrameElement: class {},
    setInterval: vi.fn(),
    clearInterval: vi.fn(),
    setTimeout: schedule,
    clearTimeout: vi.fn(),
  }))
  const root = createRoot(document)
  onTestFinished(async () => {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  })
  let hunt!: Hunt
  function Probe() {
    hunt = useHunt()
    return null
  }
  await act(async () => root.render(createElement(Probe)))
  return () => hunt
}

function tables() {
  const db = {
    hunt: query([{ hunt_id: 1 }]),
    items: query([]),
    players: query(null),
    judges: query(null),
    teams: query([team]),
    submissions: query([{
      submission_id: 'photo',
      revision: 'photo-v1',
      fk_team_id: 'red',
      fk_item_id: 'tree',
      kind: 'photo',
      media_path: 'red/tree.jpg',
      submission_status: STATUS.submitted,
      rejection_reason: null,
    }]),
  }
  sb.from.mockImplementation((table: keyof typeof db) => db[table])
  return db
}

function query(data: unknown) {
  return {
    data, error: null,
    select: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data, error: null }),
    order: vi.fn().mockResolvedValue({ data, error: null }),
  }
}

function pending() {
  let resolve!: (value: unknown) => void
  let reject!: (error: Error) => void
  const promise = new Promise((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}
