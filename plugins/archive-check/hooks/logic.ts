// $ を使わない判定。register.tsx が集めた材料から理由を組み立てる（テストはここを直接呼ぶ）
import type { FollowUp, Reason, ReasonAction, Verdict } from '../types'
import type { Messages } from './messages'

export type ToolUseLite = { tool: string; input: Record<string, unknown>; text?: string; result?: unknown; isError?: true }
export type MessageLite = { role: 'user' | 'assistant'; text: string; toolUses: readonly ToolUseLite[] }

export const FOLLOWUP_TOOL = 'mcp__archive-check__followup'

const UPDATE_PLAN = 'mcp__ccd_turn__update_plan'
const WRAP_UP = 'mcp__ccd_turn__wrap_up'
const START_SESSION = 'mcp__ccd_session__start_session'

type Step = { content: string; status: string }

// タスク一覧（update_plan）を頭から再生して、残りの手順を数える。wrap_up は進行中の手順を済ませる
export function replayPlan(messages: readonly MessageLite[]): { left: number; next: string | null } {
  let steps: Step[] = []
  for (const m of messages) {
    for (const u of m.toolUses) {
      if (u.tool === UPDATE_PLAN) {
        const input = u.input
        if (Array.isArray(input.items)) {
          steps = input.items.map(item => {
            const i = (typeof item === 'object' && item !== null ? item : {}) as { content?: unknown; status?: unknown }
            return { content: String(i.content ?? ''), status: String(i.status ?? 'pending') }
          })
        }
        if (Array.isArray(input.done)) {
          for (const n of input.done) {
            const step = typeof n === 'number' ? steps[n - 1] : undefined
            if (step) step.status = 'completed'
          }
        }
        if (input.advance === true) {
          const current = steps.find(s => s.status === 'in_progress')
          if (current) current.status = 'completed'
          const pending = steps.find(s => s.status === 'pending')
          if (pending) pending.status = 'in_progress'
        }
        const start = typeof input.start === 'number' ? steps[input.start - 1] : undefined
        if (start) start.status = 'in_progress'
      } else if (u.tool === WRAP_UP) {
        for (const s of steps) if (s.status === 'in_progress') s.status = 'completed'
      }
    }
  }
  const left = steps.filter(s => s.status !== 'completed')
  return { left: left.length, next: left[0]?.content ?? null }
}

// wrap_up のボタンのうち、アプリの操作（commit など）は mod から押せないので、同じことを Claude に頼む
function wrapActions(input: Record<string, unknown>, m: Messages): ReasonAction[] {
  const actions: ReasonAction[] = []
  for (const raw of Array.isArray(input.actions) ? input.actions : []) {
    const a = (typeof raw === 'object' && raw !== null ? raw : {}) as { label?: unknown; message?: unknown; action?: unknown }
    if (typeof a.action === 'string') {
      const app = m.appActions[a.action]
      if (app) actions.push(app)
      continue
    }
    const label = typeof a.label === 'string' ? a.label.trim() : ''
    const message = typeof a.message === 'string' && a.message.trim() !== '' ? a.message.trim() : label
    if (label !== '') actions.push({ label, prompt: message })
  }
  return actions
}

export type PendingAsk = { text: string; actions: ReasonAction[] }

// 本人の返事を待っているもの: 最後の wrap_up の ask（そのあと本人も Claude も何も書いていない）・
// 答えを待っている AskUserQuestion・「新しいセッションか、ここでやるか」の offer
export function pendingAsks(messages: readonly MessageLite[], m: Messages): PendingAsk[] {
  const asks: PendingAsk[] = []
  let lastWrap: { index: number; ask: string; actions: ReasonAction[] } | null = null
  messages.forEach((msg, index) => {
    for (const u of msg.toolUses) {
      if (u.tool === WRAP_UP) {
        lastWrap = { index, ask: typeof u.input.ask === 'string' ? u.input.ask.trim() : '', actions: wrapActions(u.input, m) }
      } else if (u.tool === 'AskUserQuestion' && u.text === undefined) {
        asks.push({ text: m.askQuestion, actions: [] })
      } else if (u.tool === START_SESSION && u.input.initiation === 'offer' && u.text === undefined) {
        asks.push({ text: m.askOffer(typeof u.input.title === 'string' ? u.input.title : ''), actions: [] })
      }
    }
  })
  const wrap = lastWrap as { index: number; ask: string; actions: ReasonAction[] } | null
  if (wrap !== null && wrap.ask !== '') {
    const isAnswered = messages
      .slice(wrap.index + 1)
      .some(msg => msg.role === 'assistant' || msg.text.trim() !== '')
    if (!isAnswered) asks.unshift({ text: wrap.ask, actions: wrap.actions })
  }
  return asks
}

export function askReasons(asks: readonly PendingAsk[]): Reason[] {
  return asks.map(a => ({
    level: 'caution',
    kind: 'ask',
    text: a.text,
    ...(a.actions.length > 0 ? { actions: a.actions } : {}),
  }))
}

// 終わった背景タスクの id: <task-notification> の status と、TaskStop で止めたもの
const RUNNING_STATUSES = new Set(['running', 'started', 'pending', 'event'])

// 知らせの本文から、終わったと書かれた背景タスクの id を拾う
export function endedInNotification(text: string): string[] {
  if (!text.includes('<task-notification>')) return []
  const ids: string[] = []
  for (const block of text.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
    const body = block[1] ?? ''
    const id = /<task-id>([^<]+)<\/task-id>/.exec(body)?.[1]?.trim()
    const status = /<status>([^<]+)<\/status>/.exec(body)?.[1]?.trim().toLowerCase()
    if (id && status && !RUNNING_STATUSES.has(status)) ids.push(id)
  }
  return ids
}

// 会話の行に残るのは、idle のときに届いた知らせだけ（ターン中に届いたものは添付になり、行に出ない）
export function endedTaskIds(messages: readonly MessageLite[]): Set<string> {
  const ended = new Set<string>()
  for (const m of messages) {
    if (m.role === 'user') for (const id of endedInNotification(m.text)) ended.add(id)
    for (const u of m.toolUses) {
      if (u.tool === 'TaskStop') {
        const id = u.input.task_id ?? u.input.shell_id
        if (typeof id === 'string') ended.add(id)
      }
    }
  }
  return ended
}

// Desktop の記録（<host session id>.json）のうち、判定に使う欄
export type SessionRecord = {
  backgroundTaskSuggestions?: { id?: unknown; title?: unknown; expiresAt?: unknown }[]
  prs?: { prNumber?: unknown; repo?: unknown; state?: unknown }[]
}

export type RecordPr = { number: number; repo: string; state: string }

export function recordPrs(record: SessionRecord): RecordPr[] {
  const prs: RecordPr[] = []
  for (const pr of record.prs ?? []) {
    if (typeof pr.prNumber === 'number' && typeof pr.repo === 'string') {
      prs.push({ number: pr.prNumber, repo: pr.repo, state: typeof pr.state === 'string' ? pr.state : '' })
    }
  }
  return prs
}

export function prHref(repo: string, number: number): string {
  return `https://github.com/${repo}/pull/${number}`
}

// 未起動の提案カード。期限（expiresAt）を過ぎたカードはもう起動できないので数えない
export function cardReasons(record: SessionRecord, m: Messages, now: number): Reason[] {
  const live = (record.backgroundTaskSuggestions ?? []).filter(card => typeof card.expiresAt !== 'number' || card.expiresAt > now)
  return live.map(card => {
    const id = typeof card.id === 'string' ? card.id : ''
    const title = typeof card.title === 'string' ? card.title : id
    return {
      level: 'blocked',
      kind: 'card',
      text: m.card(title),
      actions: [{ label: m.launchLabel, prompt: m.launchPrompt(title, id) }],
    }
  })
}

// gh pr view --json state,headRefOid,statusCheckRollup の応答
export type PrStatus = { state: string; headRefOid: string; isCiPending: boolean }

export function parsePrStatus(stdout: string): PrStatus | null {
  let body: unknown
  try {
    body = JSON.parse(stdout)
  } catch {
    return null
  }
  if (typeof body !== 'object' || body === null) return null
  const v = body as { state?: unknown; headRefOid?: unknown; statusCheckRollup?: unknown }
  const checks = Array.isArray(v.statusCheckRollup) ? v.statusCheckRollup : []
  const isCiPending = checks.some(c => {
    const check = (typeof c === 'object' && c !== null ? c : {}) as { status?: unknown; state?: unknown; __typename?: unknown }
    if (check.__typename === 'StatusContext' || (check.status === undefined && check.state !== undefined)) {
      return check.state === 'PENDING' || check.state === 'EXPECTED'
    }
    return typeof check.status === 'string' && check.status !== 'COMPLETED'
  })
  return {
    state: typeof v.state === 'string' ? v.state : '',
    headRefOid: typeof v.headRefOid === 'string' ? v.headRefOid : '',
    isCiPending,
  }
}

export function followupReasons(followups: readonly FollowUp[], m: Messages): Reason[] {
  return followups.map(f => ({
    level: 'caution',
    kind: 'followup',
    text: m.followup(f.what, f.when),
    ...(f.how ? { note: f.how } : {}),
    followupId: f.id,
    actions: [{ label: m.scheduleLabel, prompt: m.schedulePrompt(f, FOLLOWUP_TOOL) }],
  }))
}

// このセッションで公開した Artifact。Artifact ツールの公開（action 無し / publish）か、claude-artifacts の MCP の道具の結果から拾う
export type PublishedArtifact = { id: string; url: string; title: string }

const ARTIFACT_URL = /https:\/\/claude\.ai\/(?:code\/)?artifact\/([A-Za-z0-9-]+)/

function artifactIdOf(url: string): string | null {
  return ARTIFACT_URL.exec(url)?.[1] ?? null
}

// Claude Code 2.1.355 の頃から、Artifact は組み込みの Artifact ツールではなく、この MCP サーバーの道具で作る
const ARTIFACTS_MCP = 'mcp__claude-artifacts__'
// 新しく作るときだけ slug を渡さない道具（渡したら、前からある Artifact の更新）
const MCP_PUBLISH = ['publish_files', 'publish_version']

// MCP の結果は text の並びで、1 つ目が slug・url・title を持つ JSON（後ろに Claude への注意書きが続く）
function mcpArtifactOf(u: ToolUseLite): (PublishedArtifact & { slug: string }) | null {
  const blocks = Array.isArray(u.result) ? u.result.map(b => (typeof b === 'object' && b !== null ? (b as { text?: unknown }).text : undefined)) : []
  for (const text of [...blocks, u.text]) {
    if (typeof text !== 'string') continue
    let body: { slug?: unknown; url?: unknown; title?: unknown } | null = null
    try {
      const parsed: unknown = JSON.parse(text)
      if (typeof parsed === 'object' && parsed !== null) body = parsed
    } catch {
      // JSON の後ろに注意書きが続いた本文。下で URL だけ拾う
    }
    const url = typeof body?.url === 'string' ? body.url : ARTIFACT_URL.exec(text)?.[0]
    const id = url === undefined ? null : artifactIdOf(url)
    if (url === undefined || id === null) continue
    const slug = typeof body?.slug === 'string' ? body.slug : (/"slug\\?":\s*\\?"([\w-]+)/.exec(text)?.[1] ?? '')
    const title = typeof body?.title === 'string' ? body.title : typeof u.input.title === 'string' ? u.input.title : ''
    return { id, url, title, slug }
  }
  return null
}

export function publishedArtifacts(messages: readonly MessageLite[]): PublishedArtifact[] {
  const found = new Map<string, PublishedArtifact>()
  const deleted = new Set<string>()
  // MCP の道具は URL の id ではなく slug で名指しして消すので、作ったときの対応を覚えておく
  const idBySlug = new Map<string, string>()
  for (const msg of messages) {
    for (const u of msg.toolUses) {
      if (u.tool.startsWith(ARTIFACTS_MCP)) {
        const name = u.tool.slice(ARTIFACTS_MCP.length)
        if (u.isError === true || u.text === undefined) continue
        if (name === 'delete_artifact') {
          const id = typeof u.input.slug === 'string' ? idBySlug.get(u.input.slug) : undefined
          if (id !== undefined) deleted.add(id)
        } else if (name === 'create_from_type' || (MCP_PUBLISH.includes(name) && u.input.slug === undefined)) {
          // create_from_type の slug は型のもので、作った Artifact のものではない
          const made = mcpArtifactOf(u)
          if (made === null) continue
          if (made.slug !== '') idBySlug.set(made.slug, made.id)
          found.set(made.id, { id: made.id, url: made.url, title: made.title })
        }
        continue
      }
      if (u.tool !== 'Artifact' || u.isError === true) continue
      const action = u.input.action ?? 'publish'
      if (action === 'delete') {
        // 資産（asset）だけを消した呼び出しは Artifact そのものを消さない
        const id = typeof u.input.url === 'string' && u.input.path === undefined ? artifactIdOf(u.input.url) : null
        if (id !== null && u.text !== undefined) deleted.add(id)
        continue
      }
      // 資産の上げ下ろしと、前の会話の Artifact の更新（url を渡した公開）は、このセッションで作ったものではない
      if (action !== 'publish' || u.input.asset === true || u.input.url !== undefined) continue
      // 結果の記録（url・title）を先に見て、無ければ本文の「Published … at https://claude.ai/artifact/…」から拾う
      const result = (typeof u.result === 'object' && u.result !== null ? u.result : {}) as { url?: unknown; title?: unknown }
      const url = typeof result.url === 'string' && artifactIdOf(result.url) !== null ? result.url : ARTIFACT_URL.exec(u.text ?? '')?.[0]
      const id = url === undefined ? null : artifactIdOf(url)
      if (url === undefined || id === null) continue
      const title = typeof result.title === 'string' ? result.title : typeof u.input.title === 'string' ? u.input.title : ''
      found.set(id, { id, url, title: title || found.get(id)?.title || '' })
    }
  }
  return [...found.values()].filter(a => !deleted.has(a.id))
}

export function artifactReasons(artifacts: readonly PublishedArtifact[], handled: readonly string[], m: Messages): Reason[] {
  const left = artifacts.filter(a => !handled.includes(a.id))
  if (left.length === 0) return []
  return [
    {
      level: 'caution',
      kind: 'artifact',
      text: m.artifacts(left.length),
      note: m.artifactTitles(left.map(a => a.title || a.id)),
      ...(left.length === 1 ? { href: left[0]?.url } : {}),
      artifactIds: left.map(a => a.id),
      actions: [{ label: m.sweepLabel, prompt: m.sweepPrompt(left) }],
    },
  ]
}

export function isFollowUp(value: unknown): value is FollowUp {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Partial<FollowUp>
  return typeof v.id === 'string' && typeof v.what === 'string'
}

export const FOLLOWUP_PREFIX = 'followups:'
export const ARTIFACT_PREFIX = 'artifacts:'

// 設定のパスの頭の ~ をホームに置き換える
export function expandHome(path: string, home: string): string {
  if (path === '~') return home
  if (path.startsWith('~/') || path.startsWith('~\\')) return `${home}${path.slice(1)}`
  return path
}

export function verdictOf(reasons: readonly Reason[]): Verdict {
  if (reasons.some(r => r.level === 'blocked')) return 'blocked'
  return reasons.length > 0 ? 'caution' : 'ok'
}

// 作を先に、注は後続・承認待ち・その他の順に並べる
const ORDER: Record<Reason['kind'], number> = {
  dirty: 0,
  unpushed: 1,
  card: 2,
  task: 3,
  followup: 4,
  artifact: 5,
  ci: 6,
  ask: 7,
  plan: 8,
  pr: 9,
  unread: 10,
}

export function sortReasons(reasons: readonly Reason[]): Reason[] {
  return [...reasons].sort((a, b) => {
    if (a.level !== b.level) return a.level === 'blocked' ? -1 : 1
    return ORDER[a.kind] - ORDER[b.kind]
  })
}
