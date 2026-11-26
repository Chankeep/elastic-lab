interface MenuRect {
  bottom: number
  width: number
  height: number
}

interface LaunchOptions {
  miniToolEnv?: { buildVersion?: number | string }
}

interface MiniTool {
  getLaunchOptions?: () => Promise<LaunchOptions>
  getStorage?: (options: { key: string }) => Promise<{ errMsg: string; data: string | null }>
  setStorage?: (options: { key: string; data: string }) => Promise<{ errMsg: string }>
  getWindowInfo?: () => Promise<{
    errMsg: string
    safeArea?: { top: number }
    menuButtons?: Partial<Record<'capsule' | 'back' | 'me' | 'share', MenuRect | null>>
  }>
}

function platform() {
  return (window as Window & { xhs?: { miniTool?: MiniTool; launchOptions?: LaunchOptions } }).xhs
}

function clientVersion(options?: LaunchOptions): number {
  return Math.floor((Number(options?.miniToolEnv?.buildVersion) || 0) / 1000)
}

async function readClientVersion(): Promise<number> {
  const xhs = platform()
  const current = clientVersion(xhs?.launchOptions)
  if (current) return current
  try {
    return clientVersion(await xhs?.miniTool?.getLaunchOptions?.())
  } catch {
    return 0
  }
}

let version: Promise<number> | undefined
function supportedClient(minimum: number): Promise<boolean> {
  version ??= readClientVersion()
  return version.then(current => current >= minimum)
}

export async function readMiniToolPreference(key: string): Promise<unknown> {
  const tool = platform()?.miniTool
  if (!tool?.getStorage || !(await supportedClient(9460))) return
  try {
    const result = await tool.getStorage({ key })
    if (result.errMsg === 'getStorage:ok' && result.data !== null) return JSON.parse(result.data)
  } catch {
    // The default quality is available while platform storage is unavailable.
  }
}

export async function saveMiniToolPreference(key: string, mode: string): Promise<boolean> {
  const tool = platform()?.miniTool
  if (!tool?.setStorage || !(await supportedClient(9460))) return false
  try {
    const result = await tool.setStorage({ key, data: JSON.stringify(mode) })
    return result.errMsg === 'setStorage:ok'
  } catch {
    return false
  }
}

export function bindMiniToolInsets(root: HTMLElement): () => void {
  let request = 0

  function bottom(rect?: MenuRect | null): number {
    return rect && rect.width > 0 && rect.height > 0 && Number.isFinite(rect.bottom) ? rect.bottom : 0
  }

  async function update(): Promise<void> {
    const current = ++request
    const tool = platform()?.miniTool
    if (!tool?.getWindowInfo || !(await supportedClient(9490)) || request !== current) return
    try {
      const info = await tool.getWindowInfo()
      if (request !== current || info.errMsg !== 'getWindowInfo:ok') return
      const menu = info.menuButtons
      const menuBottom = bottom(menu?.capsule) || Math.max(bottom(menu?.back), bottom(menu?.me), bottom(menu?.share))
      const top = Math.max(0, info.safeArea?.top || 0, menuBottom)
      if (Number.isFinite(top)) root.style.setProperty('--minitool-top-inset', `${top}px`)
    } catch {
      // CSS safe-area insets continue to cover containers without window information.
    }
  }

  window.addEventListener('resize', update)
  void update()
  return () => {
    request++
    window.removeEventListener('resize', update)
  }
}
