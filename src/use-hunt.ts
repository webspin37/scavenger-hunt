import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Hunt, HuntSession } from './hunt/api'
import { createLoadGate, type SetError } from './hunt/requests'
import {
  fetchSession,
  PROFILE_ERR,
  sessionActions,
  type SessionUser,
  useHuntStartup,
  useSessionAuth,
} from './hunt/session'
import { useHuntClock } from './hunt/use-hunt-clock'
import { useSubmissions } from './hunt/use-submissions'
import { sb } from './supabase'
import type { Item, Screen, TeamRef } from './types'

export type * from './hunt/api'

const TEAMS_ERR = 'Couldn’t load the team list. Refresh and try again.'

type SessionState =
  | { screen: Exclude<Screen, 'app'>; session: null; signal?: AbortSignal }
  | { screen: 'app'; session: HuntSession; signal: AbortSignal }

type GameLoaders = {
  loadSubs: () => Promise<string | null>
  loadTeams: () => Promise<void>
}

export function useHunt(): Hunt {
  const [state, setState] = useState<SessionState>({
    screen: 'loading', session: null,
  })
  const { screen, session, signal } = state
  const [items, setItems] = useState<Item[]>([])
  const [err, setErr] = useState('')
  const { teams, loadTeams, clearTeams } = useTeams(setErr)
  const judgeId = session?.role === 'judge' ? session.judgeId : null
  const { clock, loadClock, checkRun } = useHuntClock(screen, judgeId ? signal : undefined)
  const { rows, playerActions, judgeActions, loadSubs, clearSubs } =
    useSubmissions({
      session,
      signal,
      items,
      photosOpen: clock.state.open,
      startedAt: clock.startedAt,
      checkRun,
      setErr,
    })
  const loaders = { loadSubs, loadTeams }
  const { setScreen, loadMe } = useSessionLoader(setState, setErr, loaders)

  const clearSession = () => {
    clearSubs()
    clearTeams()
  }
  const controls = { screen, signal, setScreen, setErr }
  const { ensureSession, leave } = useSessionAuth(controls, clearSession)
  const sessionControls = { ...controls, ensureSession, loadMe }
  useHuntStartup(sessionControls, loadClock, setItems)
  useLiveUpdates(session, signal, loaders)

  const teamRows = useMemo(() => {
    if (session?.role !== 'player') return []
    const teamId = session.player.fk_team_id
    return rows.filter(row => row.fk_team_id === teamId)
  }, [session, rows])

  const setError: SetError = next => {
    if (!signal?.aborted) setErr(next)
  }
  const shared = {
    auth: { ...sessionActions(sessionControls), leave },
    notifications: { error: err, setError },
  }
  if (screen !== 'app') {
    return { ...shared, screen, session: null, clock: clock.state }
  }
  if (session.role === 'player') {
    return {
      ...shared, screen,
      session: {
        ...session, items, clock: clock.state,
        submissions: { rows: teamRows, ...playerActions },
      },
    }
  }
  return {
    ...shared, screen,
    session: {
      ...session, items, teams, clock,
      submissions: { rows, ...judgeActions },
    },
  }
}

function useTeams(setErr: SetError) {
  const [teams, setTeams] = useState<TeamRef[]>([])
  const teamLoads = useRef(createLoadGate())

  const loadTeams = useCallback(async () => {
    const gen = teamLoads.current.start()
    try {
      const { data, error } = await sb.from('teams')
        .select('team_id, team_name')
        .order('team_name')
      if (error) throw error
      if (!teamLoads.current.isCurrent(gen)) return
      setTeams(data)
      setErr(prev => prev === TEAMS_ERR ? '' : prev)
    } catch {
      if (teamLoads.current.isCurrent(gen)) setErr(prev => prev || TEAMS_ERR)
    }
  }, [setErr])

  const clearTeams = () => {
    teamLoads.current.start()
    setTeams([])
  }
  return { teams, loadTeams, clearTeams }
}

function useSessionLoader(
  setState: (state: SessionState) => void,
  setErr: SetError,
  { loadSubs, loadTeams }: GameLoaders,
) {
  const setScreen = useCallback((
    screen: Exclude<Screen, 'app'>,
    signal?: AbortSignal,
  ) => {
    setState({ screen, session: null, signal })
  }, [setState])

  const loadMe = useCallback(async (
    user: SessionUser,
    expected?: HuntSession['role'],
  ) => {
    if (user.signal.aborted) return
    const profile = await fetchSession(user.id).catch(() => 'error' as const)
    if (user.signal.aborted) return
    if (profile === 'conflict') {
      setErr('')
      setScreen('conflict', user.signal)
      return
    }
    if (profile === 'error') {
      setErr(PROFILE_ERR)
      setScreen('join')
      return
    }
    if (!profile || (expected && profile.role !== expected)) {
      let message = ''
      if (expected === 'player') {
        message = 'The team code was accepted, but your team did not load. Try again.'
      }
      if (expected === 'judge') {
        message = 'The PIN was accepted, but judge access did not load. Try again.'
      }
      setErr(message)
      setScreen('join')
      return
    }
    setErr('')
    await loadSubs()
    if (user.signal.aborted) return
    if (profile.role === 'judge') {
      await loadTeams()
      if (user.signal.aborted) return
    }
    setState({ screen: 'app', session: profile, signal: user.signal })
  }, [loadSubs, loadTeams, setScreen, setErr, setState])

  return { setScreen, loadMe }
}

function useLiveUpdates(
  session: HuntSession | null,
  signal: AbortSignal | undefined,
  { loadSubs, loadTeams }: GameLoaders,
) {
  useEffect(() => {
    if (!session) return
    let timer: number | undefined
    let maxWait: number | undefined
    const cancelRefresh = () => {
      window.clearTimeout(timer)
      window.clearTimeout(maxWait)
      maxWait = undefined
    }
    const reload = () => {
      cancelRefresh()
      if (signal?.aborted) return
      void loadSubs()
      if (session.role === 'judge') void loadTeams()
    }
    const refresh = () => {
      if (signal?.aborted) return
      window.clearTimeout(timer)
      timer = window.setTimeout(reload, 300)
      maxWait ??= window.setTimeout(reload, 1_500)
    }
    const ch = sb.channel('subs')
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'submissions',
      }, refresh)
      .subscribe(status => {
        if (status === 'SUBSCRIBED') refresh()
      })
    const onVisible = () => { if (!document.hidden) refresh() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', refresh)
    return () => {
      cancelRefresh()
      sb.removeChannel(ch)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', refresh)
    }
  }, [session, signal, loadSubs, loadTeams])
}

export {
  claimAction,
  CONNECTION_UNSURE,
  createLoadGate,
  isUncertainFailure,
  JUDGES_ONLY,
  PERMISSION_ERR,
} from './hunt/requests'
export {
  checkOffTeamItem,
  MAX_PHOTO_BYTES,
  MAX_VIDEO_BYTES,
  PHOTO_ACCEPTED,
  photoSizeError,
  saveTeamPhoto,
  saveTeamVideo,
  shrink,
  submissionError,
  VIDEO_MIME_TYPES,
  videoSizeError,
  videoTypeError,
} from './hunt/save-submission'
export * from './hunt/submission-conflicts'
export {
  HUNT_ALREADY_PAUSED,
  HUNT_ALREADY_STARTED,
  HUNT_NOT_PAUSED,
  TIMING_CONFLICT,
} from './hunt/use-hunt-clock'
export {
  type BusyKind,
  ITEM_NEEDS_CHECKOFF,
  ITEM_NEEDS_FILE,
  ITEM_NEEDS_PHOTO,
  ITEM_NEEDS_VIDEO,
  withItemBusy,
} from './hunt/use-submissions'
