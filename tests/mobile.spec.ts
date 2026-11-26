import { expect, type CDPSession, type Page } from '@playwright/test'
import { canvasPoint, chooseMaterial, materials, openLab, snapshot, test, verifyRestPosition } from './lab'

type Touch = { x: number; y: number; id: number }

async function movePair(session: CDPSession, left: Touch, right: Touch, from: number, to: number) {
  for (let step = 1; step <= 8; step++) {
    const offset = from + (to - from) * step / 8
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ ...left, x: left.x - offset }, { ...right, x: right.x + offset }],
    })
  }
}

async function viewportState(page: Page) {
  return page.evaluate(() => ({
    scale: window.visualViewport?.scale,
    x: scrollX,
    y: scrollY,
    scrollWidth: document.documentElement.scrollWidth,
    scrollHeight: document.documentElement.scrollHeight,
    width: innerWidth,
    height: innerHeight,
  }))
}

test('trusted touch supports press, two-finger stretch and pinch, and cancel', async ({ page }, testInfo) => {
  await openLab(page)
  await chooseMaterial(page, materials[3])
  await page.screenshot({ path: testInfo.outputPath('silicone-mobile.png'), scale: 'css' })
  const initial = await snapshot(page)
  const viewport = await viewportState(page)
  const left = { ...await canvasPoint(page, .31, .44), id: 1 }
  const right = { ...await canvasPoint(page, .69, .44), id: 2 }
  const session = await page.context().newCDPSession(page)

  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [left] })
    await expect.poll(async () => (await snapshot(page)).grabs).toBe(1)
    await expect.poll(async () => (await snapshot(page)).maxDisplacement).toBeGreaterThan(.02)
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await verifyRestPosition(page)

    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [left, right] })
    await expect.poll(async () => (await snapshot(page)).grabs).toBe(2)
    await movePair(session, left, right, 0, 70)
    await expect.poll(async () => (await snapshot(page)).spanX).toBeGreaterThan(initial.spanX + .10)
    const stretched = await snapshot(page)
    await page.screenshot({ path: testInfo.outputPath('dual-stretch-mobile.png'), scale: 'css' })

    await movePair(session, left, right, 70, -54)
    await expect.poll(async () => (await snapshot(page)).spanX).toBeLessThan(stretched.spanX - .10)
    // The free surface can bulge during a pinch, so width alone does not describe the fold.
    await expect.poll(async () => (await snapshot(page)).spanX).toBeLessThan(initial.spanX + .02)
    const pinched = await snapshot(page)
    expect(pinched.grabs).toBe(2)
    expect(pinched.maxDisplacement).toBeGreaterThan(.15)
    await page.screenshot({ path: testInfo.outputPath('pinch-mobile.png'), scale: 'css' })
    await testInfo.attach('two-point-deformation', {
      contentType: 'application/json',
      body: JSON.stringify({ restWidth: initial.spanX, stretchedWidth: stretched.spanX, pinchedWidth: pinched.spanX }),
    })
    expect(await viewportState(page)).toEqual(viewport)

    await session.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
    await verifyRestPosition(page)
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [right] })
    await expect.poll(async () => (await snapshot(page)).grabs).toBe(1)
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await verifyRestPosition(page)
  } finally {
    await session.detach()
  }
})

for (const viewport of [{ width: 320, height: 568 }, { width: 851, height: 393 }]) {
  test(`controls stay within a ${viewport.width} × ${viewport.height} touch viewport`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)
    await openLab(page)
    const state = await viewportState(page)
    expect(state).toEqual({
      scale: 1, x: 0, y: 0, scrollWidth: viewport.width, scrollHeight: viewport.height, ...viewport,
    })
    const controls = [
      page.getByLabel('Graphics quality', { exact: true }),
      page.getByRole('button', { name: 'Sound', exact: true }),
      page.getByRole('button', { name: 'Reset shape and view' }),
      ...materials.map(material => page.getByRole('button', { name: material.name, exact: true })),
    ]
    for (const control of controls) {
      await expect(control).toBeVisible()
      const bounds = await control.boundingBox()
      expect(bounds!.width).toBeGreaterThanOrEqual(44)
      expect(bounds!.height).toBeGreaterThanOrEqual(44)
      expect(bounds!.x).toBeGreaterThanOrEqual(0)
      expect(bounds!.y).toBeGreaterThanOrEqual(0)
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width)
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height)
    }
    await page.getByRole('button', { name: 'Jelly', exact: true }).tap()
    await expect(page.getByRole('button', { name: 'Jelly', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(async () => {
      const current = await snapshot(page)
      return current.ready && current.kind === 'jelly'
    }).toBe(true)
    await page.screenshot({ path: testInfo.outputPath(`jelly-${viewport.width}x${viewport.height}.png`), scale: 'css' })
  })
}
