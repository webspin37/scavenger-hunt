import { describe, expect, it, vi } from 'vitest'
import { clockFromRow } from './use-hunt-clock'

vi.mock('../supabase', () => ({ sb: {} }))

describe('clockFromRow', () => {
  const row = {
    strategy_minutes: 5,
    active_minutes: 120,
    grace_minutes: 5,
    started_at: '2026-12-16T15:00:00Z',
    ended_at: null,
    paused_at: null,
    paused_ms: 0,
    server_now: '2026-12-16T15:10:00Z',
  }

  it('keeps a current pause and completed pause time', () => {
    const paused = { ...row, paused_at: row.server_now, paused_ms: 500 }
    expect(clockFromRow(paused)).toMatchObject({
      startedAt: row.started_at,
      endedAt: null,
      pausedAt: row.server_now,
      pausedMs: 500,
    })
  })

  it('preserves the run and its end at server precision', () => {
    const startedAt = '2026-12-16T15:00:00.123456+00:00'
    const endedAt = '2026-12-16T15:10:00.654321+00:00'
    expect(clockFromRow({ ...row, started_at: startedAt, ended_at: endedAt }))
      .toMatchObject({ startedAt, endedAt })
  })

  it('rejects an incomplete or malformed end field', () => {
    expect(clockFromRow({ ...row, ended_at: undefined })).toBeNull()
    expect(clockFromRow({ ...row, ended_at: false })).toBeNull()
  })

  it('rejects incomplete or malformed pause fields', () => {
    expect(clockFromRow({ ...row, paused_at: undefined })).toBeNull()
    expect(clockFromRow({ ...row, paused_ms: undefined })).toBeNull()
    expect(clockFromRow({ ...row, paused_at: 1 })).toBeNull()
    expect(clockFromRow({ ...row, paused_ms: null })).toBeNull()
    expect(clockFromRow({ ...row, paused_ms: '500' })).toBeNull()
    expect(clockFromRow({ ...row, paused_ms: -1 })).toBeNull()
  })
})
