import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { SUBMISSIONS_CLOSED } from '../hunt-clock'
import type { Item, SubmissionWithRefs, TeamMember } from '../types'
import type { UploadDraft } from './api'
import { CONNECTION_UNSURE, type SetError } from './requests'
import { submissionError, UNREADABLE_PHOTO, videoMimeExtension, type UploadKind } from './save-submission'
import { deleteCapture, keepCapture, loadCaptures, type Capture } from './upload-drafts'

const MEMORY_ONLY = 'Couldn’t save the file locally. Free space or allow browser storage, then retry.'
const OTHER_RUN = 'This capture belongs to an earlier hunt.'
const CHANGED = 'Your team’s submission changed. Save this file to your device or discard it.'
const MISSING = 'That clue is no longer available.'
const LOCAL_ERR = 'Couldn’t remove the local copy. Try again.'
type LocalDraft = Capture & Pick<UploadDraft, 'durable' | 'saving' | 'message'>
type Result = Promise<string | null>

type Options = {
  player: TeamMember | null
  signal?: AbortSignal
  setErr: SetError
  startedAt: string | null
  photosOpen: boolean
  items: Item[]
  subs: SubmissionWithRefs[] | null
  checkRun?: (signal?: AbortSignal) => Result
  validate: (item: Item, kind: UploadKind, file: File) => string | null
  withBusy: (capture: Capture, run: () => Result) => Result
  send: (capture: Capture, retry: boolean, canUpload: () => boolean) => Result
}

export function useUploadDrafts(options: Options) {
  const { player, signal, startedAt } = options
  const { entries, publish, forget, active } = useDraftList(options)
  const visible = entries.filter(d => d.playerId === player?.player_id && d.teamId === player.fk_team_id)
  const latest = useRef({ options, visible })
  useLayoutEffect(() => { latest.current = { options, visible } })

  const current = () => !signal?.aborted && latest.current.options.signal === signal
    && latest.current.options.player?.player_id === player?.player_id
    && latest.current.options.player?.fk_team_id === player?.fk_team_id

  const attempt = async (capture: Capture, blocked: string | null, previous?: LocalDraft) => {
    const canUpload = () => current() && !!capture.startedAt && latest.current.options.photosOpen
      && latest.current.options.startedAt === capture.startedAt
    active.add(capture.id)
    let draft = { ...capture, saving: true, durable: previous?.durable ?? false, message: '' }
    publish(draft)
    let message: string | null
    try {
      if (!draft.durable) {
        await keepCapture(capture)
        if (!current()) return CONNECTION_UNSURE
        draft = { ...draft, durable: true }
        publish(draft)
      }
      message = blocked ?? (canUpload() ? null : SUBMISSIONS_CLOSED)
      if (!message && previous) message = await latest.current.options.checkRun?.(signal) ?? null
      if (!message && !canUpload()) message = SUBMISSIONS_CLOSED
      if (!message) message = await options.send(capture, previous?.durable ?? false, canUpload)
    } catch {
      message = draft.durable ? CONNECTION_UNSURE : MEMORY_ONLY
    } finally {
      active.delete(capture.id)
    }
    if (!current()) return CONNECTION_UNSURE
    if (message) publish({ ...draft, saving: false, message })
    else await forget(draft, true)
    return message
  }

  const capture = async (item: Item, kind: UploadKind, file: File, expectedRevision?: string) => {
    if (!player || !current()) return 'Join a team first'
    const id = crypto.getRandomValues(new Uint32Array(4)).join('-')
    const itemId = item.item_id
    const teamId = player.fk_team_id
    const ext = kind === 'photo' ? 'jpg' : videoMimeExtension(file.type)
    const draft: Capture = {
      id, itemId, teamId, playerId: player.player_id, startedAt, createdAt: Date.now(),
      expectedRevision, file, kind, path: ext ? `${teamId}/${itemId}-${id}.${ext}` : '',
    }
    const blocked = options.validate(item, kind, file)
    if (blocked) return attempt(draft, blocked)
    return options.withBusy(draft, () => attempt(draft, null))
  }

  const retry = async (id: string) => {
    const draft = latest.current.visible.find(d => d.id === id)
    if (!draft || !current() || active.has(id) || draft.saving) return 'Capture unavailable.'
    const blocked = retryError(draft, latest.current.options)
    if (blocked) return blocked
    const { saving, durable, message, ...original } = draft
    return options.withBusy(original, () => attempt(original, null, draft))
  }

  const discard = async (id: string) => {
    const draft = latest.current.visible.find(d => d.id === id)
    if (current() && draft && !draft.saving) await forget(draft, false)
  }
  const rows = visible.map(draft => describe(draft, options))
  return { capture, drafts: { rows, retry, discard } }
}

function submission(subs: Options['subs'], draft: Capture) {
  return subs?.find(s => s.fk_item_id === draft.itemId && s.fk_team_id === draft.teamId)
}

function retryError(draft: LocalDraft, options: Options) {
  if (!options.photosOpen) return SUBMISSIONS_CLOSED
  if (!draft.startedAt || draft.startedAt !== options.startedAt) return OTHER_RUN
  const item = options.items.find(i => i.item_id === draft.itemId)
  if (!item) return MISSING
  if (draft.message === UNREADABLE_PHOTO) return draft.message
  const invalid = options.validate(item, draft.kind, draft.file)
  if (invalid || !options.subs) return invalid
  const current = submission(options.subs, draft) ?? null
  return submissionError(current, draft.expectedRevision) ? CHANGED : null
}

function describe(draft: LocalDraft, options: Options): UploadDraft {
  const { id, itemId, kind, file, createdAt, durable, saving } = draft
  const blocked = saving ? null : retryError(draft, options)
  const message = blocked ?? draft.message
  return { id, itemId, kind, file, createdAt, durable, saving, message, canRetry: !saving && !blocked }
}

function useDraftList({ player, signal, setErr, subs }: Options) {
  const [entries, setEntries] = useState<LocalDraft[]>([])
  const playerId = player?.player_id
  const teamId = player?.fk_team_id
  const active = useMemo(() => new Set<string>(), [signal, playerId, teamId])
  const readFailed = useEffectEvent(() => setErr('Couldn’t open saved captures in this browser.'))

  useEffect(() => {
    setEntries([])
    if (!playerId || !teamId) return
    let stopped = false
    void loadCaptures(playerId, teamId).then(captures => {
      if (stopped || signal?.aborted) return
      setEntries(current => {
        const restored = captures.filter(c => !current.some(d => d.id === c.id))
        return [...restored.map(({ memoryOnly, ...c }) => ({
          ...c, durable: !memoryOnly, saving: false,
          message: memoryOnly ? MEMORY_ONLY : 'Upload not confirmed.',
        })), ...current]
      })
    }, () => {
      if (!stopped && !signal?.aborted) readFailed()
    })
    return () => { stopped = true }
  }, [playerId, teamId, signal])

  const forget = useCallback(async (draft: LocalDraft, confirmed: boolean) => {
    if (signal?.aborted || active.has(draft.id)) return
    active.add(draft.id)
    try {
      await deleteCapture(draft.id)
    } catch {
      if (!signal?.aborted) setErr(LOCAL_ERR)
      if (!confirmed) return
    } finally {
      active.delete(draft.id)
    }
    if (!signal?.aborted) setEntries(current => current.filter(d => d.id !== draft.id))
  }, [active, signal, setErr])

  useEffect(() => {
    for (const draft of entries) {
      if (draft.playerId !== playerId || draft.teamId !== teamId) continue
      const row = submission(subs, draft)
      if (!draft.saving && row?.kind === draft.kind && row.media_path === draft.path) {
        void forget(draft, true)
      }
    }
  }, [entries, subs, forget, playerId, teamId])

  const publish = (draft: LocalDraft) => {
    if (signal?.aborted) return
    setEntries(current => [...current.filter(d => d.id !== draft.id), draft])
  }
  return { entries, publish, forget, active }
}
