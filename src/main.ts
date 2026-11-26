import './style.css'
import { SceneManager } from './scene/SceneManager'
import type { QualityMode } from './types'
import { createInterface } from './ui'

const qualityPreferenceKey = 'elastic-lab:quality'

function readQualityPreference(): QualityMode {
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
let qualityMode = readQualityPreference()
const ui = createInterface(root, {
  select(kind) {
    if (!scene) return
    ui.select(kind)
    scene.audio.unlock()
    scene.select(kind)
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
    try {
      localStorage.setItem(qualityPreferenceKey, mode)
    } catch {
      // The selected mode still applies for this visit.
    }
  },
})
ui.select('duck')
ui.setQualityMode(qualityMode)

requestAnimationFrame(() => {
  if (!ui.canvas.getContext('webgl2', { alpha: true, antialias: true })) {
    ui.fail('WebGL 2 is needed to play Elastic Lab.')
    return
  }

  try {
    scene = new SceneManager(ui.canvas, qualityMode, {
      ready: ui.ready,
      unavailable: ui.fail,
      grabbed: ui.interactionStarted,
      qualityChanged: ui.setEffectiveQuality,
    })
  } catch (error) {
    ui.fail('The 3D scene could not start. Reload to try again.')
    console.error(error)
  }
})

if (import.meta.env.DEV && new URLSearchParams(location.search).has('qa')) {
  Object.defineProperty(window, '__elasticLab', { value: { snapshot: () => scene?.snapshot() }, configurable: true })
}

window.addEventListener('pagehide', event => {
  if (event.persisted) return
  scene?.dispose()
  ui.dispose()
})
