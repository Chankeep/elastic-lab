import foleyUrl from './assets/material-foley.mp3'
import type { BodyKind } from '../types'

// Each slot contains a seamless friction bed, a gap, and a recoil recording.
const slotDuration = 2.4
const loopDuration = 1.8
const releaseOffset = 1.9
const releaseDuration = 0.38
const outputLevel = 0.72
const fadeOut = 0.09
const motionHold = 0.105

const materialSounds = {
  duck: { slot: 0, rate: 0.84, pitchRange: 0.16, cutoff: 1450, brightness: 1150, drag: 0.27, impact: 0.25 },
  jelly: { slot: 1, rate: 0.86, pitchRange: 0.20, cutoff: 1450, brightness: 1350, drag: 0.34, impact: 0.40 },
  metal: { slot: 2, rate: 0.90, pitchRange: 0.25, cutoff: 2150, brightness: 2450, drag: 0.25, impact: 0.28 },
  silicone: { slot: 3, rate: 0.82, pitchRange: 0.15, cutoff: 820, brightness: 750, drag: 0.37, impact: 0.40 },
} satisfies Record<BodyKind, {
  slot: number
  rate: number
  pitchRange: number
  cutoff: number
  brightness: number
  drag: number
  impact: number
}>

interface DragSound {
  kind: BodyKind
  source: AudioBufferSourceNode
  filter: BiquadFilterNode
  volume: GainNode
  nextControlTime: number
}

function embeddedFoleyBytes(): ArrayBuffer {
  const binary = atob(__MINITOOL_FOLEY__)
  const buffer = new ArrayBuffer(binary.length)
  const bytes = new Uint8Array(buffer)
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i)
  return buffer
}

function decodeMinitoolFoley(context: AudioContext, encoded: ArrayBuffer): Promise<AudioBuffer> {
  // Older WebViews can accept callbacks even when they do not return a Promise.
  return new Promise((resolve, reject) => {
    const decoding = context.decodeAudioData(encoded, resolve, reject)
    if (decoding) void decoding.catch(reject)
  })
}

export class ElasticAudio {
  private readonly audioFile = __MINITOOL__ ? null : fetch(foleyUrl)
    .then(response => response.ok ? response.arrayBuffer() : null)
    .catch(() => null)
  private soundEnabled = true
  private context: AudioContext | null = null
  private master: GainNode | null = null
  private sprite: AudioBuffer | null = null
  private decoding: Promise<void> | null = null
  private resumePending: Promise<void> | null = null
  private drag: DragSound | null = null
  private lastContactTime = -1
  private lastReleaseTime = -1
  private pauseCount = 0
  private paused = false
  private disposed = false

  toggle(): boolean {
    this.soundEnabled = !this.soundEnabled
    if (this.soundEnabled) this.unlock()
    else this.pause()
    return this.soundEnabled
  }

  unlock(): void {
    if (!this.soundEnabled || this.disposed) return

    try {
      if (!this.context) this.setup()
      const context = this.context
      if (!context) return

      this.paused = false
      this.master?.gain.setTargetAtTime(outputLevel, context.currentTime, 0.025)
      if (context.state !== 'running' && !this.resumePending) {
        this.resumePending = context.resume()
        const clearResumePending = () => {
          this.resumePending = null
        }
        void this.resumePending.then(clearResumePending, clearResumePending)
      }
    } catch {
      // The physical interaction remains available where Web Audio is restricted.
    }
  }

  contact(kind: BodyKind): void {
    const context = this.context
    if (!context || this.paused || !this.soundEnabled || context.currentTime - this.lastContactTime < 0.10) return

    this.lastContactTime = context.currentTime
    const voice = materialSounds[kind]
    this.queueImpact(kind, voice.impact * 0.13, voice.rate, voice.cutoff * 0.64)
  }

  update(kind: BodyKind, strain: number, motion: number, motionAge: number | null): void {
    if (motionAge === null) {
      this.stopDrag()
      return
    }

    const remaining = motionHold - motionAge * 0.001
    if (remaining <= 0 || !Number.isFinite(strain + motion)) return

    const context = this.context
    if (!this.soundEnabled || this.paused || context?.state !== 'running' || !this.sprite) return
    const voice = materialSounds[kind]
    const drag = this.drag?.kind === kind ? this.drag : this.startDrag(kind, context, this.sprite)
    const now = context.currentTime
    if (now < drag.nextControlTime) return
    drag.nextControlTime = now + 0.02

    const stretch = Math.min(1, Math.max(0, strain))
    const speed = Math.min(1, Math.max(0, motion))
    const loudness = 0.54 + 0.13 * speed + 0.21 * stretch
    const gain = drag.volume.gain
    // Schedule the fade on the audio clock so rendering delays cannot leave it playing.
    gain.cancelScheduledValues(now)
    gain.setTargetAtTime(voice.drag * loudness, now, 0.036)
    gain.setTargetAtTime(0, now + remaining, 0.024)
    drag.source.playbackRate.setTargetAtTime(voice.rate + voice.pitchRange * (stretch * 0.45 + speed * 0.15), now, 0.16)
    drag.filter.frequency.setTargetAtTime(voice.cutoff + voice.brightness * (stretch * 0.25 + speed * 0.15), now, 0.16)
  }

  release(kind: BodyKind, strain: number, motion: number): void {
    const context = this.context
    if (!context || this.paused || !this.soundEnabled || context.currentTime - this.lastReleaseTime < 0.06) return

    const stretch = Math.min(Math.max(0, strain || 0) * 2, 1)
    const speed = Math.min(Math.max(0, motion || 0) * 1.6, 1)
    const energy = Math.min(stretch * 0.76 + speed * 0.5, 1)
    if (energy < 0.08) return

    this.lastReleaseTime = context.currentTime
    const voice = materialSounds[kind]
    this.queueImpact(kind, voice.impact * (0.18 + 0.82 * energy), voice.rate + energy * 0.24, voice.cutoff + voice.brightness * energy)
  }

  pause(): void {
    this.paused = true
    this.pauseCount++
    this.stopDrag()
    this.master?.gain.setTargetAtTime(0, this.context?.currentTime ?? 0, 0.025)
  }

  suspend(): void {
    this.pause()
    if (this.context?.state === 'running' || this.resumePending) {
      void this.context?.suspend().catch(() => {})
    }
  }

  dispose(): void {
    this.pause()
    this.disposed = true
    if (this.context && this.context.state !== 'closed') void this.context.close().catch(() => {})
    this.context = null
    this.master = null
    this.sprite = null
  }

  private setup(): void {
    const AudioContextConstructor = window.AudioContext ?? (window as Window & {
      webkitAudioContext?: typeof AudioContext
    }).webkitAudioContext
    if (!AudioContextConstructor) return

    const context = new AudioContextConstructor()
    const master = context.createGain()
    const compressor = context.createDynamicsCompressor()
    master.gain.value = 0
    compressor.threshold.value = -16
    compressor.ratio.value = 3
    compressor.attack.value = 0.008
    compressor.release.value = 0.15
    master.connect(compressor)
    compressor.connect(context.destination)
    this.context = context
    this.master = master
    const audioBytes = __MINITOOL__ ? Promise.resolve().then(embeddedFoleyBytes) : this.audioFile!
    this.decoding = audioBytes.then(async encoded => {
      if (!encoded || this.disposed) return
      const sprite = __MINITOOL__
        ? await decodeMinitoolFoley(context, encoded)
        : await context.decodeAudioData(encoded)
      if (!this.disposed && sprite.duration >= slotDuration * 3 + releaseOffset + releaseDuration) this.sprite = sprite
    }).catch(() => {})
  }

  private startDrag(kind: BodyKind, context: AudioContext, sprite: AudioBuffer): DragSound {
    this.stopDrag()
    const voice = materialSounds[kind]
    const source = context.createBufferSource()
    const filter = context.createBiquadFilter()
    const volume = context.createGain()
    source.buffer = sprite
    source.loop = true
    source.loopStart = voice.slot * slotDuration
    source.loopEnd = source.loopStart + loopDuration
    source.playbackRate.value = voice.rate
    filter.type = 'lowpass'
    filter.frequency.value = voice.cutoff
    filter.Q.value = -3
    volume.gain.value = 0
    source.connect(filter)
    filter.connect(volume)
    volume.connect(this.master!)
    source.onended = () => {
      source.disconnect()
      filter.disconnect()
      volume.disconnect()
    }
    source.start(context.currentTime, source.loopStart + Math.random() * loopDuration)
    this.drag = { kind, source, filter, volume, nextControlTime: 0 }
    return this.drag
  }

  private stopDrag(): void {
    const drag = this.drag
    this.drag = null
    if (!drag || !this.context) return

    const now = this.context.currentTime
    drag.volume.gain.cancelScheduledValues(now)
    drag.volume.gain.setTargetAtTime(0, now, 0.017)
    drag.source.stop(now + fadeOut)
  }

  private queueImpact(kind: BodyKind, level: number, rate: number, cutoff: number): void {
    if (this.sprite && this.context?.state === 'running') {
      this.playImpact(kind, level, rate, cutoff)
      return
    }

    const triggerTime = performance.now()
    const pauseCount = this.pauseCount
    void Promise.all([this.decoding, this.resumePending]).then(() => {
      if (pauseCount === this.pauseCount && performance.now() - triggerTime < 210) this.playImpact(kind, level, rate, cutoff)
    }, () => {})
  }

  private playImpact(kind: BodyKind, level: number, rate: number, cutoff: number): void {
    const context = this.context
    if (this.paused || !this.soundEnabled || context?.state !== 'running' || !this.sprite || !this.master) return

    const source = context.createBufferSource()
    const filter = context.createBiquadFilter()
    const volume = context.createGain()
    source.buffer = this.sprite
    source.playbackRate.value = rate
    filter.type = 'lowpass'
    filter.frequency.value = cutoff
    filter.Q.value = -3
    volume.gain.value = level
    source.connect(filter)
    filter.connect(volume)
    volume.connect(this.master)
    source.onended = () => {
      source.disconnect()
      filter.disconnect()
      volume.disconnect()
    }
    source.start(context.currentTime, materialSounds[kind].slot * slotDuration + releaseOffset, releaseDuration)
  }
}
