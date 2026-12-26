import { useEffect, useEffectEvent, useRef } from 'react'
import { sb } from '../supabase'
import type { Item, Screen } from '../types'
import type { HuntSession } from './api'
import { CONNECTION_UNSURE, isUncertainFailure, type SetError } from './requests'
import { purgeCaptures } from './upload-drafts'

const SIGN_IN_ERR = 'Couldn’t sign in. Refresh and try again.'
export const PROFILE_ERR = 'Couldn’t load your profile. Refresh and try again.'
const JOIN_ERR = 'Couldn’t join that team. Check the code and try again.'
const JUDGE_ERR = 'Couldn’t sign in as a judge. Try again.'
const PURGE_ERR = 'Couldn’t remove saved captures from this browser.'

export type SessionUser = {
  id: string
  signal: AbortSignal
}

type SessionControls = {
  screen: Screen
  signal?: AbortSignal
  setScreen: (screen: Exclude<Screen, 'app'>, signal?: AbortSignal) => void
  setErr: SetError
}

type Session = SessionControls & {
  ensureSession: () => Promise<SessionUser | null>
  loadMe: (user: SessionUser, expected?: HuntSession['role']) => Promise<void>
}

function useActiveUser(
  { screen, setScreen, setErr }: SessionControls,
  clearSession: () => void,
) {
  const activeUser = useRef<{
    id: string
    controller: AbortController
  } | null>(null)
  const leaving = useRef(false)
  const ready = screen === 'join' || screen === 'app' || screen === 'conflict'

  const changeUser = (id: string | null) => {
    if ((activeUser.current?.id ?? null) === id) return
    if (activeUser.current) {
      // Invalidate pending continuations before another user can claim the same item.
      activeUser.current.controller.abort()
      clearSession()
      if (leaving.current) {
        setScreen('loading')
      } else if (ready) {
        setErr(PROFILE_ERR)
        setScreen('join')
      }
    }
    activeUser.current = id ? { id, controller: new AbortController() } : null
  }

  // Another tab can replace the session while a sign-in or data load is pending.
  const onChange = useEffectEvent(changeUser)
  useEffect(() => {
    const { data } = sb.auth.onAuthStateChange((event, session) => {
      if (event !== 'INITIAL_SESSION') onChange(session?.user.id ?? null)
    })
    return () => {
      data.subscription.unsubscribe()
      activeUser.current?.controller.abort()
    }
  }, [])

  return { activeUser, leaving, changeUser }
}

export function useSessionAuth(
  controls: SessionControls,
  clearSession: () => void,
) {
  const { signal, setScreen, setErr } = controls
  const { activeUser, leaving, changeUser } = useActiveUser(controls, clearSession)

  const ensureSession = async () => {
    const previous = activeUser.current
    const unchanged = () => activeUser.current === previous
    const id = await signedInUserId(unchanged)
    if (unchanged()) changeUser(id)
    if (activeUser.current?.id !== id) return null
    return { id, signal: activeUser.current.controller.signal }
  }

  const leave = async (): Promise<string | null> => {
    if (!signal || signal.aborted || leaving.current) return null
    const previous = activeUser.current
    leaving.current = true
    try {
      const { error } = await sb.auth.signOut().catch(error => ({ error }))
      if (error) {
        // SIGNED_OUT can arrive before signOut reports an error.
        if (activeUser.current !== previous) {
          setErr('Sign-out was interrupted. Sign in again to continue.')
          setScreen('join')
        }
        return 'Couldn’t sign out. Try again.'
      }
      if (activeUser.current && activeUser.current !== previous) {
        setErr(PROFILE_ERR)
        setScreen('join')
        return PROFILE_ERR
      }
      changeUser(null)
      setErr('')
      // Supabase also emits SIGNED_OUT on expiry. Only a confirmed Leave clears captures.
      if (previous) await purgeCaptures(previous.id).catch(() => {
        if (!activeUser.current) setErr(PURGE_ERR)
      })
      if (activeUser.current) {
        setScreen('join')
        return PROFILE_ERR
      }
      const { error: signInError } = await sb.auth.signInAnonymously().catch(error => ({ error }))
      if (signInError) setErr(SIGN_IN_ERR)
      setScreen('join')
      return signInError ? SIGN_IN_ERR : null
    } finally {
      leaving.current = false
    }
  }

  return { ensureSession, leave }
}

export function useHuntStartup(
  { ensureSession, loadMe, setScreen, setErr }: Session,
  loadClock: () => Promise<unknown>,
  setItems: (items: Item[]) => void,
) {
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    const start = async () => {
      try {
        const user = await ensureSession()
        if (!user) {
          setErr(SIGN_IN_ERR)
          setScreen('error')
          return
        }
        void loadClock()
        const { data, error } = await sb.from('items')
          .select('*')
          .order('sort_by')
        if (error) {
          setErr('Couldn’t load the hunt. Refresh and try again.')
          setScreen('error')
          return
        }
        setItems(data ?? [])
        await loadMe(user)
        if (user.signal.aborted) {
          setErr(PROFILE_ERR)
          setScreen('join')
        }
      } catch {
        setErr('Refresh and try again.')
        setScreen('error')
      }
    }
    void start()
  }, [ensureSession, loadMe, loadClock, setErr, setScreen, setItems])
}

export function sessionActions({ screen, ensureSession, loadMe, setErr }: Session) {
  const join = async (playerName: string, teamCode: string) => {
    if (screen !== 'join') return
    const name = playerName.trim()
    const code = teamCode.trim()
    if (!name || !code) return setErr('Enter your name and team code.')
    const user = await ensureSession()
    if (!user) return setErr(SIGN_IN_ERR)
    if (user.signal.aborted) return
    try {
      const { error } = await sb.rpc('join_team', {
        p_player_name: name, p_code: code,
      })
      if (user.signal.aborted) return
      if (error) throw error
      await loadMe(user, 'player')
    } catch (error) {
      if (!user.signal.aborted) setErr(isUncertainFailure(error) ? CONNECTION_UNSURE : JOIN_ERR)
    }
  }

  const judgeLogin = async (pin: string) => {
    if (screen !== 'join') return
    if (!pin) return setErr('Enter the judge PIN.')
    const user = await ensureSession()
    if (!user) return setErr(SIGN_IN_ERR)
    if (user.signal.aborted) return
    try {
      const { data, error } = await sb.rpc('judge_login', { p_pin: pin })
      if (user.signal.aborted) return
      if (error) return setErr(JUDGE_ERR)
      if (!data) return setErr('Wrong judge PIN')
      await loadMe(user, 'judge')
    } catch {
      if (!user.signal.aborted) setErr(JUDGE_ERR)
    }
  }

  return { join, judgeLogin }
}

/** Null means the user can join. A failed lookup must never grant partial access. */
export async function fetchSession(
  uid: string,
): Promise<HuntSession | null | 'error' | 'conflict'> {
  const [player, judge] = await Promise.all([
    sb.from('players')
      .select('player_id, player_name, fk_team_id, teams(team_id, team_name)')
      .eq('player_id', uid)
      .maybeSingle(),
    sb.from('judges').select('judge_id').eq('judge_id', uid).maybeSingle(),
  ])
  if (player.error || judge.error) return 'error'
  if (player.data && player.data.player_id !== uid) return 'error'
  if (judge.data && judge.data.judge_id !== uid) return 'error'

  if (player.data && judge.data) return 'conflict'
  if (player.data) return { role: 'player', player: player.data }
  if (judge.data) return { role: 'judge', judgeId: judge.data.judge_id }
  return null
}

async function signedInUserId(unchanged: () => boolean): Promise<string | null> {
  try {
    const { data, error } = await sb.auth.getSession()
    if (error) return null
    if (data.session) return data.session.user.id || null
    if (!unchanged()) return null
    const signIn = await sb.auth.signInAnonymously()
    return signIn.error ? null : signIn.data.session?.user.id || null
  } catch {
    return null
  }
}
