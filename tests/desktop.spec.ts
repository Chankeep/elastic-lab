import { setTimeout as delay } from 'node:timers/promises'
import { expect } from '@playwright/test'
import { canvas, canvasPoint, chooseMaterial, materials, openLab, snapshot, test, verifyRestPosition } from './lab'

for (const material of materials) {
  test(`${material.name} renders, grabs, stretches and recoils`, async ({ page }, testInfo) => {
    await openLab(page)
    await chooseMaterial(page, material)
    const initial = await snapshot(page)
    const view = canvas(page)
    await expect(view).toHaveCSS('touch-action', 'none')
    expect(await view.evaluate((element: HTMLCanvasElement) => element.getContext('webgl2') !== null)).toBe(true)
    await page.screenshot({ path: testInfo.outputPath(`${material.kind}-desktop.png`) })

    const start = await canvasPoint(page, .53, .46)
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await expect(view).toHaveAttribute('data-interaction', 'grab')
    await expect.poll(async () => (await snapshot(page)).grabs).toBe(1)
    await page.mouse.move(start.x + 230, start.y + 105, { steps: 12 })
    await expect.poll(async () => (await snapshot(page)).maxDisplacement).toBeGreaterThan(.17)
    const stretched = await snapshot(page)
    expect(stretched.awake).toBe(true)
    expect(stretched.renderCount).toBeGreaterThan(initial.renderCount)
    expect(stretched.yaw).toBeCloseTo(initial.yaw)
    await page.screenshot({ path: testInfo.outputPath(`${material.kind}-stretched.png`) })

    await page.mouse.up()
    await expect(view).toHaveAttribute('data-interaction', 'idle')
    await verifyRestPosition(page)
    await testInfo.attach('deformation', {
      contentType: 'application/json',
      body: JSON.stringify({ stretched: stretched.maxDisplacement, final: await snapshot(page) }),
    })
  })
}

test('holding the mouse on silicone leaves a dent until release', async ({ page }, testInfo) => {
  await openLab(page)
  await chooseMaterial(page, materials[3])
  const center = await canvasPoint(page, .5, .45)
  await page.mouse.move(center.x, center.y)
  await page.mouse.down()
  await expect(canvas(page)).toHaveAttribute('data-interaction', 'grab')
  await expect.poll(async () => (await snapshot(page)).maxDisplacement).toBeGreaterThan(.30)
  await page.screenshot({ path: testInfo.outputPath('silicone-pressed-desktop.png') })
  await page.mouse.up()
  await verifyRestPosition(page)
})

test('the duck can be pulled by its bill, head, body, and tail', async ({ page }) => {
  await openLab(page)
  const targets = [
    { part: 'bill', x: .68, y: .41 },
    { part: 'head', x: .54, y: .29 },
    { part: 'body', x: .49, y: .56 },
    { part: 'tail', x: .33, y: .52 },
  ]
  for (const target of targets) {
    await test.step(target.part, async () => {
      const point = await canvasPoint(page, target.x, target.y)
      await page.mouse.move(point.x, point.y)
      await page.mouse.down()
      await expect(canvas(page)).toHaveAttribute('data-interaction', 'grab')
      await page.mouse.move(point.x + 116, point.y - 82, { steps: 8 })
      await expect.poll(async () => (await snapshot(page)).maxDisplacement).toBeGreaterThan(.14)
      await page.mouse.up()
      await page.getByRole('button', { name: 'Reset shape and view' }).click()
      await verifyRestPosition(page)
    })
  }
})

test('background orbit, double-click reset, and sound controls', async ({ page }) => {
  await openLab(page)
  const view = canvas(page)
  const initial = await snapshot(page)
  const background = await canvasPoint(page, .13, .39)
  await page.mouse.move(background.x, background.y)
  await page.mouse.down()
  await expect(view).toHaveAttribute('data-interaction', 'orbit')
  await page.mouse.move(background.x + 90, background.y + 31, { steps: 8 })
  await page.mouse.up()
  await expect.poll(async () => Math.abs((await snapshot(page)).yaw - initial.yaw)).toBeGreaterThan(.1)
  expect((await snapshot(page)).grabs).toBe(0)

  await page.mouse.dblclick(background.x, background.y)
  await expect.poll(async () => (await snapshot(page)).yaw).toBeCloseTo(initial.yaw)
  await expect.poll(async () => (await snapshot(page)).pitch).toBeCloseTo(initial.pitch)

  const sound = page.getByRole('button', { name: 'Sound', exact: true })
  const enabled = await sound.getAttribute('aria-pressed')
  await sound.click()
  await expect(sound).toHaveAttribute('aria-pressed', String(enabled !== 'true'))
  await page.keyboard.press('m')
  await expect(sound).toHaveAttribute('aria-pressed', enabled!)
  await page.getByRole('button', { name: 'Reset shape and view' }).click()
  await verifyRestPosition(page)
})

test('slow drags stay audible and stationary grabs go quiet quickly', async ({ page }, testInfo) => {
  const audibleRms = .00075
  await page.addInitScript(audibleRms => {
    let peak = 0
    let lastAudible = 0
    let measuredMs = 0
    let audibleMs = 0
    let windows: [durationMs: number, rms: number, atMs: number][] = []
    let lastSample = 0
    let loopStarts = 0
    let analyser: AnalyserNode | undefined

    const startSource = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.loop) loopStarts++
      return startSource.apply(this, args)
    }

    const connect = AudioNode.prototype.connect
    AudioNode.prototype.connect = function (this: AudioNode, target: AudioNode | AudioParam, ...args: number[]) {
      if (target instanceof AudioDestinationNode && !analyser) {
        const output = this.context.createAnalyser()
        output.fftSize = 1024
        analyser = output
        Reflect.apply(connect, this, [output])
        const samples = new Float32Array(output.fftSize)
        const sample = (now: number) => {
          output.getFloatTimeDomainData(samples)
          const power = samples.reduce((sum, value) => sum + value * value, 0) / samples.length
          const rms = Math.sqrt(power)
          const elapsed = lastSample ? Math.min(now - lastSample, 50) : 0
          lastSample = now
          measuredMs += elapsed
          windows.push([elapsed, rms, now])
          if (rms > audibleRms) audibleMs += elapsed
          peak = Math.max(peak, rms)
          if (rms > .0005) lastAudible = now
          requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
      }
      return Reflect.apply(connect, this, [target, ...args])
    } as typeof connect

    Object.defineProperty(window, 'audioProbe', {
      value: (clear: boolean) => {
        if (clear) {
          peak = 0
          measuredMs = 0
          audibleMs = 0
          windows = []
        }
        const now = performance.now()
        return { peak, measuredMs, audibleMs, windows, loopStarts, atMs: now, quietMs: now - lastAudible }
      },
    })
  }, audibleRms)
  const audio = (clear = false) => page.evaluate(clear => (window as Window & {
    audioProbe: (clear: boolean) => {
      peak: number; measuredMs: number; audibleMs: number; windows: [number, number, number][]
      loopStarts: number; atMs: number; quietMs: number
    }
  }).audioProbe(clear), clear)

  await openLab(page)
  const start = await canvasPoint(page, .53, .46)
  const keepMoving = async (durationMs: number) => {
    const began = performance.now()
    while (performance.now() - began < durationMs) {
      const angle = (performance.now() - began) * .007
      await page.mouse.move(start.x + 152 + Math.cos(angle) * 100, start.y + 83 + Math.sin(angle) * 65)
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())))
    }
  }

  for (const material of materials) {
    await test.step(material.name, async () => {
      await chooseMaterial(page, material)
      await expect.poll(async () => (await audio()).quietMs).toBeGreaterThan(120)
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await expect(canvas(page)).toHaveAttribute('data-interaction', 'grab')

      await expect(async () => {
        await audio(true)
        await keepMoving(420)
        expect((await audio()).peak).toBeGreaterThan(audibleRms)
      }).toPass({ timeout: 6000 })

      await audio(true)
      await keepMoving(850)
      const { measuredMs: sustainedMs, audibleMs: sustainedAudibleMs } = await audio()
      expect(sustainedMs).toBeGreaterThan(600)
      expect(sustainedAudibleMs / sustainedMs, 'Audible fraction of sustained drag').toBeGreaterThan(.75)

      // Continue at 3 px per step to exercise steady, gentle motion near the gate.
      const slowOrigin = { x: start.x + 170, y: start.y + 72 }
      await page.mouse.move(slowOrigin.x, slowOrigin.y, { steps: 9 })
      await audio(true)
      const slowSteps = 22
      for (let step = 1; step <= slowSteps; step++) {
        await delay([44, 52, 56, 47][step % 4])
        await page.mouse.move(slowOrigin.x + step * 3, slowOrigin.y - step * .5)
      }
      const slow = await audio()
      const levels = slow.windows.map(([, rms]) => rms).sort((a, b) => a - b)
      const medianRms = levels[Math.floor(levels.length / 2)]
      const dipThreshold = medianRms * 10 ** (-12 / 20)
      let dipMs = 0
      let longestDipMs = 0
      for (const [durationMs, rms] of slow.windows) {
        dipMs = rms < dipThreshold ? dipMs + durationMs : 0
        longestDipMs = Math.max(longestDipMs, dipMs)
      }

      // Alternate between adjacent pixels without deliberately pulling the material farther.
      const heldPoint = { x: slowOrigin.x + slowSteps * 3, y: slowOrigin.y - slowSteps * .5 }
      await audio(true)
      for (let step = 0; step < 10; step++) {
        await delay(62)
        await page.mouse.move(heldPoint.x + (step + 1) % 2, heldPoint.y)
      }
      const held = await audio()
      const lastAudibleWindow = held.windows.findLast(([, rms]) => rms > .0005)
      const quietAfterMs = lastAudibleWindow ? lastAudibleWindow[2] - slow.atMs : 0

      // Resume movement with the pointer still held against the same specimen.
      await audio(true)
      await page.mouse.move(heldPoint.x + 22, heldPoint.y - 10)
      await delay(125)
      const resumed = await audio()
      await testInfo.attach(`${material.kind}-drag-audio`, {
        body: JSON.stringify({
          sustainedMs, sustainedAudibleMs, slowMs: slow.measuredMs, medianRms, longestDipMs, quietAfterMs,
          startsBeforePause: slow.loopStarts, startsAfterResume: resumed.loopStarts, resumePeak: resumed.peak,
        }),
        contentType: 'application/json',
      })
      expect(slow.measuredMs).toBeGreaterThan(900)
      expect(medianRms, 'Median level during the slow pull').toBeGreaterThan(audibleRms)
      expect(longestDipMs, 'Longest dip more than 12 dB below the slow-drag median').toBeLessThan(50)
      expect(held.measuredMs).toBeGreaterThan(520)
      expect(quietAfterMs, 'Drag goes quiet even with a one-pixel tremor').toBeLessThan(280)
      expect(resumed.peak, 'Audible output resumed within the same grab').toBeGreaterThan(audibleRms)
      expect(resumed.loopStarts, 'Resuming the same grab keeps the drag loop phase').toBe(slow.loopStarts)

      expect((await snapshot(page)).maxDisplacement).toBeGreaterThan(.17)
      await expect.poll(async () => (await audio()).quietMs, { timeout: 1600 }).toBeGreaterThan(120)
      expect((await snapshot(page)).grabs).toBe(1)

      await audio(true)
      await page.mouse.up()
      await expect.poll(async () => (await audio()).peak).toBeGreaterThan(audibleRms)
    })
  }
})

test('sustained WebGL interaction records frame pacing and recovers', async ({ page }, testInfo) => {
  await openLab(page)
  await chooseMaterial(page, materials[1])
  const cursor = await canvasPoint(page, .52, .45)
  const edge = await canvasPoint(page, .95, .20)
  await page.mouse.move(cursor.x, cursor.y)
  await page.mouse.down()
  await expect(canvas(page)).toHaveAttribute('data-interaction', 'grab')
  await page.mouse.move(edge.x, edge.y, { steps: 8 })
  await expect.poll(async () => (await snapshot(page)).maxDisplacement).toBeGreaterThan(.17)

  const timing = await page.evaluate(async () => {
    const isGpu = document.querySelector('canvas')!.getContext('webgl2')!
    const rendererInfo = isGpu.getExtension('WEBGL_debug_renderer_info')
    const intervals = await new Promise<number[]>(resolve => {
      const samples: number[] = []
      let previous = 0
      const frame = (now: number) => {
        if (previous) samples.push(now - previous)
        previous = now
        if (samples.length === 180) resolve(samples)
        else requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    })
    intervals.sort((a, b) => a - b)
    return {
      gpu: rendererInfo ? isGpu.getParameter(rendererInfo.UNMASKED_RENDERER_WEBGL) : 'unknown',
      medianFrameMs: intervals[Math.floor(intervals.length * .5)],
      p95FrameMs: intervals[Math.floor(intervals.length * .95)],
      app: window.__elasticLab!.snapshot(),
    }
  })
  await testInfo.attach('frame-pacing', { contentType: 'application/json', body: JSON.stringify(timing, null, 2) })
  console.info('Desktop Jelly frame pacing', JSON.stringify(timing))
  expect(timing.app.grabs).toBe(1)
  expect(Number.isFinite(timing.app.maxDisplacement)).toBe(true)
  await page.mouse.up()
  await verifyRestPosition(page)
})

test('context loss cancels grabs and the scene resumes after restoration', async ({ page }) => {
  await openLab(page)
  const view = canvas(page)
  const extension = await view.evaluateHandle((element: HTMLCanvasElement) => {
    return element.getContext('webgl2')!.getExtension('WEBGL_lose_context')!
  })
  const cursor = await canvasPoint(page, .53, .46)
  await page.mouse.move(cursor.x, cursor.y)
  await page.mouse.down()
  await expect(view).toHaveAttribute('data-interaction', 'grab')
  await extension.evaluate(webgl => webgl.loseContext())
  await expect(page.getByText(/Graphics paused/)).toBeVisible()
  await expect(view).toHaveAttribute('data-interaction', 'idle')
  await page.mouse.up()
  await expect.poll(async () => (await snapshot(page)).grabs).toBe(0)
  const paused = await snapshot(page)
  expect(paused.ready).toBe(false)

  await page.getByRole('button', { name: 'Jelly', exact: true }).click()
  await extension.evaluate(webgl => webgl.restoreContext())
  await expect(page.getByText(/Graphics paused/)).toBeHidden()
  await expect.poll(async () => {
    const state = await snapshot(page)
    return state.ready && state.kind === 'jelly' && state.renderCount > paused.renderCount
  }).toBe(true)
  await page.mouse.move(cursor.x, cursor.y)
  await page.mouse.down()
  await expect(view).toHaveAttribute('data-interaction', 'grab')
  await page.mouse.up()
  await extension.dispose()
})

test('WebGL 2 fallback appears when the browser cannot create a context', async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value(this: HTMLCanvasElement, context: string, ...args: unknown[]) {
        return context === 'webgl2' ? null : Reflect.apply(original, this, [context, ...args])
      },
    })
  })
  await page.goto('/')
  await expect(page.getByText('WebGL 2 is needed to play Elastic Lab.')).toBeVisible()
})

test.describe('graphics quality', () => {
  test.use({ deviceScaleFactor: 2 })

  test('manual quality changes drawing resolution and survives reload', async ({ page }) => {
    await openLab(page)
    const picker = page.getByLabel('Graphics quality', { exact: true })
    await expect(picker).toHaveValue('auto')
    const drawingWidth = () => canvas(page).evaluate((element: HTMLCanvasElement) => element.width)
    const widths: number[] = []

    for (const tier of ['low', 'medium', 'high'] as const) {
      await picker.selectOption(tier)
      await expect(picker).toHaveValue(tier)
      await expect.poll(async () => {
        const state = await snapshot(page)
        return [state.qualityMode, state.quality]
      }).toEqual([tier, tier])
      widths.push(await drawingWidth())
    }

    expect(widths[0]).toBeLessThan(widths[1])
    expect(widths[1]).toBeLessThan(widths[2])
    await page.reload()
    await expect(picker).toHaveValue('high')
    await expect.poll(async () => (await snapshot(page))?.qualityMode).toBe('high')
    await picker.selectOption('auto')
    await expect(picker).toHaveValue('auto')
    await expect.poll(async () => (await snapshot(page)).qualityMode).toBe('auto')
  })

  test('Auto starts at Low on a two-core device with 1 GB of reported memory', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperties(navigator, {
        hardwareConcurrency: { value: 2 },
        deviceMemory: { value: 1 },
      })
    })
    await openLab(page)
    await expect(page.getByLabel('Graphics quality', { exact: true })).toHaveValue('auto')
    const initial = await snapshot(page)
    expect(initial.qualityMode).toBe('auto')
    expect(initial.quality).toBe('low')
  })
})
