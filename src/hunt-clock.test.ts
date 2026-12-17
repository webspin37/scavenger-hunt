import { describe, expect, it } from 'vitest'
import {
  ACTIVE_GREEN_UNTIL,
  ACTIVE_YELLOW_UNTIL,
  SUBMISSIONS_CLOSED,
  activeHuntColor,
  describeClock,
  durationFieldError,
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
    const row = {
      strategyMinutes: 5,
      activeMinutes: 120,
      graceMinutes: 5,
      startedAt: new Date(start).toISOString(),
      pausedAt: null,
      pausedMs: 0,
    }
    const early = describeClock(row, start, 0)
    const late = describeClock(row, start - minute, minute)
    expect(early.phase).toBe('strategy')
    expect(late.phase).toBe(early.phase)
    expect(late.timeLabel).toBe(early.timeLabel)
    expect(describeClock({ ...row, startedAt: null }, start, 0).phase).toBe('waiting')
    expect(describeClock({ ...row, startedAt: 'not-a-time' }, start, 0).open).toBe(false)
  })
})

describe('pause and resume', () => {
  const rowBase = {
    strategyMinutes: 5,
    activeMinutes: 120,
    graceMinutes: 5,
    startedAt: new Date(start).toISOString(),
    pausedAt: null as string | null,
    pausedMs: 0,
  }

  it('freezes remaining time and phase while paused', () => {
    const pausedAt = start + 30 * minute
    const paused = describeClock({
      ...rowBase,
      pausedAt: new Date(pausedAt).toISOString(),
      pausedMs: 0,
    }, pausedAt, 0)
    const later = describeClock({
      ...rowBase,
      pausedAt: new Date(pausedAt).toISOString(),
      pausedMs: 0,
    }, pausedAt + 20 * minute, 0)
    expect(paused.phase).toBe('active')
    expect(paused.paused).toBe(true)
    expect(paused.open).toBe(false)
    expect(later.phase).toBe(paused.phase)
    expect(later.timeLabel).toBe(paused.timeLabel)
    expect(later.background).toBe(paused.background)
  })

  it('continues the same remaining time after a completed pause', () => {
    const pauseStarted = start + 30 * minute
    const pauseEnded = pauseStarted + 10 * minute
    const before = describeClock(rowBase, pauseStarted, 0)
    const after = describeClock({
      ...rowBase,
      pausedAt: null,
      pausedMs: 10 * minute,
    }, pauseEnded, 0)
    expect(before.phase).toBe('active')
    expect(after.phase).toBe('active')
    expect(after.paused).toBe(false)
    expect(after.open).toBe(true)
    expect(after.timeLabel).toBe(before.timeLabel)
  })

  it('accumulates two completed pauses', () => {
    const afterTwo = describeClock({
      ...rowBase,
      pausedMs: 15 * minute,
    }, start + 5 * minute + 40 * minute + 15 * minute, 0)
    const withoutPause = describeClock(rowBase, start + 5 * minute + 40 * minute, 0)
    expect(afterTwo.phase).toBe(withoutPause.phase)
    expect(afterTwo.timeLabel).toBe(withoutPause.timeLabel)
  })

  it('keeps the phase when paused at a strategy or active boundary', () => {
    const atActive = describeClock({
      ...rowBase,
      pausedAt: new Date(start + 5 * minute).toISOString(),
    }, start + 5 * minute, 0)
    expect(atActive.phase).toBe('active')
    const resumedActive = describeClock({
      ...rowBase,
      pausedMs: minute,
    }, start + 5 * minute + minute, 0)
    expect(resumedActive.phase).toBe('active')

    const atGrace = describeClock({
      ...rowBase,
      pausedAt: new Date(start + 125 * minute).toISOString(),
    }, start + 125 * minute, 0)
    expect(atGrace.phase).toBe('grace')
    const resumedGrace = describeClock({
      ...rowBase,
      pausedMs: 2 * minute,
    }, start + 125 * minute + 2 * minute, 0)
    expect(resumedGrace.phase).toBe('grace')
    expect(resumedGrace.open).toBe(false)
  })

  it('does not treat a closed hunt as paused or open', () => {
    const closed = describeClock(rowBase, start + 130 * minute, 0)
    expect(closed.phase).toBe('closed')
    expect(closed.paused).toBe(false)
    expect(closed.open).toBe(false)
  })
})

describe('remaining time', () => {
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
    const pausedRow = {
      strategyMinutes: durations.strategyMinutes,
      activeMinutes: durations.activeMinutes,
      graceMinutes: durations.graceMinutes,
      startedAt: new Date(start).toISOString(),
      pausedAt: new Date(start + 65 * minute).toISOString(),
      pausedMs: 0,
    }
    const paused = describeClock(pausedRow, start + 80 * minute, 0)
    expect(paused.progressRemaining).toBeCloseTo(0.5, 5)
    expect(describeClock(pausedRow, start + 90 * minute, 0).progressRemaining).toBe(paused.progressRemaining)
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
  it('recognizes the submission window and a locked clock', () => {
    expect(submissionsClosedMessage({ code: '23514', message: SUBMISSIONS_CLOSED })).toBe(SUBMISSIONS_CLOSED)
    expect(submissionsClosedMessage({ code: '23514', message: 'A photo replacement needs an item, a team, and a file path' })).toBeNull()
    expect(huntTimingMessage({ message: 'Hunt timing is locked. Reset the clock before changing it.' })).toMatch(/locked/)
    expect(huntTimingMessage({ message: 'The hunt cannot be paused in this state.' })).toMatch(/paused/)
    expect(huntTimingMessage({ message: 'duplicate key' })).toBeNull()
  })
})
