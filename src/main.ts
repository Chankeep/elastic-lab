import './style.css'
import { bindMiniToolInsets, readMiniToolPreference, saveMiniToolPreference } from './minitool'
import { SceneManager } from './scene/SceneManager'
import type { BodyKind, QualityMode } from './types'
import { createInterface } from './ui'

const qualityPreferenceKey = 'elastic-lab:quality'

function readQualityPreference(): QualityMode {
  if (__MINITOOL__) return 'auto'
  try {
    const saved = localStorage.getItem(qualityPreferenceKey)
    if (saved === 'high' || saved === 'medium' || saved === 'low') return saved
  } catch {
    // Storage may be unavailable in embedded browsers.
  }
  return 'auto'
}

const root = document.querySelector<HTMLElement>('#app')!
let scene: SceneManager | undefined
let selectedKind: BodyKind = 'duck'
let qualityMode = readQualityPreference()
let qualityChanges = 0
let qualityWrite = Promise.resolve()
const disposeInsets = __MINITOOL__ ? bindMiniToolInsets(root) : undefined
const ui = createInterface(root, {
  select(kind) {
    if (!scene && !__MINITOOL__) return
    selectedKind = kind
    ui.select(kind)
    scene?.audio.unlock()
    scene?.select(kind)
  },
  reset() {
    scene?.reset()
  },
  toggleSound() {
    if (scene) ui.setSound(scene.audio.toggle())
  },
  setQuality(mode) {
    qualityMode = mode
    scene?.setQualityMode(mode)
    if (__MINITOOL__) {
      const change = ++qualityChanges
      qualityWrite = qualityWrite.then(async () => {
        if (change !== qualityChanges) return
        const saved = await saveMiniToolPreference(qualityPreferenceKey, mode)
        if (change === qualityChanges) ui.setQualitySaved(saved)
      })
    } else {
      try {
        localStorage.setItem(qualityPreferenceKey, mode)
      } catch {
        // The selected mode still applies for this visit.
      }
    }
  },
})
ui.select(selectedKind)
ui.setQualityMode(qualityMode)

if (__MINITOOL__) {
  void readMiniToolPreference(qualityPreferenceKey).then(saved => {
    if (qualityChanges || (saved !== 'high' && saved !== 'medium' && saved !== 'low')) return
    qualityMode = saved
    ui.setQualityMode(saved)
    scene?.setQualityMode(saved)
  })
}

requestAnimationFrame(() => {
  try {
    if (!ui.canvas.getContext('webgl2', { alpha: true, antialias: true })) {
      ui.fail(__MINITOOL__ ? '当前设备无法启动 WebGL 2，可浏览下方玩具。' : 'WebGL 2 is needed to play Elastic Lab.')
      return
    }
    scene = new SceneManager(ui.canvas, qualityMode, {
      ready: ui.ready,
      unavailable: ui.fail,
      grabbed: ui.interactionStarted,
      qualityChanged: ui.setEffectiveQuality,
    })
    scene.select(selectedKind)
  } catch (error) {
    ui.fail(__MINITOOL__ ? '3D 场景启动失败，请重新打开小工具后再试。' : 'The 3D scene could not start. Reload to try again.')
    console.error(error)
  }
})

if (import.meta.env.DEV && new URLSearchParams(location.search).has('qa')) {
  Object.defineProperty(window, '__elasticLab', { value: { snapshot: () => scene?.snapshot() }, configurable: true })
}

window.addEventListener('pagehide', event => {
  if (event.persisted) return
  scene?.dispose()
  disposeInsets?.()
  ui.dispose()
})
