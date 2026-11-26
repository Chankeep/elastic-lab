import type { QualityMode, QualityTier } from './types'

export const QUALITY = {
  low: { maxDpr: 1, maxPixels: 780_000, iterations: 3 },
  medium: { maxDpr: 1.45, maxPixels: 1_850_000, iterations: 5 },
  high: { maxDpr: __MINITOOL__ ? 1.5 : 2, maxPixels: __MINITOOL__ ? 2_000_000 : 3_250_000, iterations: 7 },
} satisfies Record<QualityTier, { maxDpr: number; maxPixels: number; iterations: number }>

const tiers: QualityTier[] = ['low', 'medium', 'high']

function initialQuality(device: Navigator & { deviceMemory?: number }): QualityTier {
  const cores = device.hardwareConcurrency
  const memory = device.deviceMemory
  if ((cores > 0 && cores <= 2) || (memory !== undefined && memory <= 2)) return 'low'
  if (!__MINITOOL__ && cores >= 6 && (memory === undefined || memory > 4)) return 'high'
  return 'medium'
}

export class PerformanceManager {
  tier: QualityTier
  fps = 0
  private readonly deviceTier = initialQuality(navigator)
  private frameMs = 0
  private fastMs = 0
  private slowMs = 0
  private cooldownMs = 1000
  private lastRendering = false

  constructor(public mode: QualityMode) {
    this.tier = mode === 'auto' ? this.deviceTier : mode
  }

  get settings() {
    return QUALITY[this.tier]
  }

  setMode(mode: QualityMode): boolean {
    if (this.mode === mode) return false
    this.mode = mode
    this.change(mode === 'auto' ? this.deviceTier : mode)
    return true
  }

  pixelRatio(width: number, height: number) {
    const { maxDpr, maxPixels } = this.settings
    return Math.min(window.devicePixelRatio || 1, maxDpr, Math.sqrt(maxPixels / Math.max(1, width * height)))
  }

  sample(frameMs: number, rendering: boolean): QualityTier | undefined {
    if (!rendering || !this.lastRendering) {
      this.lastRendering = rendering
      this.fastMs = 0
      this.slowMs = 0
      return
    }

    const sample = Math.min(150, frameMs)
    this.frameMs = this.frameMs ? this.frameMs * .92 + sample * .08 : sample
    this.fps = Math.round(1000 / this.frameMs)
    if (this.mode !== 'auto') return
    this.cooldownMs = Math.max(0, this.cooldownMs - sample)
    this.slowMs = this.frameMs > 21 ? this.slowMs + sample : Math.max(0, this.slowMs - sample * 2)
    this.fastMs = this.frameMs < 17.8 ? this.fastMs + sample : 0

    if (this.cooldownMs > 0) return
    const index = tiers.indexOf(this.tier)
    if (this.slowMs > 650 && index > 0) return this.change(tiers[index - 1])
    if (this.fastMs > 2650 && index < tiers.length - 1) return this.change(tiers[index + 1])
  }

  resetSampling() {
    this.frameMs = 0
    this.fastMs = 0
    this.slowMs = 0
    this.lastRendering = false
  }

  private change(tier: QualityTier) {
    this.tier = tier
    this.cooldownMs = 2000
    this.frameMs = 0
    this.fastMs = 0
    this.slowMs = 0
    return tier
  }
}
