import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionRateLimit } from 'claude-code'

import type { Reading, UsageSnapshot, UsageWindow, WindowGroup, WindowKind } from '../types'

// 0.5 までは context を持つ別の形だった。開いているセッションで mod が新しくなったとき、古い形の値を読まない
const snapshot = atom({ plugin: 'usage-bars', key: 'snapshot' } as const, null, { shape: 'windows-2' })
// 押して詳細を開いているバー。閉じていれば null
const detail = atom({ plugin: 'usage-bars', key: 'detail' } as const, null, { shape: 'windows-2' })

// 枠の最後の値。マシンの中の全セッションで共有し、開いた直後の表示と、別のセッションへの受け渡しに使う。
// 5h / 7d は応答のたびに届くが、Fable は使用量 API でしか読めず、新しさが揃わないので分けて記録する
const GROUPS: readonly WindowGroup[] = ['common', 'fable']
const STORED: Record<WindowGroup, string> = { common: 'windows', fable: 'fable' }
// 使用量 API を読みに行った時刻。全セッションが同じ時に読みに行かないよう、先に書いておく
const FETCH_CLAIM = 'fetchClaim'

// /usage が読むのと同じ口。応答を待たずに読める
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
// 手元の値がこれより古ければ使用量 API を読み直す。詳細を開いたときはもっと短く
const REFRESH_MS = 5 * 60_000
const DETAIL_REFRESH_MS = 60_000
const CLAIM_MS = 60_000
// 帯がこの間描かれていなければ、見られていないとみて API は読みに行かない（別のセッションの値は取り込む）
const VISIBLE_MS = 2 * 60_000

const WINDOWS: readonly { kind: WindowKind; group: WindowGroup; label: string; title: string }[] = [
  { kind: 'five_hour', group: 'common', label: '5h', title: '5 時間の利用枠' },
  { kind: 'seven_day', group: 'common', label: '7d', title: '7 日の利用枠' },
  { kind: 'fable', group: 'fable', label: 'Fable', title: 'Fable の利用枠' },
]

const NO_READING: Reading = { windows: [], readAt: null, isCarriedOver: false }

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土']

// SVG は画像として描かれ、アプリのテーマに追従しない。Desktop のダークテーマに合わせた色
const TRACK = '#2C2C2A'
const LABEL = '#B4B2A9'
const MUTED = '#888780'
const TONES = {
  low: { fill: '#1D9E75', text: '#5DCAA5' },
  mid: { fill: '#BA7517', text: '#EF9F27' },
  high: { fill: '#E24B4A', text: '#F09595' },
  none: { fill: MUTED, text: MUTED },
} as const
const FONT = "'Segoe UI', 'Yu Gothic UI', 'Hiragino Sans', system-ui, sans-serif"
// 帯の上下の余白（11px / 10px）は Desktop の枠のもので、mod からは変えられない（負の margin は
// 検査を通るが Desktop では無視された）。縦幅はバーの高さで決まる。
// compact（既定）はバー 19px で帯が 40px になり、Desktop 自身の「週間使用量の上限」の枠と同じ高さになる
type Size = { height: number; fontSize: number; detailFontSize: number; baseline: number; detailDx: number }

const SIZES: Record<'compact' | 'regular', Size> = {
  compact: { height: 19, fontSize: 11, detailFontSize: 11, baseline: 13, detailDx: 44 },
  regular: { height: 26, fontSize: 12, detailFontSize: 11, baseline: 17, detailDx: 48 },
}

type Meter = {
  kind: WindowKind
  label: string
  percent: number | null
  // バーの右寄りに小さく出す補足（残り時間）。無ければ空
  detail: string
  // 読み上げ用の全文。削った情報（リセット時刻）はここに残す
  alt: string
  // 前のセッションから持ち越した値。今の値と見分けられるよう色を落とす
  isCarriedOver: boolean
}

type StoredWindows = { windows: UsageWindow[]; readAt: number }

function toWindows(limits: SessionRateLimit[]): UsageWindow[] {
  return limits.map(({ kind, percentUsed, resetsAt }) =>
    resetsAt === undefined ? { kind, percentUsed } : { kind, percentUsed, resetsAt },
  )
}

function isStoredWindows(value: unknown): value is StoredWindows {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Partial<StoredWindows>
  return Array.isArray(v.windows) && typeof v.readAt === 'number'
}

// 今の値として扱える記録か。古ければ、開いた時点の値として灰色で出すだけにする
function isCurrent(stored: StoredWindows, now: number): boolean {
  return now - stored.readAt < REFRESH_MS
}

// hit.ts が知らせてきた、押されたバー
function windowKindOf(data: unknown): WindowKind | null {
  if (typeof data !== 'object' || data === null) return null
  const kind = (data as { kind?: unknown }).kind
  return WINDOWS.find(w => w.kind === kind)?.kind ?? null
}

// 使用量 API の 1 つの枠。used は 0〜100 の使用率、resetsAt は ISO 8601
// （小数秒が 6 桁で来るので 3 桁に詰めてから読む）。使用率が無ければ空
function toWindow(kind: WindowKind, used: unknown, resetsAt: unknown): UsageWindow[] {
  if (typeof used !== 'number') return []
  const percentUsed = Math.round(used * 10) / 10
  const at = typeof resetsAt === 'string' ? Date.parse(resetsAt.replace(/(\.\d{3})\d+/, '$1')) : NaN
  return [Number.isNaN(at) ? { kind, percentUsed } : { kind, percentUsed, resetsAt: new Date(at).toISOString() }]
}

type UsageBody = {
  five_hour?: { utilization?: unknown; resets_at?: unknown } | null
  seven_day?: { utilization?: unknown; resets_at?: unknown } | null
  limits?: unknown
}
type LimitRow = {
  kind?: unknown
  percent?: unknown
  resets_at?: unknown
  scope?: { model?: { display_name?: unknown } | null } | null
} | null

// 使用量 API の応答から枠を取り出す。形が違えば undefined。
// モデルごとの枠は limits の weekly_scoped の行で来て、どのモデルの行かは表示名でしか分からない
function parseUsage(text: string): Record<WindowGroup, UsageWindow[]> | undefined {
  let body: UsageBody | null
  try {
    body = JSON.parse(text) as UsageBody | null
  } catch {
    return undefined
  }
  if (typeof body !== 'object' || body === null) return undefined

  const rows: LimitRow[] = Array.isArray(body.limits) ? body.limits : []
  const fableRow = rows.find(
    row => row?.kind === 'weekly_scoped' && /fable/i.test(String(row.scope?.model?.display_name ?? '')),
  )
  const common = [
    ...toWindow('five_hour', body.five_hour?.utilization, body.five_hour?.resets_at),
    ...toWindow('seven_day', body.seven_day?.utilization, body.seven_day?.resets_at),
  ]
  const fable = toWindow('fable', fableRow?.percent, fableRow?.resets_at)
  return common.length + fable.length > 0 ? { common, fable } : undefined
}

// 読めなければ undefined（今の値を残す）。資格情報は host が持ったままで、mod には渡らない
async function fetchUsage($: EngineInterface): Promise<Record<WindowGroup, UsageWindow[]> | undefined> {
  try {
    const auth = await $.session.authorize()
    if (auth === null || auth.kind !== 'bearer') return undefined
    const response = await $.http.fetch(USAGE_URL, {
      auth: auth.handle,
      headers: { 'anthropic-beta': 'oauth-2025-04-20' },
    })
    return response.ok ? parseUsage(response.text) : undefined
  } catch {
    return undefined
  }
}

// 今の値より新しい読みだけを取り込む
async function adopt($: EngineInterface, group: WindowGroup, stored: StoredWindows): Promise<void> {
  await update($, snapshot, prev => {
    if (prev === null) return prev
    const { readAt } = prev[group]
    if (readAt !== null && readAt >= stored.readAt) return prev
    return { ...prev, [group]: { windows: stored.windows, readAt: stored.readAt, isCarriedOver: false } }
  })
}

function roundToMinute(ms: number): number {
  return Math.round(ms / 60_000) * 60_000
}

function formatRemaining(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  const d = Math.floor(minutes / 1440)
  const h = Math.floor((minutes % 1440) / 60)
  const m = minutes % 60
  if (d > 0) return `${d}d${h}h`
  if (h > 0) return `${h}h${m}m`
  return `${m}m`
}

function hhmm(at: Date): string {
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
}

function formatClock(at: Date, now: Date): string {
  if (at.toDateString() === now.toDateString()) return hhmm(at)
  return `${at.getMonth() + 1}/${at.getDate()} ${hhmm(at)}`
}

// 詳細に出すリセットの日時。今日なら「今日 20:30」、それ以外は「10月18日（日）12:00」
function formatResetAt(at: Date, now: Date): string {
  if (at.toDateString() === now.toDateString()) return `今日 ${hhmm(at)}`
  return `${at.getMonth() + 1}月${at.getDate()}日（${WEEKDAYS[at.getDay()]}）${hhmm(at)}`
}

function percentText(percent: number | null): string {
  return percent === null ? '--' : `${Math.round(percent)}%`
}

// 出すバー。Ultra には 5 時間の枠が無く、7d だけが届くので、そのときは 5h を出さない。契約プランの名前は
// mod から読めない。まだ何も読めていない間は無いとは言えないので、5h も -- で出す
function shownWindows(snap: UsageSnapshot) {
  const has = (kind: WindowKind) => snap.common.windows.some(w => w.kind === kind)
  const hasNoFiveHour = has('seven_day') && !has('five_hour')
  return WINDOWS.filter(({ kind }) => !(kind === 'five_hour' && hasNoFiveHour))
}

function windowMeter(snap: UsageSnapshot, { kind, group, label }: (typeof WINDOWS)[number], now: number): Meter {
  const { windows, isCarriedOver } = snap[group]
  const win = windows.find(w => w.kind === kind)
  if (win === undefined) {
    return { kind, label, percent: null, detail: '', alt: `${label} まだ値がない`, isCarriedOver: false }
  }

  const suffix = isCarriedOver ? '・前回のセッションの値' : ''
  if (win.resetsAt === undefined) {
    return { kind, label, percent: win.percentUsed, detail: '', alt: `${label} ${percentText(win.percentUsed)}${suffix}`, isCarriedOver }
  }

  // 使用量 API は 04:59:59.9 のような時刻で返すので、分に丸める
  const resetsAt = roundToMinute(Date.parse(win.resetsAt))
  // 持ち越した値の窓がもう切り替わっていれば、使用率は 0 から数え直しになっている
  if (resetsAt <= now) {
    return { kind, label, percent: 0, detail: '', alt: `${label} 0%（リセット済み）`, isCarriedOver }
  }

  const remaining = formatRemaining(resetsAt - now)
  const clock = formatClock(new Date(resetsAt), new Date(now))
  return {
    kind,
    label,
    percent: win.percentUsed,
    detail: remaining,
    alt: `${label} ${percentText(win.percentUsed)}（あと ${remaining}・${clock} にリセット${suffix}）`,
    isCarriedOver,
  }
}

// 詳細の 1 行（枠の名前の後ろに続ける部分）。リセットの日時と、前回のセッションの値ならその旨
function windowLine(snap: UsageSnapshot, { kind, group }: (typeof WINDOWS)[number], now: number): string {
  const { windows, isCarriedOver } = snap[group]
  const win = windows.find(w => w.kind === kind)
  if (win === undefined) return 'まだ値がない'
  const suffix = isCarriedOver ? '（前回のセッションの値）' : ''
  if (win.resetsAt === undefined) return suffix
  const at = roundToMinute(Date.parse(win.resetsAt))
  if (at <= now) return `リセット済み${suffix}`
  return `${formatResetAt(new Date(at), new Date(now))} にリセット${suffix}`
}

function toneOf(meter: Meter) {
  // 前のセッションから持ち越した値は、今の値と見分けられるよう色を落とす
  if (meter.percent === null || meter.isCarriedOver) return TONES.none
  // 表示する数字（四捨五入）で判定する。79.6 を「80%」と出しながら黄にしない
  const shown = Math.round(meter.percent)
  if (shown >= 80) return TONES.high
  if (shown >= 50) return TONES.mid
  return TONES.low
}

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

type TextColors = { label: string; detail: string; percent: string }

function textLayer(meter: Meter, size: Size, colors: TextColors, attributes = ''): string {
  const detail = meter.detail
    ? `<text x="100%" dx="-${size.detailDx}" y="${size.baseline}" font-size="${size.detailFontSize}" fill="${colors.detail}" text-anchor="end">${escapeXml(meter.detail)}</text>`
    : ''
  return [
    `<g font-family="${FONT}" font-size="${size.fontSize}"${attributes}>`,
    `<text x="10" y="${size.baseline}" fill="${colors.label}">${escapeXml(meter.label)}</text>`,
    detail,
    `<text x="100%" dx="-10" y="${size.baseline}" font-weight="600" fill="${colors.percent}" text-anchor="end">${percentText(meter.percent)}</text>`,
    `</g>`,
  ].join('')
}

// 薄い色の塗り＋到達点に 2px の縦線。幅はすべて % で書き、枠の幅に合わせて伸び縮みさせる。
// 詳細を開いているバーは縁取りで示す
function meterSvg(meter: Meter, size: Size, isSelected: boolean): string {
  const tone = toneOf(meter)
  const width = meter.percent === null ? 0 : Math.min(100, Math.max(0, Math.round(meter.percent)))
  const h = size.height
  // 縦線が文字を横切らないよう、文字の形（太らせたもの）だけ線をくり抜く
  const knockout = textLayer(
    meter,
    size,
    { label: 'black', detail: 'black', percent: 'black' },
    ' stroke="black" stroke-width="5" stroke-linejoin="round"',
  )
  const edge =
    width > 0
      ? `<g mask="url(#k)"><rect x="${width}%" width="2" height="${h}" transform="translate(-2 0)" fill="${tone.text}"/></g>`
      : ''
  const outline = isSelected
    ? `<rect width="100%" height="${h}" rx="6" fill="none" stroke="${LABEL}" stroke-width="2" clip-path="url(#r)"/>`
    : ''

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="${h}">`,
    `<defs><clipPath id="r"><rect width="100%" height="${h}" rx="6"/></clipPath>`,
    `<mask id="k" maskUnits="userSpaceOnUse" x="0" y="0" width="100%" height="${h}">`,
    `<rect width="100%" height="${h}" fill="white"/>${knockout}</mask></defs>`,
    `<rect width="100%" height="${h}" rx="6" fill="${TRACK}"/>`,
    `<g clip-path="url(#r)"><rect width="${width}%" height="${h}" fill="${tone.fill}" fill-opacity="0.25"/>${edge}</g>`,
    outline,
    textLayer(meter, size, { label: LABEL, detail: MUTED, percent: tone.text }),
    `</svg>`,
  ].join('')
}

// サブスクリプションの資格情報が無いセッション（API キー・3P プロバイダ・ゲートウェイ）。利用枠は無いので、
// 共有の値も出さず、使用量 API も読まない
let isPlanless = false
let lastDrawnAt = 0

// 別のセッションが記録した新しい値を取り込み、それでも古ければ使用量 API を読む（maxAgeMs が null なら読まない）
async function refreshWindows($: EngineInterface, maxAgeMs: number | null): Promise<void> {
  if (isPlanless) return
  const now = await $.clock.now()
  for (const group of GROUPS) {
    const stored = await $.store.get(STORED[group])
    // 古い記録は今の値として取り込まない（開いた時点の記録は carriedOver が灰色で出している）
    if (isStoredWindows(stored) && isCurrent(stored, now)) await adopt($, group, stored)
  }
  if (maxAgeMs === null) return

  const snap = await read($, snapshot)
  if (snap === null) return
  // 応答が 5h / 7d を新しく保っていても、Fable が古ければ読む
  const isFresh = ({ readAt, isCarriedOver }: Reading) => !isCarriedOver && readAt !== null && now - readAt < maxAgeMs
  if (GROUPS.every(group => isFresh(snap[group]))) return
  const claim = await $.store.get(FETCH_CLAIM)
  if (typeof claim === 'number' && now - claim < CLAIM_MS) return
  await $.store.set(FETCH_CLAIM, now)

  const usage = await fetchUsage($)
  if (usage === undefined) return
  // 読みに行った時刻の値として扱う。読んでいる間に応答や別のセッションの値が届いていれば、そちらの方が新しい
  for (const group of GROUPS) {
    const value: StoredWindows = { windows: usage[group], readAt: now }
    const stored = await $.store.get(STORED[group])
    if (!isStoredWindows(stored) || stored.readAt < now) await $.store.set(STORED[group], value)
    await adopt($, group, value)
  }
}

// 開いた時点で、最後に記録された値。別のセッションが少し前に読んだ値なら、今の値として出す
async function carriedOver($: EngineInterface, group: WindowGroup, now: number): Promise<Reading> {
  const stored = isPlanless ? undefined : await $.store.get(STORED[group])
  if (!isStoredWindows(stored)) return NO_READING
  return { windows: stored.windows, readAt: stored.readAt, isCarriedOver: !isCurrent(stored, now) }
}

// 1 分ごと: 別のセッションの値の取り込み・帯が見られていて古ければ読み直し・「あと何分」の描き直し
async function tick($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  await refreshWindows($, now - lastDrawnAt < VISIBLE_MS ? REFRESH_MS : null).catch(() => undefined)
  $.ui.invalidate('ui.render')
}

export const register: Register = (on, options) => {
  const size = options.size === 'regular' ? SIZES.regular : SIZES.compact

  on('session.start', async ($, e, next) => {
    const usage = await $.session.usage()
    const now = await $.clock.now()
    isPlanless = (await $.session.authorize().catch(() => null))?.kind !== 'bearer'
    const live = toWindows(usage.rateLimits)
    const common: Reading =
      live.length > 0 ? { windows: live, readAt: now, isCarriedOver: false } : await carriedOver($, 'common', now)
    const fable = await carriedOver($, 'fable', now)
    await update($, snapshot, () => ({ common, fable }))

    // 最初の応答を待たずに、使用量 API で読む
    void refreshWindows($, REFRESH_MS).catch(() => undefined)
    $.clock.every(60_000, () => void tick($))

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    const live = toWindows(e.rateLimits)
    if (live.length > 0) {
      const value: StoredWindows = { windows: live, readAt: await $.clock.now() }
      await update($, snapshot, prev => ({ common: { ...value, isCarriedOver: false }, fable: prev?.fable ?? NO_READING }))
      await $.store.set(STORED.common, value)
      return next(e)
    }

    // 応答が来たのに 5h / 7d が空なら、この認証には利用枠が無い（API キーなど）。持ち越した値はもう出さない
    const hasResponded = e.context.tokens !== undefined
    const keep = (reading: Reading) => (hasResponded && reading.isCarriedOver ? NO_READING : reading)
    await update($, snapshot, prev =>
      prev === null ? { common: NO_READING, fable: NO_READING } : { common: keep(prev.common), fable: keep(prev.fable) },
    )
    return next(e)
  })

  // バーに重ねた hit.ts が、押されたバーを知らせてくる。開いているバーをもう一度押すと閉じ、別のバーなら切り替える
  on('ui.message', async ($, e, next) => {
    const kind = windowKindOf(e.data)
    if (kind === null) return next(e)

    const isOpen = (await read($, detail)) === kind
    await update($, detail, () => (isOpen ? null : kind))
    if (!isOpen) void refreshWindows($, DETAIL_REFRESH_MS).catch(() => undefined)

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // ターミナルには statusLine があるので、帯は Desktop だけに出す
    if (e.surface !== 'desktop' || e.props.hasSurvey) return next(e)

    // 帯は mod ごとに 1 行。ここではこの mod の行だけを描く（archive-check は自分で札をこの行の左に寄せる）
    const snap = await read($, snapshot)
    if (snap === null) return next(e)

    const open = await read($, detail)
    const now = await $.clock.now()
    lastDrawnAt = now
    const { Box, Button, Client, Svg, Text } = $.ui.resolve(e)
    const shown = shownWindows(snap)
    const meters = shown.map(window => windowMeter(snap, window, now))

    const bars = (
      <Box flexDirection="row" gap={2}>
        {meters.map(meter => (
          // 押せる面（absolute）の基準。無いと、ほかの木と並べたときに面が帯全体に広がる
          <Box position="relative" flexDirection="column" flexGrow={1} flexShrink={1} width="30%">
            <Svg source={meterSvg(meter, size, open === meter.kind)} alt={meter.alt} />
            <Box position="absolute" top={0} left={0} right={0} bottom={0}>
              <Client key={`hit-${meter.kind}`} module="./hit.ts" props={{ kind: meter.kind }} width="100%" height="100%" />
            </Box>
          </Box>
        ))}
      </Box>
    )
    const opened = shown.find(w => w.kind === open)
    if (opened === undefined) return bars

    // 押したバーの名前とリセットの日時の 1 行。使用率は下のバーと重なるので出さない
    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" justifyContent="space-between" paddingX={1}>
          <Box flexDirection="row" gap={1}>
            <Text bold>{opened.title}</Text>
            <Text dimColor>{windowLine(snap, opened, now)}</Text>
          </Box>
          <Button key="close" label="閉じる" role="dismiss" onPress={() => update($, detail, () => null)} />
        </Box>
        {bars}
      </Box>
    )
  })
}
