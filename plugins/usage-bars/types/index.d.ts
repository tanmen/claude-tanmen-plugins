export type WindowKind = 'five_hour' | 'seven_day' | 'fable'

export type UsageWindow = {
  kind: string
  percentUsed: number
  resetsAt?: string
}

// いっしょに読まれる枠の組。common は 5h / 7d で、応答・使用量 API・別のセッションの記録から届く。
// fable は応答には乗らず、使用量 API と別のセッションの記録だけから届く
export type WindowGroup = 'common' | 'fable'

export type Reading = {
  windows: UsageWindow[]
  // 読んだ時刻（ms）。まだ読めていなければ null
  readAt: number | null
  // 前のセッションから持ち越して、まだ読み直せていない値
  isCarriedOver: boolean
}

export type UsageSnapshot = Record<WindowGroup, Reading>

declare module 'claude-code' {
  interface PluginState {
    'usage-bars': { snapshot: Shaped<UsageSnapshot | null>; detail: Shaped<WindowKind | null> }
  }
}
