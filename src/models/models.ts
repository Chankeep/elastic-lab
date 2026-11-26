import {
  BufferGeometry, CatmullRomCurve3, Color, Float32BufferAttribute,
  Matrix4, SphereGeometry, TubeGeometry, Vector3,
} from 'three'
import type { BodyKind, QualityTier } from '../types'
import { fieldNormal, polygonize, type ScalarField } from './surface'

type DetailRole = 'eye' | 'pupil' | 'glint'

interface Detail {
  geometry: BufferGeometry
  role: DetailRole
}

export interface BodyModel {
  surface: BufferGeometry
  details: Detail[]
  signedDistance: ScalarField
}

const duckYaw = -0.46
const duckCos = Math.cos(duckYaw)
const duckSin = Math.sin(duckYaw)
const wingTilt = Math.cos(0.29)
const wingSlope = Math.sin(0.29)
const tailTilt = Math.cos(0.45)
const tailSlope = Math.sin(0.45)
const unitY = new Vector3(0, 1, 0)

function ellipsoid(x: number, y: number, z: number, rx: number, ry: number, rz: number) {
  const u = x / rx
  const v = y / ry
  const w = z / rz
  const k0 = Math.sqrt(u * u + v * v + w * w)
  if (k0 < 1e-9) return -Math.min(rx, ry, rz)
  const k1 = Math.sqrt(u * u / (rx * rx) + v * v / (ry * ry) + w * w / (rz * rz))
  return k0 * (k0 - 1) / k1
}

function union(a: number, b: number, radius: number) {
  const overlap = Math.max(radius - Math.abs(a - b), 0) / radius
  return Math.min(a, b) - overlap * overlap * radius * 0.25
}

function smoothstep(min: number, max: number, value: number) {
  const t = Math.min(1, Math.max(0, (value - min) / (max - min)))
  return t * t * (3 - 2 * t)
}

function duckWing(x: number, y: number, z: number) {
  const wx = x + 0.39
  const wy = y + 0.32
  return ellipsoid(wx * wingTilt - wy * wingSlope, wx * wingSlope + wy * wingTilt, Math.abs(z) - 0.475,
    0.60, 0.292, 0.278)
}

function duckCore(x: number, y: number, z: number) {
  const tx = x + 0.89
  const ty = y + 0.24
  const tail = ellipsoid(tx * tailTilt - ty * tailSlope, tx * tailSlope + ty * tailTilt, z,
    0.54, 0.235, 0.37)
  const breast = ellipsoid(x - 0.30, y + 0.24, z, 0.65, 0.64, 0.62)
  const body = ellipsoid(x + 0.30, y + 0.44, z, 0.96, 0.57, 0.70)
  const torso = union(union(body, breast, 0.31), tail, 0.29)
  const head = ellipsoid(x - 0.28, y - 0.48, z, 0.56, 0.575, 0.505)
  const cheek = ellipsoid(x - 0.51, y - 0.26, z, 0.39, 0.32, 0.44)
  return union(torso, union(head, cheek, 0.14), 0.32)
}

function duckBill(x: number, y: number, z: number) {
  const upper = ellipsoid(x - 0.965, y - 0.236 + (x - 1.03) * 0.105, z, 0.504, 0.163, 0.337)
  const lower = ellipsoid(x - 0.928, y - 0.137 + (x - 1.0) * 0.069, z, 0.435, 0.101, 0.284)
  return union(upper, lower, 0.042)
}

function duckField(x: number, y: number, z: number) {
  const duck = union(duckCore(x, y, z), duckWing(x, y, z), 0.098)
  const shape = union(duck, duckBill(x, y, z), 0.105)
  return -union(-shape, y + 0.916, 0.11)
}

function duckDistance(x: number, y: number, z: number) {
  return duckField(x * duckCos - z * duckSin, y, x * duckSin + z * duckCos)
}

function duckColors(geometry: BufferGeometry) {
  const position = geometry.getAttribute('position')
  const values = new Float32Array(position.count * 3)
  const yellow = new Color(0xffc934)
  const wing = new Color(0xf7b424)
  const orange = new Color(0xff791e)
  const seam = new Color(0xce4e1c)
  const color = new Color()

  for (let i = 0; i < position.count; i++) {
    const gx = position.getX(i)
    const gy = position.getY(i)
    const gz = position.getZ(i)
    const x = gx * duckCos - gz * duckSin
    const z = gx * duckSin + gz * duckCos
    const core = duckCore(x, gy, z)
    const beak = duckBill(x, gy, z)
    const wingWeight = 0.36 * smoothstep(0.003, 0.105, core - duckWing(x, gy, z))
    const beakWeight = smoothstep(-0.037, 0.117, core - beak) * smoothstep(0.60, 0.83, x)
    const smileHeight = 0.174 - (x - 0.99) * 0.10 + 0.15 * z * z
    const crease = 1 - smoothstep(0.014, 0.052, Math.abs(gy - smileHeight))
    const creaseWeight = 0.47 * crease * beakWeight * smoothstep(0.81, 1.02, x)
    color.copy(yellow).lerp(wing, wingWeight).lerp(orange, beakWeight).lerp(seam, creaseWeight)
    color.toArray(values, i * 3)
  }
  geometry.setAttribute('color', new Float32BufferAttribute(values, 3))
}

function jellyField(x: number, y: number, z: number) {
  const bend = 0.09 * Math.sin(y * 2.45 + 0.3)
  const body = ellipsoid(x - bend, y + 0.025, z - 0.035, 1.045, 0.885, 0.735)
  const crown = ellipsoid(x + 0.265, y - 0.52, z + 0.065, 0.64, 0.545, 0.585)
  const left = ellipsoid(x + 0.75, y + 0.59, z - 0.09, 0.48, 0.38, 0.53)
  const right = ellipsoid(x - 0.71, y + 0.62, z + 0.01, 0.54, 0.34, 0.54)
  const belly = ellipsoid(x - 0.025, y + 0.51, z - 0.36, 0.79, 0.46, 0.48)
  const wave = 0.019 * Math.sin(4.1 * x + 2.2 * y) * Math.sin(3.7 * z - 0.8 * y)
  const shape = union(union(union(body, crown, 0.34), belly, 0.21), union(left, right, 0.23), 0.25) + wave
  return -union(-shape, y + 0.91, 0.145)
}

function metalField(x: number, y: number, z: number) {
  const main = ellipsoid(x + 0.05 + y * 0.25, y + 0.09 - x * 0.17, z + 0.035, 1.09, 0.77, 0.76)
  const left = ellipsoid(x + 0.78, y - 0.18 + x * 0.15, z - 0.14, 0.58, 0.61, 0.56)
  const right = ellipsoid(x - 0.71 - y * 0.21, y - 0.32, z + 0.01, 0.51, 0.72, 0.59)
  const lower = ellipsoid(x - 0.39, y + 0.59, z - 0.17, 0.62, 0.47, 0.58)
  const bulge = ellipsoid(x + 0.18, y - 0.055, z - 0.53 + x * 0.25, 0.80, 0.55, 0.56)
  const form = union(union(union(main, left, 0.31), right, 0.30), union(lower, bulge, 0.15), 0.35)
  return form + 0.027 * Math.sin(x * 4.5 + z * 1.8) * Math.cos(y * 3.8 - z * 2.3)
}

function siliconeField(x: number, y: number, z: number) {
  const form = ellipsoid(x - y * 0.08, y + x * 0.05, z + x * 0.029, 1.11, 1.035, 0.985)
  const variation = 0.030 * Math.sin(2.8 * x + 0.7 * y) * Math.sin(3.45 * y - 1.2 * z)
    + 0.023 * Math.sin(2.9 * z + 1.9 * x) * Math.cos(3.5 * y + x)
  return form + variation
}

function contact(field: ScalarField, x: number, y: number, side: number) {
  let inner = 0
  let outer = 1.25
  for (let i = 0; i < 24; i++) {
    const z = (inner + outer) * 0.5
    if (field(x, y, z * side) < 0) inner = z
    else outer = z
  }
  const center = new Vector3(x, y, (inner + outer) * 0.5 * side)
  const normal = fieldNormal(field, center.x, center.y, center.z)
  const right = new Vector3().crossVectors(unitY, normal).normalize()
  const up = new Vector3().crossVectors(normal, right)
  return { center, normal, right, up }
}

type Contact = ReturnType<typeof contact>

function lens(
  basis: Contact, offsetX: number, offsetY: number, height: number,
  rx: number, ry: number, rz: number, segments: number,
) {
  const offset = basis.center.clone()
    .addScaledVector(basis.right, offsetX)
    .addScaledVector(basis.up, offsetY)
    .addScaledVector(basis.normal, height)
  const transform = new Matrix4()
    .makeBasis(basis.right.clone().multiplyScalar(rx), basis.up.clone().multiplyScalar(ry),
      basis.normal.clone().multiplyScalar(rz))
    .setPosition(offset)
  return new SphereGeometry(1, segments, Math.ceil(segments * 0.6)).applyMatrix4(transform)
}

function duckDetails(segments: number): Detail[] {
  const parts: Detail[] = []
  for (const side of [-1, 1]) {
    const eye = contact(duckField, 0.491, 0.56, side)
    const glaze = lens(eye, 0, 0, 0.001, 0.097, 0.129, 0.051, segments)
    const highlight = lens(eye, -0.025 * side, 0.039, 0.046, 0.023, 0.027, 0.010, segments)
    const bounce = lens(eye, 0.028 * side, -0.038, 0.046, 0.009, 0.011, 0.005, segments)
    parts.push({ geometry: glaze.rotateY(duckYaw), role: 'eye' })
    parts.push({ geometry: highlight.rotateY(duckYaw), role: 'glint' })
    parts.push({ geometry: bounce.rotateY(duckYaw), role: 'glint' })
  }
  return parts
}

function jellyDetails(segments: number): Detail[] {
  const parts: Detail[] = []
  for (const side of [-1, 1]) {
    const eye = contact(jellyField, side * 0.342, side === 1 ? 0.143 : 0.169, 1)
    const white = lens(eye, 0, 0, -0.009, 0.154, 0.184, 0.090, segments)
    const pupil = lens(eye, 0.018 - side * 0.017, -0.016, 0.065, 0.097, 0.126, 0.032, segments)
    const glint = lens(eye, -0.017 - side * 0.017, 0.024, 0.093, 0.025, 0.027, 0.008, segments)
    parts.push({ geometry: white, role: 'eye' }, { geometry: pupil, role: 'pupil' }, { geometry: glint, role: 'glint' })
  }

  const smile: Vector3[] = []
  for (let i = 0; i <= 8; i++) {
    const t = i / 4 - 1
    const x = 0.155 * t + 0.018
    const y = -0.225 + t * t * 0.076 - t * 0.012
    const point = contact(jellyField, x, y, 1)
    smile.push(point.center.addScaledVector(point.normal, 0.006))
  }
  parts.push({ geometry: new TubeGeometry(new CatmullRomCurve3(smile), 16, 0.019, 8, false), role: 'pupil' })
  return parts
}

const fields: Record<BodyKind, ScalarField> = {
  duck: duckDistance,
  jelly: jellyField,
  metal: metalField,
  silicone: siliconeField,
}

const steps: Record<QualityTier, number> = { high: 0.066, medium: 0.093, low: 0.128 }
const detailSegments: Record<QualityTier, number> = { high: 28, medium: 20, low: 14 }

export function buildModel(kind: BodyKind, tier: QualityTier = 'high'): BodyModel {
  const field = fields[kind]
  const step = kind === 'duck' && tier === 'medium' ? 0.081 : steps[tier]
  const surface = polygonize(field, [-1.59, 1.59, -1.21, 1.23, -1.16, 1.20], step)
  let details: Detail[] = []
  if (kind === 'duck') {
    duckColors(surface)
    details = duckDetails(detailSegments[tier])
  } else if (kind === 'jelly') {
    details = jellyDetails(detailSegments[tier])
  }
  return { surface, details, signedDistance: field }
}
