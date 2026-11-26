import {
  ACESFilmicToneMapping, Group, MathUtils, Mesh, PerspectiveCamera, Scene, SRGBColorSpace,
  Vector3, WebGLRenderer, type BufferGeometry,
} from 'three'
import { ElasticAudio } from '../audio/ElasticAudio'
import { InteractionController, type InteractionTarget } from '../input/InteractionController'
import { buildModel } from '../models/models'
import { PerformanceManager } from '../performance'
import { PHYSICS_PROFILES, SoftBody } from '../physics/SoftBody'
import { createMaterialSystem } from '../render/materials'
import type { BodyKind, QualityMode, QualityTier } from '../types'

interface SceneEvents {
  ready: () => void
  unavailable: (message: string) => void
  grabbed: () => void
  qualityChanged: (tier: QualityTier) => void
}

interface Specimen extends InteractionTarget {
  kind: BodyKind
  root: Group
  surface: Mesh<BufferGeometry>
  details: { mesh: Mesh<BufferGeometry>; role: string }[]
  geometries: Map<QualityTier, { geometry: BufferGeometry; reference?: Float32Array }>
  tier: QualityTier
}

export class SceneManager {
  readonly audio = new ElasticAudio()
  private readonly renderer: WebGLRenderer
  private readonly camera = new PerspectiveCamera(34, 1, 0.1, 40)
  private readonly scene = new Scene()
  private readonly performance: PerformanceManager
  private readonly input: InteractionController
  private readonly resizeObserver: ResizeObserver | undefined
  private readonly motion = window.matchMedia('(prefers-reduced-motion: reduce)')
  private readonly pivot = new Group()
  private readonly diagnostics = import.meta.env.DEV && new URLSearchParams(location.search).has('qa')
  private materials: ReturnType<typeof createMaterialSystem>
  private specimen: Specimen | null = null
  private selection: BodyKind = 'duck'
  private transition = 1
  private yaw = 0
  private pitch = 0
  private frame = 0
  private previousTime = 0
  private width = 0
  private height = 0
  private pixelRatio = 0
  private renderCount = 0
  private contextLost = false
  private renderFailed = false
  private disposed = false
  private ready = false

  constructor(private readonly canvas: HTMLCanvasElement, mode: QualityMode, private readonly events: SceneEvents) {
    this.performance = new PerformanceManager(mode)
    this.renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true })
    if (__MINITOOL__) {
      this.renderer.debug.onShaderError = () => {
        throw new Error('The WebGL shader failed to compile or link.')
      }
    }
    this.renderer.setClearColor(0x0c0d10, 0)
    this.renderer.outputColorSpace = SRGBColorSpace
    this.renderer.toneMapping = ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.07
    try {
      this.materials = createMaterialSystem(this.renderer, this.scene)
    } catch (error) {
      this.renderer.dispose()
      throw error
    }
    this.materials.setQuality(this.performance.tier)
    this.events.qualityChanged(this.performance.tier)
    this.scene.add(this.pivot)

    this.input = new InteractionController({
      canvas,
      camera: this.camera,
      getTarget: () => this.selection === this.specimen?.kind && this.transition === 1 ? this.specimen : null,
      onOrbit: (yaw, pitch) => {
        this.yaw = MathUtils.clamp(this.yaw + yaw, -0.68, 0.68)
        this.pitch = MathUtils.clamp(this.pitch + pitch, -0.29, 0.29)
        this.invalidate()
      },
      onReset: () => this.reset(),
      onActivity: () => {
        this.audio.unlock()
        if (this.specimen) this.audio.contact(this.specimen.kind)
        this.events.grabbed()
        this.invalidate()
      },
      onRelease: body => {
        this.audio.unlock()
        if (this.specimen) this.audio.release(this.specimen.kind, body.strain, body.motion)
        this.invalidate()
      },
    })

    if (typeof ResizeObserver === 'function') {
      this.resizeObserver = new ResizeObserver(this.resize)
      this.resizeObserver.observe(canvas)
    }
    window.addEventListener('resize', this.resize)
    document.addEventListener('visibilitychange', this.visibilityChanged)
    canvas.addEventListener('webglcontextlost', this.graphicsLost)
    canvas.addEventListener('webglcontextrestored', this.graphicsRestored)
    this.resize()
  }

  select(kind: BodyKind): void {
    if (kind === this.selection) return
    this.input.cancelAll()
    this.audio.pause()
    this.selection = kind
    this.invalidate()
  }

  setQualityMode(mode: QualityMode): void {
    if (this.performance.setMode(mode)) this.applyQuality()
  }

  reset(): void {
    this.input.cancelAll()
    this.audio.pause()
    this.specimen?.body.reset()
    this.yaw = 0
    this.pitch = 0
    this.invalidate()
  }

  snapshot() {
    const specimen = this.specimen
    const body = specimen?.body
    const reference = specimen?.geometries.get(specimen.tier)?.reference
    let maxDisplacementSquared = 0
    let spanX = 0
    if (specimen && reference) {
      const positions = specimen.surface.geometry.getAttribute('position').array
      let minimum = Infinity
      let maximum = -Infinity
      for (let i = 0; i < positions.length; i += 3) {
        minimum = Math.min(minimum, positions[i])
        maximum = Math.max(maximum, positions[i])
        const x = positions[i] - reference[i]
        const y = positions[i + 1] - reference[i + 1]
        const z = positions[i + 2] - reference[i + 2]
        maxDisplacementSquared = Math.max(maxDisplacementSquared, x * x + y * y + z * z)
      }
      spanX = maximum - minimum
    }
    return {
      kind: specimen?.kind ?? null,
      grabs: body?.activeGrabs ?? 0,
      awake: body?.awake ?? false,
      strain: body?.strain ?? 0,
      motion: body?.motion ?? 0,
      yaw: this.yaw,
      pitch: this.pitch,
      maxDisplacement: Math.sqrt(maxDisplacementSquared),
      spanX,
      quality: this.performance.tier,
      qualityMode: this.performance.mode,
      fps: this.performance.fps,
      renderCount: this.renderCount,
      ready: this.ready && !this.contextLost && this.transition === 1 && this.selection === specimen?.kind,
    }
  }

  dispose(): void {
    this.disposed = true
    this.stopFrame()
    this.resizeObserver?.disconnect()
    window.removeEventListener('resize', this.resize)
    document.removeEventListener('visibilitychange', this.visibilityChanged)
    this.canvas.removeEventListener('webglcontextlost', this.graphicsLost)
    this.canvas.removeEventListener('webglcontextrestored', this.graphicsRestored)
    this.input.dispose()
    this.audio.dispose()
    this.disposeSpecimen()
    this.materials.dispose()
    this.renderer.dispose()
  }

  private readonly resize = (): void => {
    if (this.contextLost) return
    const width = this.canvas.clientWidth
    const height = this.canvas.clientHeight
    if (!width || !height) return
    const pixelRatio = this.performance.pixelRatio(width, height)
    if (pixelRatio !== this.pixelRatio) {
      this.pixelRatio = pixelRatio
      this.renderer.setPixelRatio(pixelRatio)
    }
    if (width !== this.width || height !== this.height) {
      this.width = width
      this.height = height
      this.renderer.setSize(width, height, false)
    }
    const aspect = width / height
    const visibleHeight = Math.max(height < 460 ? 4.0 : 4.3, 3.45 / aspect)
    const center = height < 460 ? 0.43 : aspect < 0.8 ? 0.44 : 0.45
    const distance = visibleHeight / (2 * Math.tan(MathUtils.degToRad(this.camera.fov / 2)))
    this.camera.aspect = aspect
    this.camera.position.set(0, visibleHeight * (center - 0.5), distance)
    this.camera.updateProjectionMatrix()
    this.invalidate()
  }

  private readonly renderFrame = (now: number): void => {
    this.frame = 0
    const elapsed = this.previousTime ? now - this.previousTime : 1000 / 60
    const dt = Math.min(elapsed * 0.001, 0.05)
    this.previousTime = now

    try {
      const changing = this.animateSelection(dt)
      const specimen = this.specimen!
      this.pivot.rotation.set(this.pitch, this.yaw + (1 - this.transition) * 0.15, 0)
      this.pivot.scale.setScalar(0.58 + this.transition * 0.42)
      this.input.update(now)
      const body = specimen.body
      body.update(dt, this.performance.settings.iterations)
      this.audio.update(specimen.kind, body.strain, body.motion, this.input.grabMotionAge(now))

      const active = changing || body.awake
      if (this.performance.sample(elapsed, active && !changing)) this.applyQuality()
      // Reuse the cage and eye attachments. Keep the picked triangle stable during a grab.
      if (specimen.tier !== this.performance.tier && !body.activeGrabs && !changing) {
        this.updateSurface(specimen, this.performance.tier)
        this.performance.resetSampling()
      }

      this.renderer.render(this.scene, this.camera)
      this.renderCount++
      if (!this.ready) {
        this.ready = true
        this.events.ready()
      }
      if (active) this.invalidate()
      else this.previousTime = 0
    } catch (error) {
      if (__MINITOOL__) {
        this.renderFailed = true
        this.input.cancelAll()
        this.audio.suspend()
      }
      this.stopFrame()
      this.ready = false
      this.events.unavailable(__MINITOOL__ ? '3D 场景无法绘制，请重新打开小工具后再试。' : 'The 3D scene could not start. Reload to try again.')
      console.error(error)
    }
  }

  private applyQuality(): void {
    const { tier } = this.performance
    if (!this.contextLost) this.materials.setQuality(tier)
    this.events.qualityChanged(tier)
    this.resize()
  }

  private animateSelection(dt: number): boolean {
    if (!this.specimen || this.motion.matches) {
      if (this.specimen?.kind !== this.selection) this.replaceSpecimen(this.selection)
      this.transition = 1
      return false
    }
    if (this.specimen.kind !== this.selection) {
      this.transition = Math.max(0, this.transition - dt * 9)
      if (this.transition === 0) this.replaceSpecimen(this.selection)
      return true
    }
    this.transition = Math.min(1, this.transition + dt * 6)
    return this.transition < 1
  }

  private replaceSpecimen(kind: BodyKind): void {
    const tier = this.performance.tier
    const { surface: geometry, details: modelDetails, signedDistance } = buildModel(kind, tier)
    const bounds = geometry.boundingBox!.clone()
    this.materials.prepareSurface(kind, geometry)
    const body = new SoftBody(geometry, PHYSICS_PROFILES[kind], signedDistance)
    const surface = new Mesh(geometry, this.materials.materialFor(kind))
    const details = modelDetails.map(({ geometry, role }) => {
      body.bindGeometry(geometry)
      return { mesh: new Mesh(geometry, this.materials.detailMaterialFor(kind, role)), role }
    })
    const root = new Group()
    root.position.copy(bounds.getCenter(new Vector3())).multiplyScalar(-1)
    root.add(surface)
    for (const { mesh } of details) root.add(mesh)

    this.disposeSpecimen()
    this.specimen = {
      kind, tier, body, root, bounds, surface, details, meshes: [surface],
      mousePressDepth: kind === 'silicone' ? 0.34 : 0,
      geometries: new Map([[tier, this.trackGeometry(geometry)]]),
    }
    this.performance.resetSampling()
    this.pivot.add(root)
  }

  private updateSurface(specimen: Specimen, tier: QualityTier): void {
    let entry = specimen.geometries.get(tier)
    if (!entry) {
      const { surface, details } = buildModel(specimen.kind, tier)
      for (const { geometry } of details) geometry.dispose()
      this.materials.prepareSurface(specimen.kind, surface)
      entry = this.trackGeometry(surface)
      specimen.geometries.set(tier, entry)
    }
    specimen.body.setSurfaceGeometry(entry.geometry)
    specimen.surface.geometry = entry.geometry
    specimen.tier = tier
  }

  private trackGeometry(geometry: BufferGeometry) {
    const reference = this.diagnostics ? new Float32Array(geometry.getAttribute('position').array) : undefined
    return { geometry, reference }
  }

  private disposeSpecimen(): void {
    if (!this.specimen) return
    this.pivot.remove(this.specimen.root)
    for (const { geometry } of this.specimen.geometries.values()) geometry.dispose()
    for (const { mesh } of this.specimen.details) mesh.geometry.dispose()
    this.specimen = null
  }

  private invalidate(): void {
    if (!this.frame && !this.contextLost && !this.renderFailed && !this.disposed && !document.hidden) {
      this.frame = requestAnimationFrame(this.renderFrame)
    }
  }

  private stopFrame(): void {
    cancelAnimationFrame(this.frame)
    this.frame = 0
    this.previousTime = 0
    this.performance.resetSampling()
  }

  private readonly visibilityChanged = (): void => {
    if (document.hidden) {
      this.input.cancelAll()
      this.audio.suspend()
      this.stopFrame()
    } else {
      this.invalidate()
    }
  }

  private readonly graphicsLost = (event: Event): void => {
    event.preventDefault()
    this.contextLost = true
    this.ready = false
    this.input.cancelAll()
    this.audio.suspend()
    this.stopFrame()
    this.events.unavailable(__MINITOOL__ ? '3D 场景已暂停，等待图形恢复。' : 'Graphics paused. The scene will return when WebGL is available.')
  }

  private readonly graphicsRestored = (): void => {
    try {
      const previous = this.materials
      previous.dispose()
      this.materials = createMaterialSystem(this.renderer, this.scene)
      this.materials.setQuality(this.performance.tier)
      if (this.specimen) {
        const { kind, surface, details } = this.specimen
        surface.material = this.materials.materialFor(kind)
        for (const { mesh, role } of details) mesh.material = this.materials.detailMaterialFor(kind, role)
      }
      this.contextLost = false
      this.renderFailed = false
      this.resize()
    } catch (error) {
      this.events.unavailable(__MINITOOL__ ? '3D 场景无法恢复，请重新打开小工具后再试。' : 'Graphics could not be restored. Reload to try again.')
      console.error(error)
    }
  }
}
