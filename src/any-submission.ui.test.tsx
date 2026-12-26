import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { HuntTab } from './ui/HuntTab'
import { submissionActions } from './ui/submissionActions'
import { useSubmissionChoice } from './ui/useSubmissionChoice'
import { anySelectionWouldOverwrite, ITEM_TYPE, STATUS, type SubmissionWithRefs } from './types'
import type { BusyKind } from './use-hunt'

const leaf = { item_id: 'leaf', item_name: 'Leaf', item_type: ITEM_TYPE.any, item_points: 1, sort_by: 1 }
const checked: SubmissionWithRefs = {
  submission_id: 'sub', revision: 'r1', fk_team_id: 'red', fk_item_id: 'leaf', fk_player_id: 'ada',
  kind: 'checkoff', media_path: null, submission_status: STATUS.submitted, fk_last_judge_id: null,
  rejection_reason: null,
  created_at: '2026-12-20T00:00:00Z', last_modified: null, teams: null, players: null,
}
const photo = { ...checked, revision: 'r-photo', kind: 'photo', media_path: 'red/leaf' } as const
const video = { ...checked, revision: 'r-video', kind: 'video', media_path: 'red/clip' } as const

it('warns only when an Any item switches to a different completion method', () => {
  expect(anySelectionWouldOverwrite(ITEM_TYPE.any, undefined, 'photo')).toBe(false)
  expect(anySelectionWouldOverwrite(ITEM_TYPE.any, checked, 'checkoff')).toBe(false)
  expect(anySelectionWouldOverwrite(ITEM_TYPE.any, checked, 'photo')).toBe(true)
  expect(anySelectionWouldOverwrite(ITEM_TYPE.any, photo, 'video')).toBe(true)
  expect(anySelectionWouldOverwrite(ITEM_TYPE.any, photo, 'photo')).toBe(false)
  expect(anySelectionWouldOverwrite(ITEM_TYPE.any, video, 'checkoff')).toBe(true)
  expect(anySelectionWouldOverwrite(ITEM_TYPE.photo, photo, 'photo')).toBe(false)
  expect(anySelectionWouldOverwrite(ITEM_TYPE.irl, checked, 'checkoff')).toBe(false)
  expect(anySelectionWouldOverwrite(ITEM_TYPE.video, video, 'photo')).toBe(false)
})

describe('Any hunt actions', () => {
  it('offers all methods whenever this team has no submission', () => {
    for (const html of [hunt(), hunt({ ...checked, fk_team_id: 'blue' })]) {
      expect(html).toContain('Add photo for Leaf')
      expect(html).toContain('Add video for Leaf')
      expect(html).toContain('Mark Leaf complete')
    }
  })

  it.each(['photo', 'video', 'checkoff'] as const)('disables all three methods while saving %s', (kind) => {
    const html = hunt(undefined, kind)
    expect(html).toContain(kind === 'checkoff' ? 'Saving checkoff' : `Uploading ${kind}`)
    expect(html.match(/disabled/g)).toHaveLength(3)
  })

  it.each([photo, video])('highlights the saved $kind and offers both alternatives', sub => {
    for (const html of [hunt(sub), hunt({ ...sub, submission_status: STATUS.rejected })]) {
      expect(html).toContain(`/public/${sub.kind}s/${sub.media_path}`)
      expect(html).toContain(`is-current" title="Replace ${sub.kind} for Leaf"`)
      expect(html).toContain(`Delete ${sub.kind} for Leaf`)
      expect(html).toContain(`Add ${sub.kind === 'photo' ? 'video' : 'photo'} for Leaf`)
      expect(html).toContain('Mark Leaf complete')
      expect(html.match(/is-current/g)).toHaveLength(1)
      expect(html).not.toContain('disabled')
    }
    expect(hunt(sub, 'delete').match(/disabled/g)).toHaveLength(4)
  })

  it('offers undo and both media methods even for a rejected checkoff', () => {
    for (const html of [hunt(checked), hunt({ ...checked, submission_status: STATUS.rejected })]) {
      expect(html).toContain('icon-btn is-current')
      expect(html).toContain('aria-pressed="true"')
      expect(html).toContain('Clear checkoff for Leaf')
      expect(html).toContain('Add photo for Leaf')
      expect(html).toContain('Add video for Leaf')
    }
    expect(hunt(checked, 'delete').match(/disabled/g)).toHaveLength(3)
  })

  it.each([checked, photo, video])('keeps the $kind rejection reason after the cutoff and hides retry guidance', sub => {
    const rejected = { ...sub, submission_status: STATUS.rejected, rejection_reason: 'Wrong tree.' }
    const retry = sub.kind === 'checkoff' ? 'Clear the checkmark' : 'Try again.'
    const open = hunt(rejected)
    expect(open).toContain('Rejected: Wrong tree.')
    expect(open).toContain(retry)
    const closed = hunt(rejected, undefined, false)
    expect(closed).toContain('Reason: Wrong tree.')
    expect(closed).not.toContain(retry)
    expect(hunt({ ...rejected, submission_status: STATUS.submitted })).not.toContain('Wrong tree.')
  })

  it('keeps the rejection message when the judge gives no reason', () => {
    const rejected = { ...photo, submission_status: STATUS.rejected }
    expect(hunt(rejected)).toContain('A judge rejected this photo.')
    const closed = hunt(rejected, undefined, false)
    expect(closed).toContain('Leaf: Rejected')
    expect(closed).not.toContain('Reason:')
  })

  it.each([checked, photo, video])('counts a $kind immediately and locks it after the cutoff or approval', sub => {
    const label = sub.kind === 'checkoff' ? 'Checked off' : 'Accepted'
    const open = hunt(sub)
    expect(open).toContain('class="item done"')
    expect(open).toContain(`by Ada · ${label}`)
    expect(open).toContain('class="item-actions"')
    const approved = hunt({ ...sub, submission_status: STATUS.accepted })
    expect(approved).toContain(`by Ada · ${label}`)
    const closed = hunt(sub, undefined, false)
    expect(closed).toContain(`Leaf: ${label}`)
    expect(closed).toContain('item-status is-ok')
    for (const html of [approved, closed]) {
      expect(html).not.toMatch(/class="item-actions"|Delete (photo|video) for Leaf/)
    }
  })

  it.each([
    [STATUS.submitted, 'Checked off', 'ok'],
    [STATUS.accepted, 'Checked off', 'ok'],
    [STATUS.rejected, 'Rejected', 'bad'],
  ] as const)('shows the closed status for a %s Any checkoff', (status, label, tone) => {
    const html = hunt({ ...checked, submission_status: status }, undefined, false)
    expect(html).toContain(`Leaf: ${label}`)
    expect(html).toContain(`item-status is-${tone}`)
  })
})

describe('checkoff changes', () => {
  it.each([photo, video])('waits for Continue before overwriting a $kind with a checkoff', async sub => {
    const { choice, writes } = await mountChoice(sub)
    await act(() => choice().chooseCheckoff())
    expect(choice().confirming).toBe(true)
    await act(() => choice().cancel())
    expect(writes.checkOff).not.toHaveBeenCalled()
    await act(() => choice().chooseCheckoff())
    await act(() => choice().confirm())
    expect(writes.checkOff).toHaveBeenCalledExactlyOnceWith(leaf, sub.revision)
    expect(writes.remove).not.toHaveBeenCalled()
  })

  it.each([STATUS.submitted, STATUS.rejected])('clears a %s checkoff and lets the team try again', async status => {
    const original = { ...checked, submission_status: status }
    const { choice, writes, render } = await mountChoice(original)
    await act(() => choice().chooseCheckoff())
    expect(writes.remove).toHaveBeenCalledExactlyOnceWith(original)
    const next = await render(undefined)
    await act(() => choice().chooseCheckoff())
    expect(next.checkOff).toHaveBeenCalledExactlyOnceWith(leaf, undefined)
  })
})

describe('media changes', () => {
  it('keeps the native picker mounted when the controls close', () => {
    const closed = hunt(undefined, undefined, false)
    expect(closed).not.toContain('class="item-actions"')
    expect(closed).toMatch(/<input [^>]*type="file"[^>]*hidden/)
  })

  it('warns before switching methods and re-prompts after native cancellation', async () => {
    const { choice, writes, input, change, file } = await mountChoice(checked)
    await act(() => choice().chooseFile('video'))
    expect(choice().media).toMatchObject({ kind: 'video', overwrite: true })
    expect(choice().confirming).toBe(false)
    expect(input.click).not.toHaveBeenCalled()
    await act(() => {
      choice().media!.open('camera')
      expect(input.click).toHaveBeenCalledOnce()
    })
    expect(choice().media).toBeNull()
    input.oncancel?.(new Event('cancel'))
    change()
    expect(writes.uploadVideo).not.toHaveBeenCalled()
    await act(() => choice().chooseFile('video'))
    expect(input.click).toHaveBeenCalledOnce()
    expect(choice().media).toMatchObject({ kind: 'video', overwrite: true })
    expect(writes.uploadVideo).not.toHaveBeenCalled()
    await act(() => choice().media!.open('existing'))
    change()
    expect(writes.uploadVideo).toHaveBeenCalledExactlyOnceWith(
      leaf, file, checked.revision,
    )
    expect(writes.remove).not.toHaveBeenCalled()
  })

  it('ignores an unconfirmed media switch', async () => {
    const { choice, writes, input, change } = await mountChoice(video)
    await act(() => choice().chooseFile('photo'))
    expect(choice().media).toMatchObject({ kind: 'photo', overwrite: true })
    await act(() => choice().cancel())
    expect(choice().media).toBeNull()
    change()
    expect(input.click).not.toHaveBeenCalled()
    expect(writes.uploadPhoto).not.toHaveBeenCalled()
    expect(writes.remove).not.toHaveBeenCalled()
  })

  it.each(['photo', 'video'] as const)('switches from camera to existing %s on the same input', async kind => {
    const { choice, input, clicks } = await mountChoice()
    await act(() => choice().chooseFile(kind))
    expect(choice().media).toMatchObject({ kind, overwrite: false })
    expect(input.click).not.toHaveBeenCalled()
    await act(() => {
      choice().media!.open('camera')
      expect(clicks).toEqual([{
        accept: kind === 'photo' ? 'image/*' : 'video/*', capture: 'environment',
      }])
    })
    input.oncancel?.(new Event('cancel'))
    await act(() => choice().chooseFile(kind))
    await act(() => {
      choice().media!.open('existing')
      expect(clicks[1]).toEqual({
        accept: kind === 'photo' ? 'image/*' : 'video/mp4,video/webm,video/quicktime', capture: null,
      })
    })
  })

  it.each([photo, video])('can pick the same $kind twice', async sub => {
    const { choice, writes, input, change, file } = await mountChoice(sub)
    const isPhoto = sub.kind === 'photo'
    const upload = isPhoto ? writes.uploadPhoto : writes.uploadVideo
    for (let i = 1; i <= 2; i++) {
      await act(() => choice().chooseFile(sub.kind))
      expect(choice().media?.overwrite).toBe(false)
      await act(() => choice().media!.open('existing'))
      expect(input.click).toHaveBeenCalledTimes(i)
      expect(input.accept).toContain(isPhoto ? 'image/*' : 'video/mp4')
      input.value = file.name
      change()
      expect(input.value).toBe('')
      expect(upload).toHaveBeenNthCalledWith(i, leaf, file, sub.revision)
    }
  })

  it.each([
    { mode: 'first upload', sub: undefined },
    { mode: 'same method', sub: photo },
    { mode: 'confirmed switch', sub: checked },
  ])('keeps the original $mode after controls remount', async ({ sub }) => {
    const { choice, render, writes, change, file } = await mountChoice(sub)
    await act(() => choice().chooseFile('photo'))
    await act(() => choice().media!.open('camera'))
    const next = await render({ ...video, revision: 'r2' })
    change()
    change()
    expect(writes.uploadPhoto).toHaveBeenCalledExactlyOnceWith(
      leaf, file, sub?.revision,
    )
    expect(next.uploadPhoto).not.toHaveBeenCalled()
    expect(writes.remove).not.toHaveBeenCalled()
  })

  it('keeps the original run while the source dialog is open', async () => {
    const { choice, render, writes, change, file } = await mountChoice()
    await act(() => choice().chooseFile('photo'))
    const next = await render()
    await act(() => choice().media!.open('camera'))
    change()
    expect(writes.uploadPhoto).toHaveBeenCalledExactlyOnceWith(leaf, file, undefined)
    expect(next.uploadPhoto).not.toHaveBeenCalled()
  })

  it('dismisses a source dialog when the submission changes', async () => {
    const { choice, render, input } = await mountChoice(checked)
    await act(() => choice().chooseFile('photo'))
    await render(video)
    expect(choice().media).toBeNull()
    expect(input.click).not.toHaveBeenCalled()
  })

  it('keeps an open chooser bound to the original run', async () => {
    const { choice, render, writes, input, change, file } = await mountChoice()
    await act(() => choice().chooseFile('video'))
    await act(() => choice().media!.open('existing'))
    const next = await render()
    await act(() => choice().chooseFile('video'))
    expect(choice().media).toBeNull()
    expect(input.click).toHaveBeenCalledOnce()
    change()
    expect(writes.uploadVideo).toHaveBeenCalledExactlyOnceWith(
      leaf, file, undefined,
    )
    expect(next.uploadVideo).not.toHaveBeenCalled()
  })

  it('drops a source choice if the team changes before capture', async () => {
    const { choice, picker, input } = await mountChoice()
    await act(() => choice().chooseFile('photo'))
    const next = { click: vi.fn() } as unknown as HTMLInputElement
    picker.current = next
    await act(() => choice().media!.open('camera'))
    expect(input.click).not.toHaveBeenCalled()
    expect(next.click).not.toHaveBeenCalled()
  })

  it('ignores the old picker after a team change', async () => {
    const { choice, writes, picker, change } = await mountChoice()
    await act(() => choice().chooseFile('video'))
    await act(() => choice().media!.open('camera'))
    picker.current = {} as HTMLInputElement
    change()
    expect(writes.uploadVideo).not.toHaveBeenCalled()
  })
})

function hunt(sub?: SubmissionWithRefs, pending?: BusyKind, photosOpen = true) {
  return renderToStaticMarkup(
    <HuntTab
      items={[leaf]}
      me={{ player_id: 'ada', player_name: 'Ada', fk_team_id: 'red', teams: null }}
      submissions={{ rows: sub ? [sub] : [], busy: pending ? { leaf: pending } : {} }}
      photosOpen={photosOpen}
      actions={{ onFile() {}, onVideo() {}, onToggleCheckOff() {}, onDelete() {} }}
    />,
  )
}

type SubmissionChoice = ReturnType<typeof useSubmissionChoice>

async function mountChoice(initial?: SubmissionWithRefs) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('document', Object.assign(new EventTarget(), { nodeType: 9 }))
  vi.stubGlobal('window', { document, HTMLIFrameElement: class {} })
  const root = createRoot(document)
  onTestFinished(async () => {
    await act(() => root.unmount())
    vi.unstubAllGlobals()
  })
  const file = new File(['leaf'], 'leaf')
  const attributes = new Map<string, string>()
  const clicks: { accept: string; capture: string | null }[] = []
  const input = {
    files: [file],
    setAttribute: (name: string, value: string) => attributes.set(name, value),
    removeAttribute: (name: string) => attributes.delete(name),
    click: vi.fn(() => clicks.push({ accept: input.accept, capture: attributes.get('capture') ?? null })),
  } as unknown as HTMLInputElement
  const picker = { current: input }
  const change = () => input.onchange?.(new Event('change'))
  let current!: SubmissionChoice
  function Probe({ sub, actions }: {
    sub?: SubmissionWithRefs
    actions: ReturnType<typeof submissionActions>
  }) {
    current = useSubmissionChoice(leaf, sub, actions, picker)
    return null
  }
  const render = async (sub?: SubmissionWithRefs) => {
    const writes = {
      checkOff: vi.fn(async () => null),
      remove: vi.fn(async () => null),
      uploadPhoto: vi.fn(async () => null),
      uploadVideo: vi.fn(async () => null),
    }
    const actions = submissionActions(writes, vi.fn(), vi.fn())
    await act(() => root.render(
      <Probe key={sub?.revision} sub={sub} actions={actions} />,
    ))
    return writes
  }
  const writes = await render(initial)
  return { choice: () => current, writes, render, picker, input, file, change, clicks }
}
