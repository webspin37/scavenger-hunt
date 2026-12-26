import { describe, expect, it } from 'vitest'
import {
  ACTIVE_GREEN_UNTIL,
  ACTIVE_YELLOW_UNTIL,
  SUBMISSIONS_CLOSED,
  activeHuntColor,
  clockRuntime,
  describeClock,
  durationFieldError,
  formatCountdown,
  formatRemaining,
  huntPhase,
  huntTimingMessage,
  overallRemainingRatio,
  parseMinuteInput,
  phaseAppearance,
  submissionsClosedMessage,
  submissionsOpen,
} from './hunt-clock'

const start = Date.UTC(2026, 0, 1, 15, 0, 0)
const durations = { strategyMinutes: 5, activeMinutes: 120, graceMinutes: 5 }
const run = { startedAt: new Date(start).toISOString(), endedAt: null, pausedAt: null, pausedMs: 0 }
const minute = 60_000

describe('hunt phase', () => {
  it('stays waiting until a judge starts the clock', () => {
    expect(huntPhase(start, null, durations)).toBe('waiting')
    expect(submissionsOpen('waiting')).toBe(false)
  })

  it('changes phase on the exact boundary and closes submissions when the active hunt ends', () => {
    expect(huntPhase(start, start, durations)).toBe('strategy')
    expect(huntPhase(start + 5 * minute - 1, start, durations)).toBe('strategy')
    expect(huntPhase(start + 5 * minute, start, durations)).toBe('active')
    expect(huntPhase(start + 125 * minute - 1, start, durations)).toBe('active')
    expect(huntPhase(start + 125 * minute, start, durations)).toBe('grace')
    expect(huntPhase(start + 130 * minute - 1, start, durations)).toBe('grace')
    expect(huntPhase(start + 130 * minute, start, durations)).toBe('closed')
    expect(submissionsOpen('strategy')).toBe(false)
    expect(submissionsOpen('active')).toBe(true)
    expect(submissionsOpen('grace')).toBe(false)
    expect(submissionsOpen('closed')).toBe(false)
  })

  it('skips a zero-length strategy or grace period', () => {
    const openImmediately = { strategyMinutes: 0, activeMinutes: 10, graceMinutes: 0 }
    expect(huntPhase(start, start, openImmediately)).toBe('active')
    expect(huntPhase(start + 10 * minute - 1, start, openImmediately)).toBe('active')
    expect(huntPhase(start + 10 * minute, start, openImmediately)).toBe('closed')
  })

  it('uses the server offset instead of a running counter', () => {
    const server = describeClock(durations, clockRuntime(run, start, 0))
    const behind = describeClock(durations, clockRuntime(run, start - minute, minute))
    expect(server.phase).toBe('strategy')
    expect(server.remainingMs).toBe(5 * minute)
    expect(behind).toEqual(server)
  })

  it.each([['strategy', 2], ['active', 15], ['grace', 128]] as const)(
    'shows the elapsed closed clock when a judge ends %s, even while paused', (phase, minutes) => {
      const now = start + minutes * minute
      const endedAt = new Date(now).toISOString()
      const elapsed = describeClock(durations, clockRuntime(run, start + 130 * minute, 0))
      expect(describeClock(durations, clockRuntime(run, now, 0)).phase).toBe(phase)
      for (const pausedAt of [null, endedAt]) {
        const ended = clockRuntime({ ...run, endedAt, pausedAt }, now, 0)
        expect(describeClock(durations, ended)).toEqual(elapsed)
      }
    },
  )

  it('distinguishes a missing start from unreadable timestamps', () => {
    const now = start + 10 * minute
    const waiting = clockRuntime({ ...run, startedAt: null }, now, 0)
    const badStart = clockRuntime({ ...run, startedAt: 'not-a-time' }, now, 0)
    const badPause = clockRuntime({ ...run, pausedAt: 'not-a-time' }, now, 0)
    expect(describeClock(durations, waiting)).toMatchObject({ phase: 'waiting', started: false, open: false })
    expect(describeClock(durations, badStart)).toMatchObject({ phase: 'closed', started: false, open: false })
    expect(describeClock(durations, badPause)).toMatchObject({ phase: 'closed', started: true, open: false })
  })
})

describe('pause and resume', () => {
  it('freezes remaining time and phase while paused', () => {
    const pausedAt = start + 30 * minute
    const frozen = { ...run, pausedAt: new Date(pausedAt).toISOString() }
    const paused = describeClock(durations, clockRuntime(frozen, pausedAt, 0))
    const later = describeClock(durations, clockRuntime(frozen, pausedAt + 20 * minute, minute))
    expect(paused.phase).toBe('active')
    expect(paused.paused).toBe(true)
    expect(paused.open).toBe(false)
    expect(later).toEqual(paused)
    expect(formatCountdown(later)).toEqual({
      timeLabel: '1:35:00',
      background: 'hsl(142 42% 32%)',
      text: '#f4f6ef',
    })
  })

  it('continues the same remaining time after a completed pause', () => {
    const pauseStarted = start + 30 * minute
    const pauseEnded = pauseStarted + 10 * minute
    const before = describeClock(durations, clockRuntime(run, pauseStarted, 0))
    const resumed = clockRuntime({ ...run, pausedMs: 10 * minute }, pauseEnded, 0)
    const after = describeClock(durations, resumed)
    expect(before.phase).toBe('active')
    expect(after.phase).toBe('active')
    expect(after.paused).toBe(false)
    expect(after.open).toBe(true)
    expect(after.remainingMs).toBe(before.remainingMs)
  })

  it('accumulates two completed pauses', () => {
    const now = start + 45 * minute
    const afterTwo = clockRuntime({ ...run, pausedMs: 15 * minute }, now + 15 * minute, 0)
    const withoutPause = clockRuntime(run, now, 0)
    expect(describeClock(durations, afterTwo)).toEqual(describeClock(durations, withoutPause))
  })

  it('keeps the phase when paused at a strategy or active boundary', () => {
    const active = start + 5 * minute
    const atActive = clockRuntime({ ...run, pausedAt: new Date(active).toISOString() }, active, 0)
    const resumedActive = clockRuntime({ ...run, pausedMs: minute }, active + minute, 0)
    expect(describeClock(durations, atActive)).toMatchObject({ phase: 'active', open: false })
    expect(describeClock(durations, resumedActive)).toMatchObject({ phase: 'active', open: true })

    const grace = start + 125 * minute
    const atGrace = clockRuntime({ ...run, pausedAt: new Date(grace).toISOString() }, grace, 0)
    const resumedGrace = clockRuntime({ ...run, pausedMs: 2 * minute }, grace + 2 * minute, 0)
    expect(describeClock(durations, atGrace)).toMatchObject({ phase: 'grace', open: false })
    expect(describeClock(durations, resumedGrace)).toMatchObject({ phase: 'grace', open: false })
  })

  it('does not treat a closed hunt as paused or open', () => {
    const closed = describeClock(durations, clockRuntime(run, start + 130 * minute, 0))
    expect(closed.phase).toBe('closed')
    expect(closed.started).toBe(true)
    expect(closed.paused).toBe(false)
    expect(closed.open).toBe(false)
    expect(formatCountdown(closed)).toEqual({ timeLabel: '0:00', background: null, text: null })
  })
})

describe('remaining time', () => {
  it('counts down a one-minute hunt with both optional phases skipped', () => {
    const shortest = { strategyMinutes: 0, activeMinutes: 1, graceMinutes: 0 }
    const halfway = clockRuntime(run, start + minute / 2, 0)
    expect(describeClock(shortest, halfway)).toMatchObject({
      remainingMs: minute / 2,
      progressRemaining: 0.5,
      activeFraction: 0.5,
    })
    const over = clockRuntime(run, start + minute + 1, 0)
    expect(describeClock(shortest, over).remainingMs).toBe(0)
  })

  it('formats minutes and hours', () => {
    expect(formatRemaining(0)).toBe('0:00')
    expect(formatRemaining(59_000)).toBe('0:59')
    expect(formatRemaining(60_000)).toBe('1:00')
    expect(formatRemaining(90 * minute)).toBe('1:30:00')
    expect(formatRemaining(120 * minute)).toBe('2:00:00')
  })

  it('tracks overall remaining share of the full hunt for the header fill', () => {
    expect(overallRemainingRatio(start, start, durations)).toBe(1)
    expect(overallRemainingRatio(start + 65 * minute, start, durations)).toBeCloseTo(0.5, 5)
    expect(overallRemainingRatio(start + 130 * minute, start, durations)).toBe(0)
    expect(overallRemainingRatio(start, null, durations)).toBe(0)
    const pausedRun = { ...run, pausedAt: new Date(start + 65 * minute).toISOString() }
    const paused = describeClock(durations, clockRuntime(pausedRun, start + 80 * minute, 0))
    expect(paused.progressRemaining).toBeCloseTo(0.5, 5)
    const later = describeClock(durations, clockRuntime(pausedRun, start + 90 * minute, 0))
    expect(later.progressRemaining).toBe(paused.progressRemaining)
  })

  it('colors the countdown by active play and fills the header by the full hunt', () => {
    const reading = describeClock(durations, clockRuntime(run, start + 95 * minute, 0))
    expect(reading.progressRemaining).toBeCloseTo(35 / 130)
    expect(formatCountdown(reading)).toEqual({
      timeLabel: '30:00',
      background: 'hsl(45 88% 57%)',
      text: '#14201a',
    })
  })
})

describe('active hunt color', () => {
  it('keeps green longest, then yellow, then red, without a jump at the boundaries', () => {
    expect(ACTIVE_GREEN_UNTIL).toBeGreaterThan(ACTIVE_YELLOW_UNTIL - ACTIVE_GREEN_UNTIL)
    expect(ACTIVE_YELLOW_UNTIL - ACTIVE_GREEN_UNTIL).toBeGreaterThan(1 - ACTIVE_YELLOW_UNTIL)
    const green = phaseAppearance('active', 0)
    const stillGreen = phaseAppearance('active', ACTIVE_GREEN_UNTIL)
    const yellow = phaseAppearance('active', ACTIVE_YELLOW_UNTIL)
    const red = phaseAppearance('active', 1)
    expect(stillGreen).toEqual(green)
    expect(yellow?.background).toBe('hsl(45 88% 57%)')
    expect(red?.background).toBe('hsl(10 62% 44%)')
    const mid = activeHuntColor((ACTIVE_GREEN_UNTIL + ACTIVE_YELLOW_UNTIL) / 2)
    expect(Math.round(mid.h)).toBeGreaterThan(45)
    expect(Math.round(mid.h)).toBeLessThan(142)
  })

  it('uses green for strategy, blue for grace, and no hunt color before or after', () => {
    expect(phaseAppearance('strategy', 0)?.background).toBe(phaseAppearance('active', 0)?.background)
    expect(phaseAppearance('grace', 1)?.background).toBe('hsl(207 55% 42%)')
    expect(phaseAppearance('waiting', 0)).toBeNull()
    expect(phaseAppearance('closed', 1)).toBeNull()
  })
})

describe('duration validation', () => {
  it('accepts a skipped strategy or grace period and requires an active hunt', () => {
    expect(durationFieldError({ strategyMinutes: 0, activeMinutes: 1, graceMinutes: 0 })).toBeNull()
    expect(durationFieldError({ strategyMinutes: 1440, activeMinutes: 1440, graceMinutes: 1440 })).toBeNull()
    expect(durationFieldError({ strategyMinutes: 0, activeMinutes: 0, graceMinutes: 5 })).toMatch(/Active hunt/)
    expect(durationFieldError({ strategyMinutes: -1, activeMinutes: 120, graceMinutes: 5 })).toMatch(/strategy/i)
    expect(durationFieldError({ strategyMinutes: 5, activeMinutes: 120, graceMinutes: 1441 })).toMatch(/Final/)
    expect(parseMinuteInput('05')).toBe(5)
    expect(parseMinuteInput('1.5')).toBeNull()
    expect(parseMinuteInput('')).toBeNull()
  })
})

describe('database error text', () => {
  it('recognizes the submission window and clock errors', () => {
    expect(submissionsClosedMessage({ code: '23514', message: SUBMISSIONS_CLOSED })).toBe(SUBMISSIONS_CLOSED)
    expect(submissionsClosedMessage({ code: '23514', message: 'A photo replacement needs an item, a team, and a file path' })).toBeNull()
    expect(huntTimingMessage({ message: 'The hunt cannot be paused in this state.' })).toMatch(/paused/)
    expect(huntTimingMessage({ message: 'The hunt cannot be ended in this state.' })).toMatch(/cannot be ended/)
    expect(huntTimingMessage({ message: 'The hunt has already ended.' })).toMatch(/already ended/)
    expect(huntTimingMessage({ message: 'duplicate key' })).toBeNull()
  })

  it('explains the timing lock without directing judges to a separate action', () => {
    for (const message of [
      'Hunt timing is locked. Reset the clock before changing it.',
      'The start time cannot be moved. Reset the clock to start over.',
      'End the hunt or wait for it to finish before resetting the clock.',
    ]) {
      expect(huntTimingMessage({ message })).toBe('Hunt timing is locked until the hunt ends.')
    }
  })
})
