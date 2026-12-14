import { useCallback, useEffect, useRef, useState } from 'react'
import { sb } from './supabase'
import { STATUS } from './types'
import type { Item, Player, PlayerWithTeam, Screen, SubmissionStatus, SubmissionWithRefs, TeamRef } from './types'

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
  const [busy, setBusy] = useState<Record<string, 'upload' | 'delete'>>({})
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
    const { data: { session } } = await sb.auth.getSession()
    const uid = session?.user.id
    if (!uid) {
      setMe(null)
      setJudgeId(null)
      setErr('Sign-in did not finish. Refresh and try again.')
      setScreen('join')
      return { player: null as PlayerWithTeam | null, judgeId: null as string | null, error: 'Sign-in did not finish. Refresh and try again.' }
    }
    const [p, j] = await Promise.all([
      sb.from('players').select('player_id, player_name, fk_team_id').eq('player_id', uid).maybeSingle(),
      sb.from('judges').select('judge_id').eq('judge_id', uid).maybeSingle(),
    ])
    if (p.error) {
      setMe(null)
      setJudgeId(null)
      setErr(p.error.message)
      setScreen('join')
      return { player: null as PlayerWithTeam | null, judgeId: null as string | null, error: p.error.message }
    }
    const row = (p.data ?? null) as Player | null
    let teams: TeamRef | null = null
    if (row?.fk_team_id) {
      const team = await sb.from('teams').select('team_id, team_name').eq('team_id', row.fk_team_id).maybeSingle()
      if (!team.error && team.data) teams = team.data as TeamRef
    }
    const player = row ? { ...row, teams } : null
    const jid = (j.data as { judge_id: string } | null)?.judge_id ?? null
    setMe(player)
    setJudgeId(jid)
    const inGame = !!player?.fk_team_id || !!jid
    if (inGame) await loadSubs()
    setScreen(inGame ? 'app' : 'join')
    return { player, judgeId: jid, error: null as string | null }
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
    const name = playerName.trim()
    const code = teamCode.trim()
    if (!name || !code) return setErr('Enter your name and team code.')
    const { data: { session } } = await sb.auth.getSession()
    if (!session) {
      const { error } = await sb.auth.signInAnonymously()
      if (error) return setErr(error.message)
    }
    const { error } = await sb.rpc('join_team', { p_player_name: name, p_code: code })
    if (error) return setErr(error.message)
    setErr('')
    const meNow = await loadMe()
    if (meNow.error || meNow.player?.fk_team_id || meNow.judgeId) return
    setErr('The team code was accepted, but your team did not load. Try again.')
  }

  /** Signs out so this browser can join a different team. Returns an error message, or null. */
  const leave = async (): Promise<string | null> => {
    const { error } = await sb.auth.signOut()
    if (error) return error.message
    setMe(null)
    setJudgeId(null)
    setSubs([])
    setErr('')
    const { error: signInError } = await sb.auth.signInAnonymously()
    setScreen('join')
    return signInError?.message ?? null
  }

  const judgeLogin = async (pin: string) => {
    if (!pin) return setErr('Enter the judge PIN.')
    const { data: { session } } = await sb.auth.getSession()
    if (!session) {
      const { error } = await sb.auth.signInAnonymously()
      if (error) return setErr(error.message)
    }
    const { data, error } = await sb.rpc('judge_login', { p_pin: pin })
    if (error) return setErr(error.message)
    if (!data) return setErr('Wrong judge PIN')
    setErr('')
    await loadMe()
  }

  /** Returns an error message, or null on success. */
  const upload = async (item: Item, file: File): Promise<string | null> => {
    const teamId = me?.fk_team_id
    if (!me || !teamId) return 'Join a team first'
    setBusy(b => ({ ...b, [item.item_id]: 'upload' }))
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
      setBusy(b => { const next = { ...b }; delete next[item.item_id]; return next })
    }
  }

  /** Removes this team's photo without uploading a replacement. */
  const removePhoto = async (s: SubmissionWithRefs): Promise<string | null> => {
    const teamId = me?.fk_team_id
    if (!me || !teamId) return 'Join a team first'
    if (s.fk_team_id !== teamId) return 'That photo belongs to another team'
    setBusy(b => ({ ...b, [s.fk_item_id]: 'delete' }))
    try {
      const { data, error } = await sb.from('submissions').delete().eq('submission_id', s.submission_id).select('submission_id')
      if (error) throw error
      if (!data?.length) throw new Error('Couldn’t delete that photo')
      if (s.photo_path) await sb.storage.from('photos').remove([s.photo_path])
      await loadSubs()
      return null
    } catch (e) {
      return errMsg(e)
    } finally {
      setBusy(b => { const next = { ...b }; delete next[s.fk_item_id]; return next })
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

  return { screen, me, judge: judgeId !== null, items, subs, busy, err, setErr, join, leave, judgeLogin, upload, removePhoto, review }
}