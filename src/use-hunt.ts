import { useCallback, useEffect, useRef, useState } from 'react'
import { sb } from './supabase'
import { STATUS } from './types'
import type { Item, PlayerWithTeam, Screen, SubmissionStatus, SubmissionWithRefs } from './types'

const errMsg = (e: unknown) =>
  typeof e === 'object' && e !== null && 'message' in e ? String((e as { message: unknown }).message) : 'Please try again'

async function shrink(file: File): Promise<Blob | null> {
  try {
    const bmp = await createImageBitmap(file)
    const k = Math.min(1, 1400 / Math.max(bmp.width, bmp.height))
    const c = document.createElement('canvas')
    c.width = Math.round(bmp.width * k)
    c.height = Math.round(bmp.height * k)
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
    return await new Promise<Blob | null>(r => c.toBlob(r, 'image/jpeg', 0.82))
  } catch {
    return null
  }
}

export function useHunt() {
  const [screen, setScreen] = useState<Screen>('loading')
  const [me, setMe] = useState<PlayerWithTeam | null>(null)
  const [judgeId, setJudgeId] = useState<string | null>(null)
  const [items, setItems] = useState<Item[]>([])
  const [subs, setSubs] = useState<SubmissionWithRefs[]>([])
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const [err, setErr] = useState('')
  const started = useRef(false)

  const loadSubs = useCallback(async () => {
    const { data } = await sb
      .from('submissions')
      .select('*, teams(team_name), players(player_name)')
      .order('created_at', { ascending: false })
    setSubs((data ?? []) as SubmissionWithRefs[])
  }, [])

  const loadMe = useCallback(async () => {
    const [p, j] = await Promise.all([
      sb.from('players').select('player_id, player_name, fk_team_id, teams(team_id, team_name)').maybeSingle(),
      sb.from('judges').select('judge_id').maybeSingle(),
    ])
    const player = (p.data ?? null) as unknown as PlayerWithTeam | null
    const jid = (j.data as { judge_id: string } | null)?.judge_id ?? null
    setMe(player)
    setJudgeId(jid)
    const inGame = !!player?.fk_team_id || !!jid
    if (inGame) await loadSubs()
    setScreen(inGame ? 'app' : 'join')
  }, [loadSubs])

  // Start once: anonymous sign-in, then load items and who I am
  useEffect(() => {
    if (started.current) return
    started.current = true
    ;(async () => {
      const { data: { session } } = await sb.auth.getSession()
      if (!session) {
        const { error } = await sb.auth.signInAnonymously()
        if (error) { setErr(error.message); setScreen('error'); return }
      }
      const { data } = await sb.from('items').select('*').order('sort_by')
      setItems((data ?? []) as Item[])
      await loadMe()
    })()
  }, [loadMe])

  // Live updates while the app screen is showing
  useEffect(() => {
    if (screen !== 'app') return
    let t: number | undefined
    const refresh = () => { window.clearTimeout(t); t = window.setTimeout(loadSubs, 300) }
    const ch = sb.channel('subs').on('postgres_changes', { event: '*', schema: 'public', table: 'submissions' }, refresh).subscribe()
    const onVisible = () => { if (!document.hidden) refresh() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearTimeout(t)
      sb.removeChannel(ch)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [screen, loadSubs])

  const join = async (playerName: string, teamCode: string) => {
    const { error } = await sb.rpc('join_team', { p_player_name: playerName, p_code: teamCode })
    if (error) return setErr(error.message)
    setErr('')
    await loadMe()
  }

  const judgeLogin = async (pin: string) => {
    const { data, error } = await sb.rpc('judge_login', { p_pin: pin })
    if (error || !data) return setErr('Wrong judge PIN')
    setErr('')
    await loadMe()
  }

  /** Returns an error message, or null on success. */
  const upload = async (item: Item, file: File): Promise<string | null> => {
    const teamId = me?.fk_team_id
    if (!me || !teamId) return 'Join a team first'
    setBusy(b => ({ ...b, [item.item_id]: true }))
    try {
      const blob = await shrink(file)
      if (!blob) throw new Error('That file isn’t a photo this phone can read')
      const path = `${teamId}/${item.item_id}-${Date.now()}.jpg`
      const up = await sb.storage.from('photos').upload(path, blob, { contentType: 'image/jpeg' })
      if (up.error) throw up.error
      // One row per item per team: a new photo replaces the old one and goes back to Submitted
      const { error } = await sb.from('submissions').upsert(
        {
          fk_item_id: item.item_id,
          fk_team_id: teamId,
          fk_player_id: me.player_id,
          fk_last_judge_id: null,
          photo_path: path,
          submission_status: STATUS.submitted,
          last_modified: new Date().toISOString(),
        },
        { onConflict: 'fk_item_id,fk_team_id' },
      )
      if (error) throw error
      await loadSubs()
      return null
    } catch (e) {
      return errMsg(e)
    } finally {
      setBusy(b => ({ ...b, [item.item_id]: false }))
    }
  }

  /** Judges only. Returns an error message, or null on success. */
  const review = async (s: SubmissionWithRefs, status: SubmissionStatus): Promise<string | null> => {
    if (!judgeId) return 'Judges only'
    const { error } = await sb
      .from('submissions')
      .update({ submission_status: status, fk_last_judge_id: judgeId, last_modified: new Date().toISOString() })
      .eq('submission_id', s.submission_id)
    if (error) return 'Couldn’t update that photo'
    await loadSubs()
    return null
  }

  return { screen, me, judge: judgeId !== null, items, subs, busy, err, setErr, join, judgeLogin, upload, review }
}