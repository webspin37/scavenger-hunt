/** Pure hunt-clock math. The database clock is the authority; this only displays it. */

export const SUBMISSIONS_CLOSED = 'Submissions are not open'
export const MIN_PHASE_MINUTES = 0
export const MAX_PHASE_MINUTES = 1440
export const MIN_ACTIVE_MINUTES = 1

/** Share of the active hunt that stays green, then blends to yellow, then to red. */
export const ACTIVE_GREEN_UNTIL = 0.4
export const ACTIVE_YELLOW_UNTIL = 0.75

const MINUTE_MS = 60_000
const INK = '#14201a'
const CHALK = '#f4f6ef'

export type HuntPhase = 'waiting' | 'strategy' | 'active' | 'grace' | 'closed'

export type HuntDurations = {
  strategyMinutes: number
  activeMinutes: number
  graceMinutes: number
}

export type HuntClockRow = HuntDurations & {
  startedAt: string | null
  pausedAt?: string | null
  pausedMs?: number
}

type Hsl = { h: number; s: number; l: number }

const GREEN: Hsl = { h: 142, s: 42, l: 32 }
const YELLOW: Hsl = { h: 45, s: 88, l: 57 }
const RED: Hsl = { h: 10, s: 62, l: 44 }
const BLUE: Hsl = { h: 207, s: 55, l: 42 }

export type ClockPaint = { background: string; text: string }

export function parseMinuteInput(value: string): number | null {
  const text = value.trim()
  if (!/^\d+$/.test(text)) return null
  const n = Number(text)
  return Number.isSafeInteger(n) ? n : null
}

/** Null when strategy is 0–1440, the active hunt is 1–1440, and grace is 0–1440. */
export function durationFieldError(d: HuntDurations): string | null {
  if (!wholeMinutes(d.strategyMinutes, MIN_PHASE_MINUTES)) {
    return 'Starting strategy must be a whole number of minutes from 0 to 1440.'
  }
  if (!wholeMinutes(d.activeMinutes, MIN_ACTIVE_MINUTES)) {
    return 'Active hunt must be a whole number of minutes from 1 to 1440.'
  }
  if (!wholeMinutes(d.graceMinutes, MIN_PHASE_MINUTES)) {
    return 'Final submissions must be a whole number of minutes from 0 to 1440.'
  }
  return null
}

function wholeMinutes(n: number, min: number): boolean {
  return Number.isInteger(n) && n >= min && n <= MAX_PHASE_MINUTES
}

function parseInstant(value: string | null | undefined): number | null {
  if (value == null) return null
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : ms
}

/**
 * Phase at an authoritative server instant.
 * The boundary instant belongs to the next phase.
 * Photo submissions close at the exact end of the active hunt; grace still counts down with photos closed.
 */
export function huntPhase(serverNowMs: number, startedAtMs: number | null, d: HuntDurations): HuntPhase {
  if (startedAtMs == null) return 'waiting'
  const strategyEnd = startedAtMs + d.strategyMinutes * MINUTE_MS
  const activeEnd = strategyEnd + d.activeMinutes * MINUTE_MS
  const graceEnd = activeEnd + d.graceMinutes * MINUTE_MS
  if (serverNowMs < strategyEnd) return 'strategy'
  if (serverNowMs < activeEnd) return 'active'
  if (serverNowMs < graceEnd) return 'grace'
  return 'closed'
}

export function submissionsOpen(phase: HuntPhase): boolean {
  return phase === 'active'
}

export function remainingMs(serverNowMs: number, startedAtMs: number | null, d: HuntDurations): number {
  if (startedAtMs == null) return 0
  const strategyEnd = startedAtMs + d.strategyMinutes * MINUTE_MS
  const activeEnd = strategyEnd + d.activeMinutes * MINUTE_MS
  const graceEnd = activeEnd + d.graceMinutes * MINUTE_MS
  const phase = huntPhase(serverNowMs, startedAtMs, d)
  const end = phase === 'strategy' ? strategyEnd : phase === 'active' ? activeEnd : phase === 'grace' ? graceEnd : serverNowMs
  return Math.max(0, end - serverNowMs)
}

export function formatRemaining(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const secs = seconds % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(secs)}`
  return `${minutes}:${pad(secs)}`
}

/** Elapsed fraction of the active hunt, clamped to 0–1. */
export function activeFraction(serverNowMs: number, startedAtMs: number | null, d: HuntDurations): number {
  if (startedAtMs == null || d.activeMinutes <= 0) return 1
  const start = startedAtMs + d.strategyMinutes * MINUTE_MS
  const span = d.activeMinutes * MINUTE_MS
  return Math.min(1, Math.max(0, (serverNowMs - start) / span))
}

/**
 * Remaining share of the full hunt (strategy + active + grace), clamped to 0–1.
 * Used only for the header progress fill; phase timing stays unchanged.
 */
export function overallRemainingRatio(
  serverNowMs: number,
  startedAtMs: number | null,
  d: HuntDurations,
): number {
  if (startedAtMs == null) return 0
  const total = (d.strategyMinutes + d.activeMinutes + d.graceMinutes) * MINUTE_MS
  if (total <= 0) return 0
  return Math.min(1, Math.max(0, (startedAtMs + total - serverNowMs) / total))
}

function lerp(a: Hsl, b: Hsl, t: number): Hsl {
  return {
    h: a.h + (b.h - a.h) * t,
    s: a.s + (b.s - a.s) * t,
    l: a.l + (b.l - a.l) * t,
  }
}

function hsl(color: Hsl): string {
  return `hsl(${Math.round(color.h)} ${Math.round(color.s)}% ${Math.round(color.l)}%)`
}

/** Smooth active-hunt color. Green is the longest stretch, then yellow, then red. */
export function activeHuntColor(fraction: number): Hsl {
  const t = Math.min(1, Math.max(0, fraction))
  if (t <= ACTIVE_GREEN_UNTIL) return GREEN
  if (t <= ACTIVE_YELLOW_UNTIL) {
    return lerp(GREEN, YELLOW, (t - ACTIVE_GREEN_UNTIL) / (ACTIVE_YELLOW_UNTIL - ACTIVE_GREEN_UNTIL))
  }
  return lerp(YELLOW, RED, (t - ACTIVE_YELLOW_UNTIL) / (1 - ACTIVE_YELLOW_UNTIL))
}

export function phaseAppearance(phase: HuntPhase, fraction: number): ClockPaint | null {
  const color = phase === 'strategy' ? GREEN
    : phase === 'grace' ? BLUE
      : phase === 'active' ? activeHuntColor(fraction)
        : null
  if (!color) return null
  return {
    background: hsl(color),
    text: color.l >= 50 ? INK : CHALK,
  }
}

export type HuntClockView = {
  phase: HuntPhase
  remainingMs: number
  timeLabel: string
  /** Full-hunt remaining share for the header fill (1 = full, 0 = empty). */
  progressRemaining: number
  open: boolean
  paused: boolean
  background: string | null
  text: string | null
  strategyMinutes: number
  activeMinutes: number
  graceMinutes: number
  started: boolean
}

/**
 * Display state from a stored row, the local clock, and the server offset.
 * effectiveStart = startedAt + pausedMs; clockNow = pausedAt ?? serverNow.
 */
export function describeClock(row: HuntClockRow, nowMs: number, offsetMs: number): HuntClockView {
  const durations: HuntDurations = {
    strategyMinutes: row.strategyMinutes,
    activeMinutes: row.activeMinutes,
    graceMinutes: row.graceMinutes,
  }
  const startedAtMs = parseInstant(row.startedAt)
  const pausedAtMs = parseInstant(row.pausedAt ?? null)
  const pausedMs = Math.max(0, row.pausedMs ?? 0)
  const unreadableStart = row.startedAt != null && startedAtMs == null
  const unreadablePause = row.pausedAt != null && pausedAtMs == null
  const paused = pausedAtMs != null && !unreadablePause
  const serverNowMs = nowMs + offsetMs
  const clockNowMs = paused ? pausedAtMs : serverNowMs
  const effectiveStartMs = startedAtMs == null ? null : startedAtMs + pausedMs
  const phase: HuntPhase = unreadableStart || unreadablePause
    ? 'closed'
    : huntPhase(clockNowMs, effectiveStartMs, durations)
  const fraction = activeFraction(clockNowMs, effectiveStartMs, durations)
  const paint = phaseAppearance(phase, fraction)
  const left = remainingMs(clockNowMs, effectiveStartMs, durations)
  return {
    phase,
    remainingMs: left,
    timeLabel: formatRemaining(left),
    progressRemaining: overallRemainingRatio(clockNowMs, effectiveStartMs, durations),
    open: !paused && submissionsOpen(phase),
    paused,
    background: paint?.background ?? null,
    text: paint?.text ?? null,
    strategyMinutes: row.strategyMinutes,
    activeMinutes: row.activeMinutes,
    graceMinutes: row.graceMinutes,
    started: startedAtMs != null,
  }
}

/** Recognizes the database window rejection. Other check errors stay unchanged. */
export function submissionsClosedMessage(error: unknown): string | null {
  return errorText(error).includes(SUBMISSIONS_CLOSED) ? SUBMISSIONS_CLOSED : null
}

export function huntTimingMessage(error: unknown): string | null {
  const text = errorText(error)
  if (text.includes('Hunt timing is locked')) {
    return 'Hunt timing is locked. Reset the clock before changing it.'
  }
  if (text.includes('The start time cannot be moved')) {
    return 'The start time cannot be moved. Reset the clock to start over.'
  }
  if (text.includes('The hunt cannot be paused in this state')) {
    return 'The hunt cannot be paused in this state.'
  }
  if (text.includes('The hunt has not started')) {
    return 'The hunt has not started.'
  }
  return null
}

function errorText(error: unknown): string {
  if (error == null || typeof error !== 'object') return ''
  const record = error as { message?: unknown; details?: unknown }
  return `${record.message ?? ''}\n${record.details ?? ''}`
}
