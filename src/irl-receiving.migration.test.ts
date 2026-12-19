import { describe, expect, it } from 'vitest'
import sql from '../supabase/migrations/20261218013000_irl_receiving.sql?raw'
import unreceiveSql from '../supabase/migrations/20261219120000_irl_unreceive.sql?raw'
const body = sql.toLowerCase()
const unreceiveBody = unreceiveSql.toLowerCase()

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

describe('IRL unreceive migration', () => {
  it('lets a judge delete the current receipt row and keeps updates blocked', () => {
    expect(unreceiveBody).toContain("if tg_op = 'delete' then")
    expect(unreceiveBody).toContain('return old;')
    expect(unreceiveBody).toContain("if tg_op = 'update' then")
    expect(unreceiveBody).toContain('a receipt cannot be changed')
    expect(unreceiveBody).toContain('delete from public.irl_receipts')
    expect(unreceiveBody).toContain('for update')
    expect(unreceiveBody).toContain('not public.is_judge()')
  })

  it('does not add a history table, extra timestamps, or table write grants', () => {
    expect(unreceiveBody).not.toContain('create table')
    expect(unreceiveBody).not.toContain('unreceived_at')
    expect(unreceiveBody).not.toContain('grant insert')
    expect(unreceiveBody).not.toContain('grant delete')
    expect(unreceiveBody).not.toContain('grant update')
    expect(unreceiveBody).not.toContain('grant all')
    expect(unreceiveBody).toContain('grant execute on function public.unreceive_irl_item(uuid, uuid) to authenticated')
    expect(unreceiveBody).not.toContain('replace_team_photo')
    expect(unreceiveBody).not.toContain('check_off_team_item')
  })
})
