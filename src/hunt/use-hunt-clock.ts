import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { clockRuntime, describeClock, durationFieldError, formatCountdown, huntTimingMessage, SUBMISSIONS_CLOSED } from '../hunt-clock'
import type { HuntClockRun, HuntDurations } from '../hunt-clock'
import { sb } from '../supabase'
import type { Screen } from '../types'
import type { HuntClockState } from './api'
import { createLoadGate, isPermissionFailure, JUDGES_ONLY, PERMISSION_ERR } from './requests'

export const TIMING_CONFLICT = 'Another judge changed the timing. The latest minutes are shown.'
export const HUNT_ALREADY_STARTED = 'The hunt has already started.'
export const HUNT_ALREADY_PAUSED = 'The hunt is already paused.'
export const HUNT_NOT_PAUSED = 'The hunt is not paused.'
const HUNT_CHANGED = 'The hunt changed. Check the clock and try again.'
const HUNT_ALREADY_ENDED = 'The hunt has already ended.'
const CLOCK_LOAD_ERR = 'Couldn’t load the hunt clock. Refresh and try again.'
const CLOCK_START_ERR = 'Couldn’t start the hunt. Try again.'
const CLOCK_END_ERR = 'Couldn’t end the hunt. Try again.'
const CLOCK_CLEAR_ERR = 'The hunt ended, but the clock didn’t update. Refresh to check it.'
const CLOCK_PAUSE_ERR = 'Couldn’t pause the hunt. Try again.'
const CLOCK_RESUME_ERR = 'Couldn’t resume the hunt. Try again.'
// The database replaces this placeholder with the statement timestamp.
const SERVER_TIME = '1970-01-01T00:00:00.000Z'

type StoredClock = HuntClockRun & { durations: HuntDurations }

export function useHuntClock(screen: Screen, judgeSignal?: AbortSignal) {
  const { clock, clockRef, clockError, nowMs, setNowMs, offsetMs, loadClock } = useServerClock(screen)
  const reading = clock && describeClock(
    clock.durations,
    clockRuntime(clock, nowMs, offsetMs),
  )
  const ticking = reading?.started
    && !reading.paused
    && reading.phase !== 'closed'
  const controls = { judgeSignal, clockRef, loadClock: () => loadClock(judgeSignal) }
  const startedAt = clock?.startedAt ?? null

  // The interval redraws the clock from the stored row and server offset.
  useEffect(() => {
    if (!ticking) return
    const id = window.setInterval(() => setNowMs(Date.now()), 250)
    return () => window.clearInterval(id)
  }, [ticking, setNowMs])

  const state: HuntClockState = {
    ready: clock != null,
    error: clockError,
    ...(clock?.durations ?? { strategyMinutes: 0, activeMinutes: 0, graceMinutes: 0 }),
    started: reading?.started ?? false,
    phase: reading?.phase ?? 'waiting',
    progressRemaining: reading?.progressRemaining ?? 0,
    open: reading?.open ?? false,
    paused: reading?.paused ?? false,
    ...(reading ? formatCountdown(reading) : { timeLabel: '', background: null, text: null }),
  }
  return {
    clock: {
      state, startedAt,
      ...timingActions(controls, clock, state.phase === 'closed'),
      ...pauseActions(controls),
    },
    async checkRun(signal?: AbortSignal) {
      const latest = await loadClock(signal)
      if (signal?.aborted) return CLOCK_LOAD_ERR
      const current = clockRef.current
      if (!latest || latest !== current) {
        return current && (current.endedAt != null || current.startedAt !== startedAt) ? SUBMISSIONS_CLOSED : CLOCK_LOAD_ERR
      }
      const runtime = clockRuntime(latest, latest.serverNowMs, 0)
      const open = describeClock(latest.durations, runtime).open
      return open && latest.startedAt === startedAt ? null : SUBMISSIONS_CLOSED
    },
    loadClock,
  }
}

async function fetchClock() {
  const { data, error } = await sb.rpc('hunt_state')
  const row = data?.[0]
  if (error || typeof row?.server_now !== 'string') return null
  const serverNowMs = Date.parse(row.server_now)
  const stored = clockFromRow(row)
  return stored && Number.isFinite(serverNowMs) ? { ...stored, serverNowMs } : null
}

function useServerClock(screen: Screen) {
  const [clock, setClock] = useState<StoredClock | null>(null)
  const [clockError, setClockError] = useState('')
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [offsetMs, setOffsetMs] = useState(0)
  const loads = useRef(createLoadGate())
  const clockRef = useRef<StoredClock | null>(null)

  const loadClock = useCallback(async (signal?: AbortSignal) => {
    if (signal?.aborted) return null
    const gen = loads.current.start()
    const stored = await fetchClock().catch(() => null)
    if (signal?.aborted || !loads.current.isCurrent(gen)) return null
    if (!stored) {
      if (clockRef.current == null) setClockError(CLOCK_LOAD_ERR)
      return null
    }
    const now = Date.now()
    clockRef.current = stored
    setClock(stored)
    setNowMs(now)
    setOffsetMs(stored.serverNowMs - now)
    setClockError('')
    return stored
  }, [])

  const live = screen === 'app' || screen === 'join'
  useEffect(() => {
    if (!live) return
    const controller = new AbortController()
    const refresh = () => { void loadClock(controller.signal) }
    const slow = window.setInterval(refresh, 30_000)
    const onVisible = () => { if (!document.hidden) refresh() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', refresh)
    const ch = sb.channel('hunt').on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'hunt' },
      (payload) => {
        if (controller.signal.aborted) return
        const next = clockFromRow(payload.new)
        if (!next) return refresh()
        // A realtime row supersedes any pending clock read, but keeps the server offset.
        loads.current.start()
        clockRef.current = next
        setClock(next)
        setNowMs(Date.now())
        setClockError('')
      },
    ).subscribe(status => {
      // A judge can end the hunt between the startup read and the first subscription.
      if (status === 'SUBSCRIBED') refresh()
    })
    return () => {
      controller.abort()
      window.clearInterval(slow)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', refresh)
      sb.removeChannel(ch)
    }
  }, [live, loadClock])

  return { clock, clockRef, clockError, nowMs, setNowMs, offsetMs, loadClock }
}

export function clockFromRow(value: unknown): StoredClock | null {
  if (value == null || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  if (typeof row.strategy_minutes !== 'number') return null
  if (typeof row.active_minutes !== 'number') return null
  if (typeof row.grace_minutes !== 'number') return null
  const durations = {
    strategyMinutes: row.strategy_minutes,
    activeMinutes: row.active_minutes,
    graceMinutes: row.grace_minutes,
  }
  if (durationFieldError(durations)) return null

  const { started_at: startedAt, ended_at: endedAt, paused_at: pausedAt, paused_ms: pausedMs } = row
  if (startedAt !== null && typeof startedAt !== 'string') return null
  if (endedAt !== null && typeof endedAt !== 'string') return null
  if (pausedAt !== null && typeof pausedAt !== 'string') return null
  if (typeof pausedMs !== 'number') return null
  if (!Number.isSafeInteger(pausedMs) || pausedMs < 0) return null
  return { durations, startedAt, endedAt, pausedAt, pausedMs }
}

type ClockControls = {
  judgeSignal?: AbortSignal
  clockRef: RefObject<StoredClock | null>
  loadClock: () => Promise<StoredClock | null>
}

function timingActions(
  { judgeSignal, clockRef, loadClock }: ClockControls,
  displayed: StoredClock | null,
  finished: boolean,
) {
  const start = async (minutes: HuntDurations): Promise<string | null> => {
    if (!judgeSignal || judgeSignal.aborted) return JUDGES_ONLY
    const invalid = durationFieldError(minutes)
    if (invalid) return invalid
    if (!displayed) return CLOCK_LOAD_ERR
    const { startedAt, durations } = displayed
    if (clockRef.current?.startedAt !== startedAt) return HUNT_CHANGED
    if (startedAt !== null && !finished) return HUNT_ALREADY_STARTED

    try {
      if (startedAt !== null) {
        if (!await clearRun(startedAt)) {
          await loadClock()
          return HUNT_CHANGED
        }
        if (judgeSignal.aborted) return JUDGES_ONLY
      }

      const current = clockRef.current
      if (current.startedAt !== null && current.startedAt !== startedAt) return HUNT_CHANGED
      if (current.durations.strategyMinutes !== durations.strategyMinutes
        || current.durations.activeMinutes !== durations.activeMinutes
        || current.durations.graceMinutes !== durations.graceMinutes) return TIMING_CONFLICT

      // Match the minutes the judge saw and apply the edited minutes with the start.
      const { data, error } = await sb.from('hunt').update({
        started_at: SERVER_TIME,
        strategy_minutes: minutes.strategyMinutes,
        active_minutes: minutes.activeMinutes,
        grace_minutes: minutes.graceMinutes,
      }).eq('hunt_id', 1)
        .is('started_at', null)
        .eq('strategy_minutes', durations.strategyMinutes)
        .eq('active_minutes', durations.activeMinutes)
        .eq('grace_minutes', durations.graceMinutes)
        .select('hunt_id')
      if (error) throw error
      const latest = await loadClock() ?? clockRef.current
      if (latest === current) return CLOCK_LOAD_ERR
      if (data.length) return null
      return latest.startedAt === null ? TIMING_CONFLICT : HUNT_CHANGED
    } catch (error) {
      await loadClock()
      return clockUpdateError(error, CLOCK_START_ERR)
    }
  }

  const end = async (expectedStartedAt: string): Promise<string | null> => {
    if (!judgeSignal || judgeSignal.aborted) return JUDGES_ONLY
    const current = clockRef.current
    if (!expectedStartedAt || displayed?.startedAt !== expectedStartedAt || current?.startedAt !== expectedStartedAt) {
      return HUNT_CHANGED
    }
    if (finished || current.endedAt != null) return HUNT_ALREADY_ENDED
    let ended = false
    try {
      const { data, error } = await sb.from('hunt').update({ ended_at: SERVER_TIME })
        .eq('hunt_id', 1)
        .eq('started_at', expectedStartedAt)
        .is('ended_at', null)
        .select('hunt_id')
      if (error) throw error
      if (judgeSignal.aborted) return JUDGES_ONLY
      ended = data.length > 0
      const cleared = ended && clockRef.current?.startedAt === expectedStartedAt && await clearRun(expectedStartedAt)
      const latest = await loadClock() ?? clockRef.current
      if (latest === current) return CLOCK_LOAD_ERR
      if (ended && latest?.startedAt === null) return null
      if (latest?.startedAt !== expectedStartedAt) return HUNT_CHANGED
      if (ended) return cleared ? null : CLOCK_CLEAR_ERR
      return latest.endedAt != null ? HUNT_ALREADY_ENDED : CLOCK_END_ERR
    } catch (error) {
      const latest = await loadClock() ?? clockRef.current
      if (ended && latest?.startedAt === null) return null
      return clockUpdateError(error, ended ? CLOCK_CLEAR_ERR : CLOCK_END_ERR)
    }
  }

  return { start, end }
}

async function clearRun(startedAt: string) {
  const { data, error } = await sb.from('hunt').update({ started_at: null })
    .eq('hunt_id', 1)
    .eq('started_at', startedAt)
    .select('hunt_id')
  if (error) throw error
  return data.length > 0
}

function pauseActions({ judgeSignal, clockRef, loadClock }: ClockControls) {
  const pause = async (): Promise<string | null> => {
    if (!judgeSignal || judgeSignal.aborted) return JUDGES_ONLY
    if (!clockRef.current?.startedAt) return 'The hunt has not started.'
    if (clockRef.current.pausedAt) return HUNT_ALREADY_PAUSED
    const { data, error } = await sb.from('hunt').update({
      paused_at: SERVER_TIME,
    }).eq('hunt_id', 1)
      .not('started_at', 'is', null)
      .is('paused_at', null)
      .select('hunt_id')
    if (error) return clockUpdateError(error, CLOCK_PAUSE_ERR)
    const latest = await loadClock()
    if (!data.length) {
      if (latest?.pausedAt) return HUNT_ALREADY_PAUSED
      return 'The hunt cannot be paused in this state.'
    }
    return null
  }

  const resume = async (): Promise<string | null> => {
    if (!judgeSignal || judgeSignal.aborted) return JUDGES_ONLY
    if (!clockRef.current?.pausedAt) return HUNT_NOT_PAUSED
    const { data, error } = await sb.from('hunt').update({ paused_at: null })
      .eq('hunt_id', 1)
      .not('paused_at', 'is', null)
      .select('hunt_id')
    if (error) return clockUpdateError(error, CLOCK_RESUME_ERR)
    await loadClock()
    return data.length ? null : HUNT_NOT_PAUSED
  }

  return { pause, resume }
}

function clockUpdateError(error: unknown, fallback: string): string {
  return isPermissionFailure(error) ? PERMISSION_ERR : huntTimingMessage(error) ?? fallback
}
