import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import App from './App'
import { BeginHuntDialog } from './ui/BeginHuntDialog'
import { EndHuntDialog } from './ui/GameDialogs'
import { currentClockDialog } from './ui/JudgeApp'
import { ITEM_TYPE, STATUS, type SubmissionWithRefs } from './types'
import { useHunt, type HuntClockState } from './use-hunt'

vi.mock('./use-hunt', async importOriginal => ({
  ...await importOriginal<typeof import('./use-hunt')>(),
  useHunt: vi.fn(),
}))

const action = async () => null
const shared = {
  auth: { async join() {}, async judgeLogin() {}, leave: action },
  notifications: { error: '', setError() {} },
}
const clock: HuntClockState = {
  ready: true, error: '', strategyMinutes: 5, activeMinutes: 120, graceMinutes: 5,
  started: false, phase: 'waiting', open: false, paused: false, progressRemaining: 0,
  timeLabel: '', background: null, text: null,
}
const items = [{ item_id: 'leaf', item_name: 'Leaf', item_type: ITEM_TYPE.any, item_points: 2, sort_by: 1 }]
const submission: SubmissionWithRefs = {
  submission_id: 'sub', revision: '1', fk_team_id: 'red', fk_item_id: 'leaf', fk_player_id: 'ada',
  kind: 'checkoff', media_path: null, submission_status: STATUS.submitted, rejection_reason: null, fk_last_judge_id: null,
  created_at: '2026-12-20T00:00:00Z', last_modified: null, teams: null, players: null,
}

it('opens Hunt with player navigation and a read-only clock', () => {
  vi.mocked(useHunt).mockReturnValue({
    ...shared, screen: 'app',
    session: {
      role: 'player', items, clock: { ...running, phase: 'grace', open: false, background: 'blue', timeLabel: '04:16' },
      player: {
        player_id: 'ada', player_name: 'Ada', fk_team_id: 'red',
        teams: { team_id: 'red', team_name: 'Red' },
      },
      submissions: {
        rows: [submission], busy: {}, uploadPhoto: action, uploadVideo: action, checkOff: action, remove: action,
      },
    },
  })
  const html = renderToStaticMarkup(<App />)
  expect(html).toContain('Ada · Team Red')
  expect(html).toMatch(/>Logout<\/button><button[^>]*>Rules<\/button>/)
  expect(html).toMatch(/<nav><button class="on">Hunt<.*>Gallery<.*>Scores<\/button><\/nav>/)
  expect(html).toContain('Leaf: Checked off')
  expect(html).not.toContain('>Receive<')
  expect(html).toMatch(/role="timer".*>04:16<.*class="hunt-progress".*color:blue.*<\/header>/)
  expect(html).not.toMatch(/(Begin|Pause|Resume|End) hunt/)
  expect(html).not.toContain('>Approve<')
  expect(html).not.toMatch(/Awaiting review|Favorite|Show highlights/)
})

const startedAt = '2026-12-20T00:00:00.123456Z'

function judgeClock(state: HuntClockState) {
  return {
    state, startedAt: state.started ? startedAt : null,
    start: action, pause: action, resume: action, end: action,
  }
}

function renderJudge(state: HuntClockState) {
  vi.mocked(useHunt).mockReturnValue({
    ...shared, screen: 'app',
    session: {
      role: 'judge', judgeId: 'judge', teams: [{ team_id: 'red', team_name: 'Red' }],
      items: [...items, { ...items[0], item_id: 'coin', item_name: 'Coin', item_type: ITEM_TYPE.irl }],
      clock: judgeClock(state),
      submissions: {
        rows: [
          { ...submission, kind: 'photo', media_path: 'red/leaf.jpg' },
          { ...submission, submission_id: 'found', fk_item_id: 'coin' },
        ],
        reviewing: false, review: action,
      },
    },
  })
  return renderToStaticMarkup(<App />)
}

it('opens All in the judge Gallery with rejection available even while submissions are closed', () => {
  const html = renderJudge(clock)
  expect(html).toContain('Judge view')
  expect(html).toMatch(/>Logout<\/button><button[^>]*>Rules<\/button>/)
  expect(html).toContain('<nav><button class="on">Gallery</button><button class="">Scores</button></nav>')
  expect(html).not.toContain('Strategic Planning:')
  expect(html).toContain('aria-pressed="true">All<')
  expect(html).toMatch(/<select aria-label="Team".*value="red">Red<.*<select aria-label="Submission type"/)
  expect(html).toContain('aria-label="Favorite photo for Leaf"')
  expect(html).toContain('>Coin<')
  expect(html).not.toMatch(/>Hunt<|Receive|Approve|Awaiting|Undo rejection/)
  expect(html.match(/>Accepted</g)).toHaveLength(2)
  expect(html.match(/>Reject</g)).toHaveLength(2)
  expect(html.match(/<button [^>]*disabled[^>]*>Reject</g)).toHaveLength(1)
})

const running: HuntClockState = {
  ...clock, started: true, phase: 'active', open: true, timeLabel: '1:24:16',
  progressRemaining: 0.7, background: 'green',
}

it('shows the countdown and bar without judge controls on join', () => {
  vi.mocked(useHunt).mockReturnValue({ ...shared, screen: 'join', session: null, clock: running })
  const html = renderToStaticMarkup(<App />)
  expect(html).toMatch(/role="timer".*>1:24:16<.*class="hunt-progress"/)
  expect(html).not.toMatch(/Pause hunt|End hunt|Begin hunt/)
})

it.each(['strategy', 'active', 'grace'] as const)('replaces Begin hunt with End hunt during %s, including pauses', phase => {
  const state = { ...running, phase, open: phase === 'active' }
  const html = renderJudge(state)
  expect(html).toMatch(/role="timer".*>1:24:16<.*aria-label="Pause hunt".*title="End hunt">End hunt<.*class="hunt-progress".*<\/header>/)
  expect(html).not.toContain('Begin hunt')

  const paused = renderJudge({ ...state, paused: true, open: false })
  expect(paused).toMatch(/>Paused<.*>1:24:16<.*aria-label="Resume hunt".*title="End hunt">End hunt</)
  expect(paused).not.toContain('Begin hunt')
  expect(paused).toContain('width:70%;color:green')
})

it('discards an open timing dialog when another judge starts the hunt', () => {
  const editing = currentClockDialog({ kind: 'timing', startedAt: null }, { state: clock, startedAt: null })
  expect(editing).toEqual({ kind: 'timing', startedAt: null })
  const afterStart = currentClockDialog(editing, { state: running, startedAt })
  expect(afterStart).toBeNull()
  expect(currentClockDialog(afterStart, { state: { ...running, phase: 'closed' }, startedAt })).toBeNull()
})

it('keeps timing open when the expired clock clears but closes it for a different hunt', () => {
  const editing = { kind: 'timing', startedAt } as const
  const finished = { ...running, phase: 'closed', open: false } as const
  expect(currentClockDialog(editing, { state: finished, startedAt })).toBe(editing)
  expect(currentClockDialog(editing, { state: running, startedAt: '2026-12-20T00:00:00.123457Z' })).toBeNull()
  expect(currentClockDialog(editing, { state: finished, startedAt: '2026-12-20T00:00:00.123457Z' })).toBeNull()
  expect(currentClockDialog(editing, { state: clock, startedAt: null })).toBe(editing)
})

it('keeps confirmation through pauses but drops it on expiry, End hunt or a different run', () => {
  const dialog = { kind: 'end', startedAt } as const
  expect(currentClockDialog(dialog, { state: { ...running, paused: true }, startedAt })).toBe(dialog)
  expect(currentClockDialog(dialog, { state: { ...running, phase: 'closed' }, startedAt })).toBeNull()
  expect(currentClockDialog(dialog, { state: clock, startedAt: null })).toBeNull()
  expect(currentClockDialog(dialog, { state: running, startedAt: '2026-12-20T00:00:00.123457Z' })).toBeNull()
})

it('explains the consequences of ending the hunt and offers Cancel first', () => {
  const html = renderToStaticMarkup(<EndHuntDialog startedAt={startedAt} end={action} onClose={vi.fn()} />)
  expect(html).toContain('Are you sure you want to end the hunt?')
  expect(html).toContain('final handoff, ends immediately for everyone')
  expect(html).toContain('Players can’t submit anything else')
  expect(html).toContain('Existing submissions and scores are preserved')
  expect(html).toMatch(/class="confirm-actions"><button[^>]*>Cancel<\/button><button[^>]*class="danger">End hunt</)
})

it.each([
  ['before play or after End hunt', clock],
  ['after the clock expires', { ...running, phase: 'closed', open: false, timeLabel: '00:00' }],
] as const)('shows only Begin hunt in the judge clock %s', (_, state) => {
  const html = renderJudge(state)
  expect(html).toMatch(/class="judge-clock"><button[^>]*aria-haspopup="dialog">Begin hunt<\/button><\/div>/)
  expect(html).not.toMatch(/Ready|Finished|hunt-progress|role="timer"|role="dialog"/)
})

it('prefills all three periods and waits for Start before starting the hunt', () => {
  const start = vi.fn(action)
  const configured = { ...judgeClock({ ...clock, strategyMinutes: 7, activeMinutes: 83, graceMinutes: 12 }), start }
  const timing = renderToStaticMarkup(<BeginHuntDialog clock={configured} onClose={vi.fn()} />)
  expect(start).not.toHaveBeenCalled()
  expect(timing).toMatch(/Strategic Planning<input[^>]*value="7"/)
  expect(timing).toMatch(/Active Hunt<input[^>]*value="83"/)
  expect(timing).toMatch(/Final Submissions<input[^>]*value="12"/)
  expect(timing.match(/<button /g)).toHaveLength(2)
  expect(timing).toMatch(/>Cancel<\/button><button[^>]*>Start<\/button>/)
  expect(timing).not.toMatch(/disabled|Save|Reset clock/)
})

it('shows a clock load error in place of judge controls', () => {
  const html = renderJudge({ ...clock, ready: false, error: 'Clock unavailable' })
  expect(html).toMatch(/Clock unavailable.*<\/header>/)
  expect(html).not.toMatch(/Begin hunt|End hunt/)
})

it('offers Leave instead of login or navigation for a conflicting session', () => {
  vi.mocked(useHunt).mockReturnValue({ ...shared, screen: 'conflict', session: null, clock })
  const html = renderToStaticMarkup(<App />)
  expect(html).toContain('both a team member and a judge')
  expect(html).toContain('>Leave<')
  expect(html).not.toContain('<nav>')
  expect(html).not.toContain('<input')
})
