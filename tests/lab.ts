import { expect, test as base, type Page } from '@playwright/test'

export interface LabSnapshot {
  kind: string
  grabs: number
  awake: boolean
  strain: number
  motion: number
  yaw: number
  pitch: number
  maxDisplacement: number
  spanX: number
  quality: 'low' | 'medium' | 'high'
  qualityMode: 'auto' | LabSnapshot['quality']
  fps: number
  renderCount: number
  ready: boolean
}

declare global {
  interface Window {
    __elasticLab?: { snapshot: () => LabSnapshot }
  }
}

export const materials = [
  { kind: 'duck', name: 'Rubber Duck' },
  { kind: 'jelly', name: 'Jelly' },
  { kind: 'metal', name: 'Liquid Metal' },
  { kind: 'silicone', name: 'Silicone' },
] as const

export const test = base.extend<{ checkPageErrors: void }>({
  checkPageErrors: [async ({ page }, use) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text())
    })
    page.on('response', response => {
      if (response.status() >= 400) errors.push(`HTTP ${response.status()} ${response.url()}`)
    })
    await use()
    expect(errors, 'Console, uncaught exceptions, and HTTP failures').toEqual([])
  }, { auto: true }],
})

export const canvas = (page: Page) => page.getByLabel('3D elastic object')
export const snapshot = (page: Page) => page.evaluate(() => window.__elasticLab!.snapshot())

export async function openLab(page: Page) {
  await page.goto('/?qa')
  await expect(canvas(page)).toBeVisible()
  await page.waitForFunction(() => {
    const state = window.__elasticLab?.snapshot()
    return state?.ready && state.renderCount > 0
  })
}

export async function chooseMaterial(page: Page, material: typeof materials[number]) {
  const control = page.getByRole('button', { name: material.name, exact: true })
  await control.click()
  await expect(control).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(async () => {
    const state = await snapshot(page)
    return state.ready && state.kind === material.kind
  }).toBe(true)
}

export async function canvasPoint(page: Page, x: number, y: number) {
  const box = await canvas(page).boundingBox()
  if (!box) throw new Error('The WebGL canvas has no visible bounds')
  return { x: box.x + box.width * x, y: box.y + box.height * y }
}

export async function verifyRestPosition(page: Page) {
  await expect.poll(async () => (await snapshot(page)).grabs).toBe(0)
  await expect.poll(async () => (await snapshot(page)).maxDisplacement, { timeout: 12_000 }).toBeLessThan(.02)
}
