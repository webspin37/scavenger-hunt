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

  it('changes phase on the exact boundary and closes submissions at the end of grace', () => {
    expect(huntPhase(start, start, durations)).toBe('strategy')
    expect(huntPhase(start + 5 * minute - 1, start, durations)).toBe('strategy')
    expect(huntPhase(start + 5 * minute, start, durations)).toBe('active')
    expect(huntPhase(start + 125 * minute - 1, start, durations)).toBe('active')
    expect(huntPhase(start + 125 * minute, start, durations)).toBe('grace')
    expect(huntPhase(start + 130 * minute - 1, start, durations)).toBe('grace')
    expect(huntPhase(start + 130 * minute, start, durations)).toBe('closed')
    expect(submissionsOpen('strategy')).toBe(false)
    expect(submissionsOpen('active')).toBe(true)
    expect(submissionsOpen('grace')).toBe(true)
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

describe('remaining time', () => {
  it('formats minutes and hours', () => {
    expect(formatRemaining(0)).toBe('0:00')
    expect(formatRemaining(59_000)).toBe('0:59')
    expect(formatRemaining(60_000)).toBe('1:00')
    expect(formatRemaining(90 * minute)).toBe('1:30:00')
    expect(formatRemaining(120 * minute)).toBe('2:00:00')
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
    expect(huntTimingMessage({ message: 'duplicate key' })).toBeNull()
  })
})
