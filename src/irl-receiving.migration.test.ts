import { describe, expect, it } from 'vitest'
import sql from '../supabase/migrations/20261218013000_irl_receiving.sql?raw'
const body = sql.toLowerCase()

describe('IRL receiving migration', () => {
  it('stores one receipt per team and item and ignores a second insert', () => {
    expect(body).toContain('constraint irl_receipts_team_item_key unique (fk_team_id, fk_item_id)')
    expect(body).toContain('on conflict (fk_team_id, fk_item_id) do nothing')
    expect(body).toContain('for update')
  })

  it('lets only a judge write a receipt and records who received it', () => {
    const insertAt = body.indexOf('insert into public.irl_receipts')
    const judgeAt = body.indexOf('not public.is_judge()')
    expect(judgeAt).toBeGreaterThan(-1)
    expect(insertAt).toBeGreaterThan(judgeAt)
    expect(body).toContain('new.received_by := auth.uid()')
    expect(body).toContain('new.received_at := statement_timestamp()')
    expect(body).toContain('a receipt cannot be changed')
    expect(body).not.toContain('grant insert')
    expect(body).not.toContain('grant all')
  })

  it('lets a player read only their team and keeps found on their own submission', () => {
    expect(body).toContain('using (fk_team_id = public.my_team_id())')
    expect(body).toContain('using (public.is_judge())')
    expect(body).toContain('p_team_id is distinct from public.my_team_id()')
    expect(body).toContain('new.fk_team_id is distinct from public.my_team_id()')
    expect(body).toContain("new.submission_status in ('approved', 'rejected')")
  })

  it('publishes receipts and does not replace the photo upload function', () => {
    expect(body).toContain('alter publication supabase_realtime add table public.irl_receipts')
    expect(body).not.toContain('replace_team_photo')
    expect(body).not.toContain('guard_submission_window')
  })
})
