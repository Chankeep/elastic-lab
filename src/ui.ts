import duckThumbnail from './assets/materials/duck.webp'
import jellyThumbnail from './assets/materials/jelly.webp'
import metalThumbnail from './assets/materials/metal.webp'
import siliconeThumbnail from './assets/materials/silicone.webp'
import type { BodyKind, QualityMode, QualityTier } from './types'

const objects: ReadonlyArray<{ kind: BodyKind; name: string; short: string; thumbnail: string }> = [
  { kind: 'duck', name: 'Rubber Duck', short: 'Duck', thumbnail: duckThumbnail },
  { kind: 'jelly', name: 'Jelly', short: 'Jelly', thumbnail: jellyThumbnail },
  { kind: 'metal', name: 'Liquid Metal', short: 'Metal', thumbnail: metalThumbnail },
  { kind: 'silicone', name: 'Silicone', short: 'Silicone', thumbnail: siliconeThumbnail },
]

interface Actions {
  select: (kind: BodyKind) => void
  reset: () => void
  toggleSound: () => void
  setQuality: (mode: QualityMode) => void
}

const qualityLabels: Record<QualityTier, string> = { high: 'High', medium: 'Medium', low: 'Low' }

export function createInterface(root: HTMLElement, actions: Actions) {
  root.innerHTML = `
    <div class="stage">
      <canvas class="viewport" aria-label="3D elastic object"></canvas>
      <div class="stage-preview">
        ${__MINITOOL__ ? `<img class="preview-thumbnail" src="${duckThumbnail}" width="160" height="120" alt="">` : ''}
        <div class="graphics-message" role="alert" hidden></div>
        <p class="loading-message" role="status">${__MINITOOL__ ? '正在载入 3D 玩具…' : 'Loading material'}</p>
      </div>
    </div>
    <div class="tools" aria-label="Scene controls">
      <div class="quality-menu">
        <select class="quality-control" aria-label="Graphics quality" title="Graphics quality">
          <option value="auto">Auto</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </select>
      </div>
      <button class="tool" type="button" data-action="reset" aria-label="Reset shape and view" title="Reset (R)">
        <span class="icon reset-icon" aria-hidden="true"></span>
      </button>
      <button class="tool" type="button" data-action="sound" aria-label="Sound" title="Sound (M)" aria-pressed="true">
        <span class="icon sound-icon" aria-hidden="true"><i></i></span>
      </button>
    </div>
    <div class="selector">
      <p class="gesture-hint" aria-hidden="true">
        <span class="mouse-hint">Drag to stretch</span><span class="touch-hint">Pull or pinch</span>
      </p>
      <nav aria-label="Choose a soft body" class="samples">
        ${objects.map(({ kind, name, short, thumbnail }) => `
          <button type="button" class="sample" data-kind="${kind}" aria-label="${name}" aria-pressed="false">
            <img class="sample-thumbnail" src="${thumbnail}" width="160" height="120" alt="" decoding="async" draggable="false">
            <span class="sample-caption"><span class="sample-long">${name}</span><span class="sample-short">${short}</span></span>
          </button>
        `).join('')}
      </nav>
    </div>`

  const canvas = root.querySelector('canvas')!
  const status = root.querySelector<HTMLElement>('.graphics-message')!
  const loading = root.querySelector<HTMLElement>('.loading-message')!
  const preview = root.querySelector<HTMLImageElement>('.preview-thumbnail')
  const quality = root.querySelector<HTMLSelectElement>('.quality-control')!
  const autoQuality = quality.options[0]
  const reset = root.querySelector<HTMLButtonElement>('[data-action="reset"]')!
  const sound = root.querySelector<HTMLButtonElement>('[data-action="sound"]')!
  const samples = [...root.querySelectorAll<HTMLButtonElement>('[data-kind]')]
  for (const sample of samples) {
    sample.addEventListener('click', () => actions.select(sample.dataset.kind as BodyKind))
  }
  reset.addEventListener('click', actions.reset)
  sound.addEventListener('click', actions.toggleSound)
  quality.addEventListener('change', () => actions.setQuality(quality.value as QualityMode))

  const shortcuts = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.target === quality) return
    if (event.key.toLowerCase() === 'r') actions.reset()
    if (event.key.toLowerCase() === 'm') actions.toggleSound()
  }
  window.addEventListener('keydown', shortcuts)

  return {
    canvas,
    select(kind: BodyKind) {
      root.dataset.material = kind
      for (const sample of samples) sample.setAttribute('aria-pressed', String(sample.dataset.kind === kind))
      const selected = preview && objects.find(object => object.kind === kind)
      if (preview && selected) preview.src = selected.thumbnail
    },
    setSound(enabled: boolean) {
      sound.setAttribute('aria-pressed', String(enabled))
    },
    setQualityMode(mode: QualityMode) {
      quality.value = mode
    },
    setQualitySaved(saved: boolean) {
      quality.title = saved ? 'Graphics quality' : '画质已调整，仅在本次打开时生效'
    },
    setEffectiveQuality(tier: QualityTier) {
      autoQuality.textContent = `Auto (${qualityLabels[tier]})`
    },
    ready() {
      loading.hidden = true
      status.hidden = true
      root.dataset.ready = 'true'
    },
    interactionStarted() {
      root.dataset.touched = 'true'
    },
    fail(message: string) {
      loading.hidden = true
      status.textContent = message
      status.hidden = false
      root.dataset.ready = 'false'
    },
    dispose() {
      window.removeEventListener('keydown', shortcuts)
    },
  }
}
