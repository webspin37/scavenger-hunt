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

/** Whole minutes for each phase of the hunt. */
export type HuntDurations = {
  /** Planning time before submissions open. Zero skips planning. */
  strategyMinutes: number
  /** Time teams have to submit entries, excluding pauses. */
  activeMinutes: number
  /** Final period after submissions close. Zero ends the hunt immediately after active play. */
  graceMinutes: number
}

/** Server timestamps for this run and the total length of completed pauses. */
export type HuntClockRun = {
  startedAt: string | null
  endedAt: string | null
  pausedAt: string | null
  pausedMs: number
}

type Hsl = { h: number; s: number; l: number }

const GREEN: Hsl = { h: 142, s: 42, l: 32 }
const YELLOW: Hsl = { h: 45, s: 88, l: 57 }
const RED: Hsl = { h: 10, s: 62, l: 44 }
const BLUE: Hsl = { h: 207, s: 55, l: 42 }

export type ClockPaint = { background: string; text: string }

type ClockProgress = {
  /** The current period stays the same while paused. */
  phase: HuntPhase
  /** Full-hunt remaining share for the header fill (1 = full, 0 = empty). */
  progressRemaining: number
  /** Teams can change entries only during unpaused active play. */
  open: boolean
  /** True while a judge has frozen the countdown. */
  paused: boolean
  /** True while the clock holds a start time, including after time runs out. */
  started: boolean
}

type Countdown = {
  /** Time left in this phase, formatted as M:SS or H:MM:SS. */
  timeLabel: string
  /** Header fill color, or null outside a timed phase. */
  background: string | null
  /** Contrasting text color for the header fill, or null when the fill is absent. */
  text: string | null
}

/** Values used to draw the countdown and decide which actions are available. */
export type HuntClockDisplay = HuntDurations & ClockProgress & Countdown

type ClockReading = ClockProgress & {
  /** Milliseconds left in this phase. */
  remainingMs: number
  /** Elapsed share of active play used to blend the countdown colors. */
  activeFraction: number
}

type ClockRuntime = {
  clockNowMs: number
  effectiveStartMs: number | null
  paused: boolean
  forceClosed: boolean
}

/**
 * Completed pauses move the start forward. A current pause freezes the server
 * clock at the pause instant, regardless of the local clock or its offset.
 */
export function clockRuntime(run: HuntClockRun, nowMs: number, offsetMs: number): ClockRuntime {
  let effectiveStartMs = parseInstant(run.startedAt)
  if (effectiveStartMs != null) effectiveStartMs += run.pausedMs
  const pausedAtMs = parseInstant(run.pausedAt)
  return {
    clockNowMs: pausedAtMs ?? nowMs + offsetMs,
    effectiveStartMs,
    paused: pausedAtMs != null,
    forceClosed: run.endedAt != null
      || (run.startedAt != null && effectiveStartMs == null)
      || (run.pausedAt != null && pausedAtMs == null),
  }
}

/** A manual end and unreadable timestamps close the clock immediately. */
export function describeClock(durations: HuntDurations, runtime: ClockRuntime): ClockReading {
  const { clockNowMs, effectiveStartMs, paused, forceClosed } = runtime
  const phase = forceClosed
    ? 'closed'
    : huntPhase(clockNowMs, effectiveStartMs, durations)
  const started = effectiveStartMs != null
  if (phase === 'closed') {
    return {
      phase, started, open: false, paused: false,
      remainingMs: 0, progressRemaining: 0, activeFraction: 1,
    }
  }
  return {
    phase,
    started,
    open: !paused && submissionsOpen(phase),
    paused,
    remainingMs: remainingMs(clockNowMs, effectiveStartMs, durations),
    progressRemaining: overallRemainingRatio(clockNowMs, effectiveStartMs, durations),
    activeFraction: activeFraction(clockNowMs, effectiveStartMs, durations),
  }
}

/** Formats the phase countdown and chooses its fill and contrasting text colors. */
export function formatCountdown(reading: ClockReading): Countdown {
  const paint = phaseAppearance(reading.phase, reading.activeFraction)
  return {
    timeLabel: formatRemaining(reading.remainingMs),
    background: paint?.background ?? null,
    text: paint?.text ?? null,
  }
}

function parseInstant(value: string | null): number | null {
  if (value == null) return null
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : ms
}

export function submissionsOpen(phase: HuntPhase): boolean {
  return phase === 'active'
}

export function remainingMs(serverNowMs: number, startedAtMs: number | null, d: HuntDurations): number {
  if (startedAtMs == null) return 0
  const strategyEnd = startedAtMs + d.strategyMinutes * MINUTE_MS
  const activeEnd = strategyEnd + d.activeMinutes * MINUTE_MS
  const graceEnd = activeEnd + d.graceMinutes * MINUTE_MS
  // The countdown restarts at each phase boundary while the header fill drains continuously.
  const phase = huntPhase(serverNowMs, startedAtMs, d)
  if (phase === 'strategy') return strategyEnd - serverNowMs
  if (phase === 'active') return activeEnd - serverNowMs
  if (phase === 'grace') return graceEnd - serverNowMs
  return 0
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
  return Math.min(1, Math.max(0, (startedAtMs + total - serverNowMs) / total))
}

/** Elapsed fraction of the active hunt, clamped to 0–1. */
export function activeFraction(
  serverNowMs: number,
  startedAtMs: number | null,
  d: HuntDurations,
): number {
  if (startedAtMs == null) return 1
  const start = startedAtMs + d.strategyMinutes * MINUTE_MS
  const span = d.activeMinutes * MINUTE_MS
  return Math.min(1, Math.max(0, (serverNowMs - start) / span))
}

export function phaseAppearance(phase: HuntPhase, fraction: number): ClockPaint | null {
  // Only active play changes color with elapsed time. Grace turns blue when submissions close.
  let color: Hsl
  if (phase === 'strategy') color = GREEN
  else if (phase === 'grace') color = BLUE
  else if (phase === 'active') color = activeHuntColor(fraction)
  else return null
  return {
    background: hsl(color),
    text: color.l >= 50 ? INK : CHALK,
  }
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

export function formatRemaining(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const secs = seconds % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(secs)}`
  return `${minutes}:${pad(secs)}`
}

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

/** Recognizes the database window rejection. Other check errors stay unchanged. */
export function submissionsClosedMessage(error: unknown): string | null {
  return errorText(error).includes(SUBMISSIONS_CLOSED) ? SUBMISSIONS_CLOSED : null
}

export function huntTimingMessage(error: unknown): string | null {
  const text = errorText(error)
  if (text.includes('Hunt timing is locked') || text.includes('The start time cannot be moved')
      || text.includes('End the hunt or wait for it to finish')) {
    return 'Hunt timing is locked until the hunt ends.'
  }
  if (text.includes('The hunt cannot be paused in this state')) {
    return 'The hunt cannot be paused in this state.'
  }
  if (text.includes('The hunt cannot be ended in this state')) {
    return 'The hunt cannot be ended in this state.'
  }
  if (text.includes('The hunt has already ended')) {
    return 'The hunt has already ended.'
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
