import { expect, mock, test } from 'claude-code/testing'
import type { Register } from 'claude-code'
import type { Mounted, TestBody } from 'claude-code/testing'

const BAND = {
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 9 },
    view: {},
  },
} as const

const HOUR = 3_600_000

test('Desktop の帯に 5h・7d・Fable の 3 本を SVG で出す。context は出さない', async ($, on) => {
  const clock = mock.clock(on)
  const now = clock.now()
  mock.store(on, {
    fable: { windows: [{ kind: 'fable', percentUsed: 55, resetsAt: new Date(now + 52 * HOUR).toISOString() }], readAt: now },
  })
  on('session.usage', () => ({ value: { startedAt: now, context: { window: 1_000_000 }, rateLimits: [] } }))
  on('session.authorize', () => ({ value: { handle: 'credential-handle', kind: 'bearer' } }))
  usageApi(on, 503, {})
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('ui.render', () => ({ type: 'Box' }))

  await $.session.start({ cwd: 'C:/work', surface: 'desktop', isInteractive: true })
  // 応答が運んでくるのは 5h / 7d だけ。記録から出した Fable は消えない
  await $.session.measure({
    context: { tokens: 340_000, window: 1_000_000, percent: 34 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 12, resetsAt: new Date(now + 3 * HOUR + 20 * 60_000).toISOString() },
      { kind: 'seven_day', percentUsed: 81.5, resetsAt: new Date(now + 52 * HOUR).toISOString() },
    ],
    changed: ['context', 'rateLimits'],
  })

  const ui = await $.ui.mount({ plugin: 'usage-bars', surface: 'desktop', ...BAND })
  const bars = await ui.findAll({ type: 'Svg' })
  expect(bars).toHaveLength(3)

  const [fiveHour, sevenDay, fable] = bars.map(bar => ({
    source: String(bar.props.source),
    alt: String(bar.props.alt),
  }))
  expect(fiveHour?.source).toContain('>5h<')
  expect(fiveHour?.source).toContain('>12%<')
  expect(fiveHour?.source).toContain('width="12%"')
  expect(fiveHour?.source).toContain('>3h20m<')
  expect(fiveHour?.source).toContain('#5DCAA5')
  expect(sevenDay?.source).toContain('>7d<')
  expect(sevenDay?.source).toContain('>82%<')
  expect(sevenDay?.source).toContain('>2d4h<')
  // 80% 以上は赤
  expect(sevenDay?.source).toContain('#F09595')
  expect(fable?.source).toContain('>Fable<')
  expect(fable?.source).toContain('>55%<')
  expect(fable?.source).toContain('>2d4h<')
  expect(fable?.source).toContain('#EF9F27')
  await ui.unmount()
})

test('ターミナルとアンケート中は帯を描かない', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('ui.render', () => ({ type: 'Box' }))
  await $.session.measure({
    context: { tokens: 1_000, window: 200_000, percent: 1 },
    rateLimits: [],
    changed: ['context'],
  })

  const desktop = await $.ui.mount({ plugin: 'usage-bars', surface: 'desktop', ...BAND })
  expect(await desktop.findAll({ type: 'Svg' })).toHaveLength(3)
  await desktop.unmount()

  const terminal = await $.ui.mount({ plugin: 'usage-bars', surface: 'terminal', ...BAND })
  expect(await terminal.findAll({ type: 'Svg' })).toHaveLength(0)
  await terminal.unmount()

  const survey = await $.ui.mount({
    plugin: 'usage-bars',
    surface: 'desktop',
    ...BAND,
    props: { ...BAND.props, hasSurvey: true },
  })
  expect(await survey.findAll({ type: 'Svg' })).toHaveLength(0)
  await survey.unmount()
})

type Tree = { type: string; props?: Record<string, unknown>; children?: Tree[]; part?: { plugin: string } }

// 帯に 1 行を描くほかの mod。inline の plugin は文字列にして読み込まれるので、外の値を使わない
const otherRow: Register = on => {
  on('ui.render', { component: 'AbovePrompt' }, () => ({ type: 'Text', props: {}, children: ['ほかの mod'] }) as never)
}

const measureOnce: TestBody = async ($, on) => {
  mock.clock(on)
  mock.store(on)
  on('session.measure', ($, e) => ({ changed: e.changed }))
  await $.session.measure({
    context: { tokens: 1_000, window: 200_000, percent: 1 },
    rateLimits: [],
    changed: ['context'],
  })
}

test('ほかの mod の行が無ければ、帯はバーの行だけ', async ($, on) => {
  await measureOnce($, on)
  const ui = await $.ui.mount({ plugin: 'usage-bars', surface: 'desktop', ...BAND })
  const drawn = (await ui.drawn()) as Tree
  expect(drawn.part?.plugin).toBe('usage-bars')
  expect(drawn.children).toHaveLength(3)
  await ui.unmount()
})

test('ほかの mod の行は別の行のまま。この mod の行はバーだけ（札を並べるのは archive-check の側）', { plugins: [{ name: 'other', register: otherRow }] }, async ($, on) => {
  await measureOnce($, on)
  const ui = await $.ui.mount({ plugin: 'usage-bars', surface: 'desktop', ...BAND })
  // エンジンが mod ごとの行を縦に積む
  const drawn = (await ui.drawn()) as Tree
  expect(drawn.props?.flexDirection).toBe('column')
  const rows = drawn.children ?? []
  expect(rows.map(row => row.part?.plugin).sort()).toEqual(['other', 'usage-bars'])
  const own = rows.find(row => row.part?.plugin === 'usage-bars')
  expect(own?.children).toHaveLength(3)
  expect(JSON.stringify(own)).not.toContain('ほかの mod')
  expect(await ui.findAll({ type: 'Svg' })).toHaveLength(3)
  await ui.unmount()
})

test('5h / 7d が無い間は前回の値を色を落として出す', async ($, on) => {
  const clock = mock.clock(on)
  const now = clock.now()
  mock.store(on, {
    windows: {
      windows: [{ kind: 'five_hour', percentUsed: 40, resetsAt: new Date(now + HOUR).toISOString() }],
      readAt: now - 10 * 60_000,
    },
  })
  on('session.usage', () => ({ value: { startedAt: now, context: { window: 200_000 }, rateLimits: [] } }))
  // サブスクリプションでログインしているが、使用量 API は読めない（通信の失敗）
  on('session.authorize', () => ({ value: { handle: 'credential-handle', kind: 'bearer' } }))
  usageApi(on, 503, {})
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('ui.render', () => ({ type: 'Box' }))

  await $.session.start({ cwd: 'C:/work', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ plugin: 'usage-bars', surface: 'desktop', ...BAND })
  const [fiveHour, sevenDay] = (await ui.findAll({ type: 'Svg' })).map(bar => ({
    source: String(bar.props.source),
    alt: String(bar.props.alt),
  }))
  expect(fiveHour?.source).toContain('>40%<')
  expect(fiveHour?.source).not.toContain('#5DCAA5')
  expect(fiveHour?.alt).toContain('前回のセッションの値')
  expect(sevenDay?.source).toContain('>--<')
  await ui.unmount()
})

test('色は表示する数字で決める（79.6 は「80%」で赤）', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('ui.render', () => ({ type: 'Box' }))

  const now = clock.now()
  await $.session.measure({
    context: { tokens: 1_000, window: 200_000, percent: 1 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 79.6, resetsAt: new Date(now + HOUR).toISOString() },
      { kind: 'seven_day', percentUsed: 49.5, resetsAt: new Date(now + 24 * HOUR).toISOString() },
    ],
    changed: ['context', 'rateLimits'],
  })

  const ui = await $.ui.mount({ plugin: 'usage-bars', surface: 'desktop', ...BAND })
  const [fiveHour, sevenDay] = (await ui.findAll({ type: 'Svg' })).map(bar => String(bar.props.source))
  expect(fiveHour).toContain('>80%<')
  expect(fiveHour).toContain('#F09595')
  expect(sevenDay).toContain('>50%<')
  expect(sevenDay).toContain('#EF9F27')
  await ui.unmount()
})

test('応答が来ても 5h / 7d が空なら、持ち越した値を消す（API キーなど）', async ($, on) => {
  const clock = mock.clock(on)
  const now = clock.now()
  mock.store(on, {
    windows: {
      windows: [{ kind: 'five_hour', percentUsed: 40, resetsAt: new Date(now + HOUR).toISOString() }],
      readAt: now - 10 * 60_000,
    },
    fable: {
      windows: [{ kind: 'fable', percentUsed: 41, resetsAt: new Date(now + HOUR).toISOString() }],
      readAt: now - 10 * 60_000,
    },
  })
  on('session.usage', () => ({ value: { startedAt: now, context: { window: 200_000 }, rateLimits: [] } }))
  on('session.authorize', () => ({ value: { handle: 'credential-handle', kind: 'bearer' } }))
  usageApi(on, 503, {})
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('ui.render', () => ({ type: 'Box' }))

  await $.session.start({ cwd: 'C:/work', surface: 'desktop', isInteractive: true })
  await $.session.measure({
    context: { tokens: 5_000, window: 200_000, percent: 3 },
    rateLimits: [],
    changed: ['context'],
  })

  const ui = await $.ui.mount({ plugin: 'usage-bars', surface: 'desktop', ...BAND })
  const [fiveHour, , fable] = (await ui.findAll({ type: 'Svg' })).map(bar => String(bar.props.source))
  expect(fiveHour).toContain('>--<')
  expect(fiveHour).not.toContain('>40%<')
  expect(fable).toContain('>--<')
  await ui.unmount()

  // 次の取り込みで、同じ古い記録を今の値として戻さない
  await clock.advance(60_000)
  expect((await barSources($)).map(source => source.includes('>--<'))).toEqual([true, true, true])
})

async function barHeights($: Parameters<TestBody>[0], on: Parameters<TestBody>[1]) {
  mock.clock(on)
  mock.store(on)
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('ui.render', () => ({ type: 'Box' }))
  await $.session.measure({ context: { tokens: 1_000, window: 200_000, percent: 1 }, rateLimits: [], changed: ['context'] })
  const ui = await $.ui.mount({ plugin: 'usage-bars', surface: 'desktop', ...BAND })
  const heights = (await ui.findAll({ type: 'Svg' })).map(bar => /<svg [^>]*height="(\d+)"/.exec(String(bar.props.source))?.[1])
  await ui.unmount()
  return heights
}

test('大きさの既定は compact（バー 19px）', async ($, on) => {
  expect(await barHeights($, on)).toEqual(['19', '19', '19'])
})

test('size=regular ならバー 26px', { options: { size: 'regular' } }, async ($, on) => {
  expect(await barHeights($, on)).toEqual(['26', '26', '26'])
})

test('選択肢に無い size は既定の compact に戻る', { options: { size: 'huge' } }, async ($, on) => {
  expect(await barHeights($, on)).toEqual(['19', '19', '19'])
})

// mock.store は外から書き足せないので、別のセッションの書き込みを再現できる形で自前に持つ
function sharedStore(on: Parameters<TestBody>[1], entries: Record<string, unknown> = {}) {
  const values = new Map<string, unknown>(Object.entries(entries))
  on('store.get', ($, e) => ({ value: values.get(e.key) }))
  on('store.set', ($, e) => {
    values.set(e.key, e.value)
    return { value: undefined }
  })
  return values
}

// 使用量 API の limits の形（Desktop 自身の使用量の表示が読んでいる行と同じ項目）
const LIMITS = [
  { kind: 'session', percent: 23, resets_at: '2026-10-13T10:59:59.943648+00:00', scope: null },
  { kind: 'weekly_all', percent: 61, resets_at: '2026-10-18T02:59:59.943679+00:00', scope: null },
  { kind: 'weekly_scoped', percent: 77, resets_at: '2026-10-18T02:59:59.943679+00:00', scope: { model: { display_name: 'Opus' } } },
  { kind: 'weekly_scoped', percent: 88, resets_at: '2026-10-18T02:59:59.943679+00:00', scope: { model: null } },
  { kind: 'weekly_scoped', percent: 10, resets_at: '2026-10-18T02:59:59.943679+00:00', scope: { model: { display_name: 'Fable' } } },
]

type Fetched = { url: string; auth: string | undefined; beta: string | undefined }

function usageApi(on: Parameters<TestBody>[1], status: number, body: unknown) {
  const requests: Fetched[] = []
  on('http.fetch', ($, e) => {
    requests.push({ url: e.url, auth: e.init?.auth, beta: e.init?.headers?.['anthropic-beta'] })
    return { value: { status, ok: status === 200, headers: {}, text: JSON.stringify(body) } }
  })
  return requests
}

async function barSources($: Parameters<TestBody>[0]) {
  const ui = await $.ui.mount({ plugin: 'usage-bars', surface: 'desktop', ...BAND })
  const sources = (await ui.findAll({ type: 'Svg' })).map(bar => String(bar.props.source))
  await ui.unmount()
  return sources
}

test('最初の応答を待たずに、使用量 API で 5h・7d・Fable を読む', async ($, on) => {
  const clock = mock.clock(on, { now: Date.UTC(2026, 9, 13, 8, 0) })
  const now = clock.now()
  const store = sharedStore(on, {
    windows: { windows: [{ kind: 'five_hour', percentUsed: 40, resetsAt: new Date(now + HOUR).toISOString() }], readAt: now - 3 * HOUR },
  })
  on('session.usage', () => ({ value: { startedAt: now, context: { window: 200_000 }, rateLimits: [] } }))
  on('session.authorize', () => ({ value: { handle: 'credential-handle', kind: 'bearer' } }))
  const requests = usageApi(on, 200, {
    // 使用量 API は小数秒 6 桁・59.9 秒で返す
    five_hour: { utilization: 23.0, resets_at: '2026-10-13T10:59:59.943648+00:00' },
    seven_day: { utilization: 61.0, resets_at: '2026-10-18T02:59:59.943679+00:00' },
    seven_day_opus: null,
    limits: LIMITS,
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('ui.render', () => ({ type: 'Box' }))

  await $.session.start({ cwd: 'C:/work', surface: 'desktop', isInteractive: true })
  await clock.settle()

  expect(requests).toEqual([
    { url: 'https://api.anthropic.com/api/oauth/usage', auth: 'credential-handle', beta: 'oauth-2025-04-20' },
  ])
  const [fiveHour, sevenDay, fable] = await barSources($)
  expect(fiveHour).toContain('>23%<')
  // 灰色（前回の値）ではなく、今の値の色
  expect(fiveHour).toContain('#5DCAA5')
  // 10:59:59.9 を 11:00 に丸めて、8:00 から 3 時間
  expect(fiveHour).toContain('>3h0m<')
  expect(sevenDay).toContain('>61%<')
  expect(sevenDay).toContain('#EF9F27')
  // 全モデルの枠でも、ほかのモデル・画面の枠でもなく、Fable の行
  expect(fable).toContain('>10%<')
  expect(fable).toContain('#5DCAA5')
  expect(fable).toContain('>4d19h<')
  // 次のセッションと別のセッションのために記録する
  expect(store.get('windows')).toMatchObject({ readAt: now, windows: [{ kind: 'five_hour', percentUsed: 23 }, { kind: 'seven_day', percentUsed: 61 }] })
  expect(store.get('fable')).toMatchObject({ readAt: now, windows: [{ kind: 'fable', percentUsed: 10 }] })
})

test('応答が 5h / 7d を新しく保っていても、Fable が 5 分より古くなれば使用量 API を読み直す', async ($, on) => {
  const clock = mock.clock(on, { now: Date.UTC(2026, 9, 13, 8, 0) })
  const now = clock.now()
  sharedStore(on)
  on('session.usage', () => ({ value: { startedAt: now, context: { window: 200_000 }, rateLimits: [] } }))
  on('session.authorize', () => ({ value: { handle: 'credential-handle', kind: 'bearer' } }))
  const requests = usageApi(on, 200, { seven_day: { utilization: 61, resets_at: '2026-10-18T02:59:59.943679+00:00' }, limits: LIMITS })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('ui.render', () => ({ type: 'Box' }))

  await $.session.start({ cwd: 'C:/work', surface: 'desktop', isInteractive: true })
  await clock.settle()
  expect(requests).toHaveLength(1)

  // 1 分ごとに応答が届く。4 分の間は読み直さず、5 分で 1 回だけ読む
  const counts: number[] = []
  for (let minute = 1; minute <= 6; minute += 1) {
    await $.session.measure({
      context: { tokens: 1_000, window: 200_000, percent: 1 },
      rateLimits: [{ kind: 'seven_day', percentUsed: 62, resetsAt: new Date(now + 24 * HOUR).toISOString() }],
      changed: ['rateLimits'],
    })
    await barSources($)
    await clock.advance(60_000)
    counts.push(requests.length)
  }
  expect(counts).toEqual([1, 1, 1, 1, 2, 2])
})

test('使用量 API を読んでいる間に届いた応答の値を、API の値で古く戻さない', async ($, on) => {
  const clock = mock.clock(on, { now: Date.UTC(2026, 9, 13, 8, 0) })
  const now = clock.now()
  const store = sharedStore(on)
  on('session.usage', () => ({ value: { startedAt: now, context: { window: 200_000 }, rateLimits: [] } }))
  on('session.authorize', () => ({ value: { handle: 'credential-handle', kind: 'bearer' } }))
  // API の答えを、こちらが渡すまで待たせる
  let answer = () => {}
  const isAnswered = new Promise<void>(resolve => {
    answer = resolve
  })
  let requests = 0
  on('http.fetch', async () => {
    requests += 1
    await isAnswered
    const body = { seven_day: { utilization: 61, resets_at: '2026-10-18T02:59:59.943679+00:00' }, limits: LIMITS }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } }
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('ui.render', () => ({ type: 'Box' }))

  await $.session.start({ cwd: 'C:/work', surface: 'desktop', isInteractive: true })
  await clock.settle()
  expect(requests).toBe(1)

  await clock.advance(2_000)
  await $.session.measure({
    context: { tokens: 1_000, window: 200_000, percent: 1 },
    rateLimits: [{ kind: 'seven_day', percentUsed: 64, resetsAt: new Date(now + 24 * HOUR).toISOString() }],
    changed: ['rateLimits'],
  })
  await clock.advance(1_000)
  answer()
  await clock.settle()

  const [sevenDay, fable] = await barSources($)
  expect(sevenDay).toContain('>64%<')
  // Fable は API でしか読めないので、その答えが入る
  expect(fable).toContain('>10%<')
  expect(store.get('windows')).toMatchObject({ readAt: now + 2_000, windows: [{ kind: 'seven_day', percentUsed: 64 }] })
  expect(store.get('fable')).toMatchObject({ readAt: now, windows: [{ kind: 'fable', percentUsed: 10 }] })
})

const SEVEN_DAY_ONLY ={ five_hour: null, seven_day: { utilization: 61, resets_at: '2026-10-18T02:59:59.943679+00:00' }, limits: LIMITS.slice(1) }

// どのバーが出ているかを、描かれた名前で返す
async function barLabels($: Parameters<TestBody>[0]) {
  return (await barSources($)).map(source => ['5h', '7d', 'Fable'].find(label => source.includes(`>${label}<`)))
}

test('5 時間の枠が無いプラン（Ultra）では、5h のバーを出さない', async ($, on) => {
  const clock = mock.clock(on, { now: Date.UTC(2026, 9, 13, 8, 0) })
  const now = clock.now()
  sharedStore(on)
  on('session.usage', () => ({ value: { startedAt: now, context: { window: 200_000 }, rateLimits: [] } }))
  on('session.authorize', () => ({ value: { handle: 'credential-handle', kind: 'bearer' } }))
  usageApi(on, 200, SEVEN_DAY_ONLY)
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('ui.render', () => ({ type: 'Box' }))

  await $.session.start({ cwd: 'C:/work', surface: 'desktop', isInteractive: true })
  await clock.settle()
  expect(await barLabels($)).toEqual(['7d', 'Fable'])

  // 5 時間の枠が届けば 3 本に戻り、5h の詳細を開いたまま枠が消えれば、バーも詳細も残さない
  const sevenDay = { kind: 'seven_day', percentUsed: 62, resetsAt: new Date(now + 24 * HOUR).toISOString() }
  const measure = (rateLimits: { kind: string; percentUsed: number; resetsAt: string }[]) =>
    $.session.measure({ context: { tokens: 1_000, window: 200_000, percent: 1 }, rateLimits, changed: ['rateLimits'] })
  await measure([{ kind: 'five_hour', percentUsed: 5, resetsAt: new Date(now + HOUR).toISOString() }, sevenDay])
  expect(await barLabels($)).toEqual(['5h', '7d', 'Fable'])

  const ui = await $.ui.mount({ plugin: 'usage-bars', surface: 'desktop', ...BAND })
  await ui.pointer({ type: 'up', x: 3, y: 0, button: 'left', in: 'hit-five_hour' })
  expect((await texts(ui))[0]).toBe('5 時間の利用枠')
  await measure([sevenDay])
  expect(await texts(ui)).toEqual([])
  await ui.unmount()
  expect(await barLabels($)).toEqual(['7d', 'Fable'])
})

test('5 時間の枠が無いプランでは、開いた直後の前回の値でも 5h のバーを出さない', async ($, on) => {
  const clock = mock.clock(on, { now: Date.UTC(2026, 9, 13, 8, 0) })
  const now = clock.now()
  sharedStore(on, {
    windows: { windows: [{ kind: 'seven_day', percentUsed: 40, resetsAt: new Date(now + HOUR).toISOString() }], readAt: now - 3 * HOUR },
  })
  on('session.usage', () => ({ value: { startedAt: now, context: { window: 200_000 }, rateLimits: [] } }))
  on('session.authorize', () => ({ value: { handle: 'credential-handle', kind: 'bearer' } }))
  usageApi(on, 503, {})
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('ui.render', () => ({ type: 'Box' }))

  await $.session.start({ cwd: 'C:/work', surface: 'desktop', isInteractive: true })
  await clock.settle()
  expect(await barLabels($)).toEqual(['7d', 'Fable'])
})

test('使用量 API に Fable の枠が無ければ、Fable は -- のまま 5h / 7d だけを出す', async ($, on) => {
  const clock = mock.clock(on, { now: Date.UTC(2026, 9, 13, 8, 0) })
  const now = clock.now()
  sharedStore(on)
  on('session.usage', () => ({ value: { startedAt: now, context: { window: 200_000 }, rateLimits: [] } }))
  on('session.authorize', () => ({ value: { handle: 'credential-handle', kind: 'bearer' } }))
  usageApi(on, 200, {
    five_hour: { utilization: 23, resets_at: '2026-10-13T10:59:59.943648+00:00' },
    seven_day: { utilization: 61, resets_at: '2026-10-18T02:59:59.943679+00:00' },
    limits: LIMITS.filter(row => row.scope?.model?.display_name !== 'Fable'),
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('ui.render', () => ({ type: 'Box' }))

  await $.session.start({ cwd: 'C:/work', surface: 'desktop', isInteractive: true })
  await clock.settle()

  const [fiveHour, sevenDay, fable] = await barSources($)
  expect(fiveHour).toContain('>23%<')
  expect(sevenDay).toContain('>61%<')
  expect(fable).toContain('>--<')
})

test('別のセッションが少し前に読んだ値があれば、API を読まずにそれを出す', async ($, on) => {
  const clock = mock.clock(on, { now: Date.UTC(2026, 9, 13, 8, 0) })
  const now = clock.now()
  sharedStore(on, {
    windows: { windows: [{ kind: 'five_hour', percentUsed: 12, resetsAt: new Date(now + HOUR).toISOString() }], readAt: now - 60_000 },
    fable: { windows: [{ kind: 'fable', percentUsed: 13, resetsAt: new Date(now + HOUR).toISOString() }], readAt: now - 60_000 },
  })
  on('session.usage', () => ({ value: { startedAt: now, context: { window: 200_000 }, rateLimits: [] } }))
  on('session.authorize', () => ({ value: { handle: 'credential-handle', kind: 'bearer' } }))
  const requests = usageApi(on, 200, {})
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('ui.render', () => ({ type: 'Box' }))

  await $.session.start({ cwd: 'C:/work', surface: 'desktop', isInteractive: true })
  await clock.settle()

  expect(requests).toHaveLength(0)
  const [fiveHour, , fable] = await barSources($)
  expect(fiveHour).toContain('>12%<')
  expect(fiveHour).toContain('#5DCAA5')
  expect(fable).toContain('>13%<')
  expect(fable).toContain('#5DCAA5')
})

test('1 分ごとに、別のセッションが記録した新しい値を取り込む', async ($, on) => {
  const clock = mock.clock(on, { now: Date.UTC(2026, 9, 13, 8, 0) })
  const now = clock.now()
  const store = sharedStore(on, {
    windows: { windows: [{ kind: 'five_hour', percentUsed: 40, resetsAt: new Date(now + HOUR).toISOString() }], readAt: now - 3 * HOUR },
  })
  on('session.usage', () => ({ value: { startedAt: now, context: { window: 200_000 }, rateLimits: [] } }))
  on('session.authorize', () => ({ value: { handle: 'credential-handle', kind: 'bearer' } }))
  // API は読めない（通信の失敗）。前回の値を灰色のまま残す
  usageApi(on, 503, {})
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('ui.render', () => ({ type: 'Box' }))

  await $.session.start({ cwd: 'C:/work', surface: 'desktop', isInteractive: true })
  await clock.settle()
  expect((await barSources($))[0]).not.toContain('#5DCAA5')

  store.set('windows', {
    windows: [{ kind: 'five_hour', percentUsed: 55, resetsAt: new Date(now + HOUR).toISOString() }],
    readAt: now + 30_000,
  })
  store.set('fable', {
    windows: [{ kind: 'fable', percentUsed: 85, resetsAt: new Date(now + HOUR).toISOString() }],
    readAt: now + 30_000,
  })
  await clock.advance(60_000)

  const [fiveHour, , fable] = await barSources($)
  expect(fiveHour).toContain('>55%<')
  expect(fiveHour).toContain('#EF9F27')
  expect(fable).toContain('>85%<')
  expect(fable).toContain('#F09595')
})

// API キーと、資格情報の無いセッション（3P プロバイダ・ゲートウェイ）。同じマシンのサブスクリプションのセッションが
// 記録した値を、関係の無い今の値として出さない
for (const [name, authorization] of [
  ['API キー', { handle: 'credential-handle', kind: 'api-key' }],
  ['3P プロバイダ・ゲートウェイ', null],
] as const) {
  test(`${name}のセッションでは、共有の値も API も使わない`, async ($, on) => {
    const clock = mock.clock(on, { now: Date.UTC(2026, 9, 13, 8, 0) })
    const now = clock.now()
    const store = sharedStore(on, {
      windows: { windows: [{ kind: 'five_hour', percentUsed: 12, resetsAt: new Date(now + HOUR).toISOString() }], readAt: now - 60_000 },
      fable: { windows: [{ kind: 'fable', percentUsed: 12, resetsAt: new Date(now + HOUR).toISOString() }], readAt: now - 60_000 },
    })
    on('session.usage', () => ({ value: { startedAt: now, context: { window: 200_000 }, rateLimits: [] } }))
    on('session.authorize', () => ({ value: authorization }))
    const requests = usageApi(on, 200, {})
    on('session.start', ($, e) => ({ cwd: e.cwd }))
    on('ui.render', () => ({ type: 'Box' }))

    await $.session.start({ cwd: 'C:/work', surface: 'desktop', isInteractive: true })
    await clock.settle()
    store.set('windows', {
      windows: [{ kind: 'five_hour', percentUsed: 55, resetsAt: new Date(now + HOUR).toISOString() }],
      readAt: now + 30_000,
    })
    await clock.advance(60_000)

    expect(requests).toHaveLength(0)
    const sources = await barSources($)
    expect(sources.map(source => source.includes('>--<'))).toEqual([true, true, true])
  })
}

test('バーを押すとリセットの日時を出し、同じバーをもう一度押すと閉じる', async ($, on) => {
  // 日時は手元の時間帯で組む（どの時間帯の CI でも同じ表示になる）
  const clock = mock.clock(on, { now: new Date(2026, 9, 13, 17, 0).getTime() })
  sharedStore(on)
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('ui.render', () => ({ type: 'Box' }))
  await $.session.measure({
    context: { tokens: 1_000, window: 200_000, percent: 1 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 23, resetsAt: new Date(2026, 9, 13, 18, 30).toISOString() },
      { kind: 'seven_day', percentUsed: 92, resetsAt: new Date(2026, 9, 18, 12, 0).toISOString() },
    ],
    changed: ['context', 'rateLimits'],
  })

  const ui = await $.ui.mount({ plugin: 'usage-bars', surface: 'desktop', ...BAND })
  expect(await ui.findAll({ type: 'Client' })).toHaveLength(3)

  await ui.pointer({ type: 'up', x: 3, y: 0, button: 'left', in: 'hit-seven_day' })
  // 押した 7d だけを 1 行で（名前と日時）。使用率とバーは出さない
  expect(await texts(ui)).toEqual(['7 日の利用枠', '10月18日（日）12:00 にリセット'])
  expect(await ui.findAll({ type: 'Svg' })).toHaveLength(3)
  // 押したバーを縁取りで示す
  const outlined = (await ui.findAll({ type: 'Svg' })).map(bar => String(bar.props.source).includes('fill="none" stroke='))
  expect(outlined).toEqual([false, true, false])

  // 5h を押すと 5h の 1 行（名前と時刻）に切り替わり、縁取りが 5h に移る
  await ui.pointer({ type: 'up', x: 3, y: 0, button: 'left', in: 'hit-five_hour' })
  expect(await texts(ui)).toEqual(['5 時間の利用枠', '今日 18:30 にリセット'])
  expect((await ui.findAll({ type: 'Svg' })).map(bar => String(bar.props.source).includes('fill="none" stroke='))).toEqual([true, false, false])

  // 同じバーをもう一度押すと閉じる
  await ui.pointer({ type: 'up', x: 3, y: 0, button: 'left', in: 'hit-five_hour' })
  expect(await texts(ui)).toEqual([])

  // Fable はまだ読めていない
  await ui.pointer({ type: 'up', x: 3, y: 0, button: 'left', in: 'hit-fable' })
  expect(await texts(ui)).toEqual(['Fable の利用枠', 'まだ値がない'])

  // 閉じるボタンでも閉じる
  await ui.pointer({ type: 'up', x: 3, y: 0, button: 'left', in: 'hit-seven_day' })
  await ui.press({ key: 'close' })
  expect(await texts(ui)).toEqual([])
  await ui.unmount()
})

// findAll の形は描く部品によらない。mount の戻り値の型をそのまま書くと、tsc が帯の型を全部品の型に当てようとして落ちる
async function texts(ui: Pick<Mounted, 'findAll'>) {
  return (await ui.findAll({ type: 'Text' })).map(text => text.text)
}

test('右クリックでは開かない', async ($, on) => {
  mock.clock(on)
  sharedStore(on)
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('ui.render', () => ({ type: 'Box' }))
  await $.session.measure({ context: { tokens: 1_000, window: 200_000, percent: 1 }, rateLimits: [], changed: ['context'] })

  const ui = await $.ui.mount({ plugin: 'usage-bars', surface: 'desktop', ...BAND })
  await ui.pointer({ type: 'up', x: 3, y: 0, button: 'right', in: 'hit-seven_day' })
  expect(await texts(ui)).toEqual([])
  await ui.unmount()
})
