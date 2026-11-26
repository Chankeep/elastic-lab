import { DynamicDrawUsage, Triangle, Vector3, type BufferAttribute, type BufferGeometry } from 'three'
import { Cage, type DistanceField } from './cage'
import type { PhysicsProfile } from './profiles'

export { PHYSICS_PROFILES, type PhysicsProfile } from './profiles'

const STEP = 1 / 120
const STEP_SQUARED = STEP * STEP
const CORNER_COUNT = 8
const MIN_VOLUME_RATIO = 0.12

interface Skin {
  position: BufferAttribute
  normal: BufferAttribute
  rest: Float32Array
  restNormals: Float32Array
  nodes: Uint32Array
  weights: Float32Array
  active: boolean
}

interface Grip {
  nodes: Uint32Array
  weights: Float32Array
  correctionNodes: Uint32Array
  correctionWeights: Float32Array
  rest: Vector3
  target: Vector3
}

type Face = { a: number; b: number; c: number }

export class SoftBody {
  surfaceGeometry: BufferGeometry
  awake = false
  strain = 0
  motion = 0

  private readonly cage: Cage
  private readonly positions: Float32Array
  private readonly previous: Float32Array
  private readonly candidate: Float32Array
  private readonly cofactors: Float32Array
  private readonly restCenter = new Vector3()
  private readonly grips = new Map<number, Grip>()
  private readonly skins = new Map<BufferGeometry, Skin>()
  private readonly edgeLengths: Float32Array
  private readonly edgeAlpha: Float32Array
  private readonly edgeLambda: Float32Array
  private readonly bendAlpha: Float32Array
  private readonly bendLambda: Float32Array
  private readonly volumeLambda: Float32Array
  private readonly restVolumes: Float32Array
  private readonly volumeAlpha: number
  private readonly velocityDecay: number
  private readonly scratchNodes = new Uint32Array(CORNER_COUNT)
  private readonly scratchWeights = new Float32Array(CORNER_COUNT)
  private accumulatedTime = 0
  private sleepingTime = 0

  constructor(geometry: BufferGeometry, private readonly profile: PhysicsProfile, field?: DistanceField) {
    this.surfaceGeometry = geometry
    this.cage = new Cage(geometry, profile.resolution, profile.mass, field)
    this.positions = this.cage.positions.slice()
    this.previous = this.cage.positions.slice()
    this.candidate = new Float32Array(this.positions.length)
    this.cofactors = new Float32Array(this.positions.length * 3)
    this.velocityDecay = Math.exp(-profile.damping * STEP)
    this.volumeAlpha = profile.volumeCompliance * this.cage.spacing ** 4 / STEP_SQUARED

    const { edges, axialEdges, bends, surfaceBends, tetrahedra } = this.cage
    this.edgeLengths = new Float32Array(edges.length / 2)
    this.edgeAlpha = Float32Array.from(axialEdges, axial => (axial ? profile.stretchCompliance : profile.shearCompliance) / STEP_SQUARED)
    this.edgeLambda = new Float32Array(this.edgeLengths.length)
    this.bendAlpha = Float32Array.from(surfaceBends, surface => profile.bendCompliance / (STEP_SQUARED * (1 + profile.surfaceTension * surface)))
    this.bendLambda = new Float32Array(bends.length)
    this.restVolumes = new Float32Array(tetrahedra.length / 4)
    this.volumeLambda = new Float32Array(this.restVolumes.length)

    const p = this.positions
    for (let i = 0; i < edges.length; i += 2) {
      const a = edges[i] * 3
      const b = edges[i + 1] * 3
      this.edgeLengths[i / 2] = Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2])
    }
    for (let i = 0; i < tetrahedra.length; i += 4) {
      const a = tetrahedra[i] * 3
      const b = tetrahedra[i + 1] * 3
      const c = tetrahedra[i + 2] * 3
      const d = tetrahedra[i + 3] * 3
      const bx = p[b] - p[a], by = p[b + 1] - p[a + 1], bz = p[b + 2] - p[a + 2]
      const cx = p[c] - p[a], cy = p[c + 1] - p[a + 1], cz = p[c + 2] - p[a + 2]
      const dx = p[d] - p[a], dy = p[d + 1] - p[a + 1], dz = p[d + 2] - p[a + 2]
      this.restVolumes[i / 4] = bx * (cy * dz - cz * dy) + by * (cz * dx - cx * dz) + bz * (cx * dy - cy * dx)
    }
    for (let i = 0; i < p.length; i += 3) {
      this.restCenter.x += p[i]
      this.restCenter.y += p[i + 1]
      this.restCenter.z += p[i + 2]
    }
    this.restCenter.multiplyScalar(3 / p.length)
    this.updateCofactors()
    this.bindGeometry(geometry)
  }

  get activeGrabs(): number {
    return this.grips.size
  }

  bindGeometry(geometry: BufferGeometry, active = true): void {
    if (this.skins.has(geometry)) {
      this.setGeometryActive(geometry, active)
      return
    }

    const position = geometry.getAttribute('position') as BufferAttribute
    const count = position.count
    const rest = new Float32Array(count * 3)
    const nodes = new Uint32Array(count * CORNER_COUNT)
    const weights = new Float32Array(nodes.length)
    for (let i = 0; i < count; i++) {
      const x = position.getX(i)
      const y = position.getY(i)
      const z = position.getZ(i)
      rest[i * 3] = x
      rest[i * 3 + 1] = y
      rest[i * 3 + 2] = z
      this.cage.bind(x, y, z, nodes, weights, i * CORNER_COUNT)
    }
    position.setUsage(DynamicDrawUsage)
    if (!geometry.getAttribute('normal')) geometry.computeVertexNormals()
    const normal = geometry.getAttribute('normal') as BufferAttribute
    normal.setUsage(DynamicDrawUsage)
    const restNormals = new Float32Array(normal.array)
    geometry.computeBoundingSphere()
    if (geometry.boundingSphere) geometry.boundingSphere.radius += this.profile.maxStretch * 2
    geometry.boundingBox?.expandByScalar(this.profile.maxStretch * 2)
    const skin = { rest, restNormals, position, normal, nodes, weights, active }
    this.skins.set(geometry, skin)
    if (active && this.awake) this.deformSkin(skin)
  }

  setGeometryActive(geometry: BufferGeometry, active: boolean): void {
    const skin = this.skins.get(geometry)
    if (!skin || skin.active === active) return
    skin.active = active
    if (!active) return
    if (this.awake) this.deformSkin(skin)
    else this.restoreSkin(skin)
  }

  setSurfaceGeometry(geometry: BufferGeometry): void {
    if (this.surfaceGeometry === geometry) return
    this.setGeometryActive(this.surfaceGeometry, false)
    this.surfaceGeometry = geometry
    this.bindGeometry(geometry)
  }

  grab(id: number, localPoint: Vector3, face?: Face): void {
    const skin = this.skins.get(this.surfaceGeometry)
    const summedWeights = new Map<number, number>()
    const rest = localPoint.clone()

    if (face && skin) {
      const a = new Vector3().fromBufferAttribute(skin.position, face.a)
      const b = new Vector3().fromBufferAttribute(skin.position, face.b)
      const c = new Vector3().fromBufferAttribute(skin.position, face.c)
      const barycentric = Triangle.getBarycoord(localPoint, a, b, c, new Vector3())
      if (barycentric) {
        rest.set(0, 0, 0)
        const vertices = [face.a, face.b, face.c]
        for (let vertex = 0; vertex < 3; vertex++) {
          const index = vertices[vertex]
          const weight = Math.max(0, barycentric.getComponent(vertex))
          rest.x += skin.rest[index * 3] * weight
          rest.y += skin.rest[index * 3 + 1] * weight
          rest.z += skin.rest[index * 3 + 2] * weight
          const offset = index * CORNER_COUNT
          for (let corner = offset; corner < offset + CORNER_COUNT; corner++) {
            const node = skin.nodes[corner]
            summedWeights.set(node, (summedWeights.get(node) ?? 0) + skin.weights[corner] * weight)
          }
        }
      }
    }

    if (summedWeights.size === 0) {
      this.cage.bind(rest.x, rest.y, rest.z, this.scratchNodes, this.scratchWeights, 0)
      for (let i = 0; i < CORNER_COUNT; i++) summedWeights.set(this.scratchNodes[i], this.scratchWeights[i])
    }

    const entries = [...summedWeights.entries()].filter(([, weight]) => weight > 1e-7)
    const totalWeight = entries.reduce((sum, [, weight]) => sum + weight, 0)
    const nodes = Uint32Array.from(entries, ([node]) => node)
    const weights = Float32Array.from(entries, ([, weight]) => weight / totalWeight)
    const correction = this.gripCorrection(rest, nodes, weights)
    this.grips.set(id, { nodes, weights, ...correction, rest, target: localPoint.clone() })
    this.awake = true
    this.sleepingTime = 0
  }

  moveGrab(id: number, localTarget: Vector3): void {
    const grip = this.grips.get(id)
    if (!grip) return
    grip.target.copy(localTarget).sub(grip.rest).clampLength(0, this.profile.maxStretch).add(grip.rest)
  }

  release(id: number): void {
    this.grips.delete(id)
  }

  private gripCorrection(rest: Vector3, nodes: Uint32Array, weights: Float32Array) {
    const { invMass, positions, spacing } = this.cage
    const mobility = new Map<number, number>()
    for (let i = 0; i < nodes.length; i++) mobility.set(nodes[i], weights[i] * invMass[nodes[i]])
    if (this.profile.gripSpread) {
      const radiusSquared = (spacing * this.profile.gripSpread) ** 2
      for (let node = 0; node < invMass.length; node++) {
        const offset = node * 3
        const dx = positions[offset] - rest.x
        const dy = positions[offset + 1] - rest.y
        const dz = positions[offset + 2] - rest.z
        const falloff = 1 - (dx * dx + dy * dy + dz * dz) / radiusSquared
        if (falloff <= 0) continue
        mobility.set(node, (mobility.get(node) ?? 0) + 0.72 * falloff * falloff * invMass[node])
      }
    }

    // The broader material response continues to move the original picked point.
    let inverseMass = 0
    for (let i = 0; i < nodes.length; i++) inverseMass += weights[i] * (mobility.get(nodes[i]) ?? 0)
    return {
      correctionNodes: Uint32Array.from(mobility.keys()),
      correctionWeights: Float32Array.from(mobility.values(), value => value / inverseMass),
    }
  }

  reset(): void {
    this.grips.clear()
    this.finishRestoring()
  }

  update(frameDelta: number, iterations = 4): boolean {
    if (!this.awake) return false
    this.accumulatedTime += Math.min(Math.max(frameDelta, 0), STEP * 5)
    let simulatedTime = 0
    while (this.accumulatedTime >= STEP) {
      this.step(iterations)
      this.accumulatedTime -= STEP
      simulatedTime += STEP
    }
    if (simulatedTime === 0) return false

    this.measure(simulatedTime)
    if (this.sleepingTime > 0.28) {
      this.finishRestoring()
      return true
    }
    this.updateCofactors()
    for (const skin of this.skins.values()) if (skin.active) this.deformSkin(skin)
    return true
  }

  deformPoint(restPoint: Vector3, target: Vector3): Vector3 {
    this.cage.bind(restPoint.x, restPoint.y, restPoint.z, this.scratchNodes, this.scratchWeights, 0)
    target.copy(restPoint)
    for (let i = 0; i < CORNER_COUNT; i++) {
      const offset = this.scratchNodes[i] * 3
      const weight = this.scratchWeights[i]
      target.x += (this.positions[offset] - this.cage.positions[offset]) * weight
      target.y += (this.positions[offset + 1] - this.cage.positions[offset + 1]) * weight
      target.z += (this.positions[offset + 2] - this.cage.positions[offset + 2]) * weight
    }
    return target
  }

  private step(iterations: number): void {
    this.integrate()
    this.edgeLambda.fill(0)
    this.bendLambda.fill(0)
    this.volumeLambda.fill(0)
    // Reduce correction per pass at higher iteration counts to bound the grip impulse.
    const gripCorrection = this.cage.spacing * 1.09 / Math.sqrt(iterations)
    for (let i = 0; i < iterations; i++) {
      this.solveGrips(gripCorrection)
      this.solveEdges()
      this.solveBends()
      this.solveVolume()
    }
    this.preventInversion()
  }

  private integrate(): void {
    const { positions: p, previous, cage, profile, restCenter } = this
    const rest = cage.positions
    const spring = profile.restore * STEP_SQUARED / profile.mass
    const centerSpring = profile.centerRestore * STEP_SQUARED / profile.mass
    let cx = 0, cy = 0, cz = 0
    for (let i = 0; i < p.length; i += 3) {
      cx += p[i]
      cy += p[i + 1]
      cz += p[i + 2]
    }
    const count = p.length / 3
    const centerX = (restCenter.x - cx / count) * centerSpring
    const centerY = (restCenter.y - cy / count) * centerSpring
    const centerZ = (restCenter.z - cz / count) * centerSpring
    const maxVelocity = cage.spacing * 0.62
    const maxVelocitySquared = maxVelocity * maxVelocity
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i], y = p[i + 1], z = p[i + 2]
      const vx = (x - previous[i]) * this.velocityDecay
      const vy = (y - previous[i + 1]) * this.velocityDecay
      const vz = (z - previous[i + 2]) * this.velocityDecay
      const speedSquared = vx * vx + vy * vy + vz * vz
      const velocityScale = speedSquared > maxVelocitySquared ? maxVelocity / Math.sqrt(speedSquared) : 1
      const memory = spring * (0.65 + 0.35 / (1 + rest[i] ** 2 + rest[i + 1] ** 2 + rest[i + 2] ** 2))
      p[i] += vx * velocityScale + (rest[i] - x) * memory + centerX
      p[i + 1] += vy * velocityScale + (rest[i + 1] - y) * memory + centerY
      p[i + 2] += vz * velocityScale + (rest[i + 2] - z) * memory + centerZ
      previous[i] = x
      previous[i + 1] = y
      previous[i + 2] = z
    }
  }

  private solveGrips(maximumCorrection: number): void {
    const p = this.positions
    const rest = this.cage.positions
    for (const grip of this.grips.values()) {
      let px = grip.rest.x, py = grip.rest.y, pz = grip.rest.z
      for (let i = 0; i < grip.nodes.length; i++) {
        const index = grip.nodes[i] * 3
        const weight = grip.weights[i]
        px += (p[index] - rest[index]) * weight
        py += (p[index + 1] - rest[index + 1]) * weight
        pz += (p[index + 2] - rest[index + 2]) * weight
      }
      const dx = grip.target.x - px
      const dy = grip.target.y - py
      const dz = grip.target.z - pz
      const distance = Math.sqrt(dx * dx + dy * dy + dz * dz)
      if (distance < 1e-6) continue
      const strength = Math.min(1, maximumCorrection / distance) * this.profile.gripStrength
      for (let i = 0; i < grip.correctionNodes.length; i++) {
        const index = grip.correctionNodes[i] * 3
        const correction = grip.correctionWeights[i] * strength
        p[index] += dx * correction
        p[index + 1] += dy * correction
        p[index + 2] += dz * correction
      }
    }
  }

  private solveEdges(): void {
    const { edges, invMass } = this.cage
    const p = this.positions
    const { edgeLengths, edgeAlpha, edgeLambda } = this
    for (let i = 0; i < edgeLengths.length; i++) {
      const nodeA = edges[i * 2], nodeB = edges[i * 2 + 1]
      const a = nodeA * 3, b = nodeB * 3
      const dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2]
      const length = Math.sqrt(dx * dx + dy * dy + dz * dz)
      if (length < 1e-8) continue
      const wa = invMass[nodeA], wb = invMass[nodeB]
      const alpha = edgeAlpha[i]
      const deltaLambda = (edgeLengths[i] - length - alpha * edgeLambda[i]) / (wa + wb + alpha)
      edgeLambda[i] += deltaLambda
      const correctionA = wa * deltaLambda / length
      const correctionB = wb * deltaLambda / length
      p[a] -= dx * correctionA
      p[a + 1] -= dy * correctionA
      p[a + 2] -= dz * correctionA
      p[b] += dx * correctionB
      p[b + 1] += dy * correctionB
      p[b + 2] += dz * correctionB
    }
  }

  private solveBends(): void {
    const { bends, invMass } = this.cage
    const p = this.positions
    const { bendAlpha, bendLambda } = this
    for (let i = 0; i < bends.length; i += 3) {
      const nodeA = bends[i], nodeB = bends[i + 1], nodeC = bends[i + 2]
      const a = nodeA * 3, b = nodeB * 3, c = nodeC * 3
      const wa = invMass[nodeA], wb = invMass[nodeB], wc = invMass[nodeC]
      const alpha = bendAlpha[i / 3]
      const denominator = wb + (wa + wc) * 0.25 + alpha
      for (let axis = 0; axis < 3; axis++) {
        const constraint = p[b + axis] - 0.5 * (p[a + axis] + p[c + axis])
        const deltaLambda = (-constraint - alpha * bendLambda[i + axis]) / denominator
        bendLambda[i + axis] += deltaLambda
        p[a + axis] -= wa * deltaLambda * 0.5
        p[b + axis] += wb * deltaLambda
        p[c + axis] -= wc * deltaLambda * 0.5
      }
    }
  }

  private solveVolume(guard = false): void {
    const { tetrahedra, invMass } = this.cage
    const p = this.positions
    const { restVolumes, volumeLambda } = this
    for (let i = 0; i < restVolumes.length; i++) {
      const offset = i * 4
      const nodeA = tetrahedra[offset], nodeB = tetrahedra[offset + 1]
      const nodeC = tetrahedra[offset + 2], nodeD = tetrahedra[offset + 3]
      const a = nodeA * 3, b = nodeB * 3, c = nodeC * 3, d = nodeD * 3
      const bx = p[b] - p[a], by = p[b + 1] - p[a + 1], bz = p[b + 2] - p[a + 2]
      const cx = p[c] - p[a], cy = p[c + 1] - p[a + 1], cz = p[c + 2] - p[a + 2]
      const dx = p[d] - p[a], dy = p[d + 1] - p[a + 1], dz = p[d + 2] - p[a + 2]
      const gbx = cy * dz - cz * dy, gby = cz * dx - cx * dz, gbz = cx * dy - cy * dx
      const gcx = dy * bz - dz * by, gcy = dz * bx - dx * bz, gcz = dx * by - dy * bx
      const gdx = by * cz - bz * cy, gdy = bz * cx - bx * cz, gdz = bx * cy - by * cx
      const gax = -gbx - gcx - gdx, gay = -gby - gcy - gdy, gaz = -gbz - gcz - gdz
      const volume = bx * gbx + by * gby + bz * gbz
      const target = restVolumes[i] * (guard ? 0.27 : 1)
      if (guard && volume >= target) continue
      const wa = invMass[nodeA], wb = invMass[nodeB], wc = invMass[nodeC], wd = invMass[nodeD]
      const alpha = guard ? 0 : this.volumeAlpha
      const denominator = wa * (gax * gax + gay * gay + gaz * gaz)
        + wb * (gbx * gbx + gby * gby + gbz * gbz) + wc * (gcx * gcx + gcy * gcy + gcz * gcz)
        + wd * (gdx * gdx + gdy * gdy + gdz * gdz) + alpha
      if (denominator < 1e-10) continue
      const deltaLambda = (target - volume - alpha * volumeLambda[i]) / denominator
      if (!guard) volumeLambda[i] += deltaLambda
      p[a] += wa * gax * deltaLambda
      p[a + 1] += wa * gay * deltaLambda
      p[a + 2] += wa * gaz * deltaLambda
      p[b] += wb * gbx * deltaLambda
      p[b + 1] += wb * gby * deltaLambda
      p[b + 2] += wb * gbz * deltaLambda
      p[c] += wc * gcx * deltaLambda
      p[c + 1] += wc * gcy * deltaLambda
      p[c + 2] += wc * gcz * deltaLambda
      p[d] += wd * gdx * deltaLambda
      p[d + 1] += wd * gdy * deltaLambda
      p[d + 2] += wd * gdz * deltaLambda
    }
  }

  private volumesAreValid(): boolean {
    const { tetrahedra } = this.cage
    const { positions: p, restVolumes } = this
    for (let i = 0; i < tetrahedra.length; i += 4) {
      const a = tetrahedra[i] * 3
      const b = tetrahedra[i + 1] * 3
      const c = tetrahedra[i + 2] * 3
      const d = tetrahedra[i + 3] * 3
      const bx = p[b] - p[a], by = p[b + 1] - p[a + 1], bz = p[b + 2] - p[a + 2]
      const cx = p[c] - p[a], cy = p[c + 1] - p[a + 1], cz = p[c + 2] - p[a + 2]
      const dx = p[d] - p[a], dy = p[d + 1] - p[a + 1], dz = p[d + 2] - p[a + 2]
      const volume = bx * (cy * dz - cz * dy) + by * (cz * dx - cx * dz) + bz * (cx * dy - cy * dx)
      if (!(volume >= restVolumes[i / 4] * MIN_VOLUME_RATIO) || !Number.isFinite(volume)) return false
    }
    return true
  }

  private preventInversion(): void {
    if (this.volumesAreValid()) return
    for (let pass = 0; pass < 3; pass++) {
      this.solveVolume(true)
      if (this.volumesAreValid()) return
    }
    // Shorten the substep from the last valid cage if local projections disagree.
    const { positions, previous, candidate } = this
    candidate.set(positions)
    for (let scale = 0.5; scale >= 0.125; scale *= 0.5) {
      for (let i = 0; i < positions.length; i++) {
        positions[i] = previous[i] + (candidate[i] - previous[i]) * scale
      }
      if (this.volumesAreValid()) return
    }
    positions.set(previous)
    // Preserve feasible motion when a handful of compressed tetrahedra block a global step.
    this.advanceCageLocally()
    if (!this.volumesAreValid()) positions.set(previous)
  }

  private advanceCageLocally(): void {
    const { positions: p, candidate, restVolumes } = this
    const { tetrahedra, incidentStarts, incidentCorners, invMass } = this.cage
    const nodeCount = invMass.length
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < nodeCount; i++) {
        const node = pass === 0 ? i : nodeCount - 1 - i
        const index = node * 3
        const x = p[index], y = p[index + 1], z = p[index + 2]
        const dx = candidate[index] - x
        const dy = candidate[index + 1] - y
        const dz = candidate[index + 2] - z
        const distanceSquared = dx * dx + dy * dy + dz * dz
        if (distanceSquared <= 1e-10 || !Number.isFinite(distanceSquared)) continue

        let fraction = 0.5
        for (let j = incidentStarts[node]; j < incidentStarts[node + 1]; j++) {
          const corner = incidentCorners[j]
          const slot = corner & 3
          const offset = corner - slot
          const b = tetrahedra[offset + ((slot + 1) & 3)] * 3
          const c = tetrahedra[offset + ((slot + 2) & 3)] * 3
          const d = tetrahedra[offset + ((slot + 3) & 3)] * 3
          const ux = p[c] - p[b], uy = p[c + 1] - p[b + 1], uz = p[c + 2] - p[b + 2]
          const vx = p[d] - p[b], vy = p[d + 1] - p[b + 1], vz = p[d + 2] - p[b + 2]
          const sign = slot % 2 === 0 ? -1 : 1
          const gx = sign * (uy * vz - uz * vy)
          const gy = sign * (uz * vx - ux * vz)
          const gz = sign * (ux * vy - uy * vx)
          const change = dx * gx + dy * gy + dz * gz
          if (change >= 0) continue

          // Moving one corner changes signed volume linearly, so the step can be clipped exactly.
          const volume = (x - p[b]) * gx + (y - p[b + 1]) * gy + (z - p[b + 2]) * gz
          const minimum = restVolumes[offset / 4] * (MIN_VOLUME_RATIO + 0.0005)
          fraction = Math.max(0, Math.min(fraction, (volume - minimum) / -change))
          if (fraction === 0) break
        }

        p[index] = x + dx * fraction
        p[index + 1] = y + dy * fraction
        p[index + 2] = z + dz * fraction
      }
    }
  }

  private measure(elapsed: number): void {
    const { positions: p, previous, cage } = this
    const rest = cage.positions
    let peak = 0
    let totalVelocity = 0
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i] - rest[i], y = p[i + 1] - rest[i + 1], z = p[i + 2] - rest[i + 2]
      const vx = p[i] - previous[i], vy = p[i + 1] - previous[i + 1], vz = p[i + 2] - previous[i + 2]
      peak = Math.max(peak, x * x + y * y + z * z)
      totalVelocity += vx * vx + vy * vy + vz * vz
    }
    const displacement = Math.sqrt(peak)
    const speed = Math.sqrt(totalVelocity * 3 / p.length) / STEP
    this.strain = Math.min(1, displacement / this.profile.maxStretch)
    this.motion = Math.min(1, speed * 0.42)
    this.sleepingTime = this.grips.size === 0 && displacement < 0.014 && speed < 0.06 ? this.sleepingTime + elapsed : 0
  }

  private finishRestoring(): void {
    this.positions.set(this.cage.positions)
    this.previous.set(this.cage.positions)
    this.updateCofactors()
    this.accumulatedTime = 0
    this.sleepingTime = 0
    this.awake = false
    this.strain = 0
    this.motion = 0
    for (const skin of this.skins.values()) if (skin.active) this.restoreSkin(skin)
  }

  private restoreSkin(skin: Skin): void {
    skin.position.array.set(skin.rest)
    skin.normal.array.set(skin.restNormals)
    skin.position.needsUpdate = true
    skin.normal.needsUpdate = true
  }

  private updateCofactors(): void {
    const { derivativeNodes: nodes, derivativeScales: scales } = this.cage
    const { positions: p, cofactors } = this
    for (let axis = 0, offset = 0; axis < p.length; axis += 3, offset += 9) {
      const ax = nodes[axis * 2], bx = nodes[axis * 2 + 1]
      const ay = nodes[axis * 2 + 2], by = nodes[axis * 2 + 3]
      const az = nodes[axis * 2 + 4], bz = nodes[axis * 2 + 5]
      const sx = scales[axis], sy = scales[axis + 1], sz = scales[axis + 2]
      const fxx = (p[bx] - p[ax]) * sx
      const fxy = (p[bx + 1] - p[ax + 1]) * sx
      const fxz = (p[bx + 2] - p[ax + 2]) * sx
      const fyx = (p[by] - p[ay]) * sy
      const fyy = (p[by + 1] - p[ay + 1]) * sy
      const fyz = (p[by + 2] - p[ay + 2]) * sy
      const fzx = (p[bz] - p[az]) * sz
      const fzy = (p[bz + 1] - p[az + 1]) * sz
      const fzz = (p[bz + 2] - p[az + 2]) * sz
      cofactors[offset] = fyy * fzz - fyz * fzy
      cofactors[offset + 1] = fyz * fzx - fyx * fzz
      cofactors[offset + 2] = fyx * fzy - fyy * fzx
      cofactors[offset + 3] = fzy * fxz - fzz * fxy
      cofactors[offset + 4] = fzz * fxx - fzx * fxz
      cofactors[offset + 5] = fzx * fxy - fzy * fxx
      cofactors[offset + 6] = fxy * fyz - fxz * fyy
      cofactors[offset + 7] = fxz * fyx - fxx * fyz
      cofactors[offset + 8] = fxx * fyy - fxy * fyx
    }
  }

  private deformSkin(skin: Skin): void {
    const { rest, restNormals, position, normal, nodes, weights } = skin
    const { positions: p, cofactors } = this
    const cageRest = this.cage.positions
    const array = position.array as Float32Array
    const normals = normal.array as Float32Array
    for (let i = 0, binding = 0; i < rest.length; i += 3, binding += CORNER_COUNT) {
      let x = rest[i], y = rest[i + 1], z = rest[i + 2]
      const rx = restNormals[i], ry = restNormals[i + 1], rz = restNormals[i + 2]
      let nx = 0, ny = 0, nz = 0
      for (let corner = binding; corner < binding + CORNER_COUNT; corner++) {
        const node = nodes[corner]
        const offset = node * 3
        const weight = weights[corner]
        x += (p[offset] - cageRest[offset]) * weight
        y += (p[offset + 1] - cageRest[offset + 1]) * weight
        z += (p[offset + 2] - cageRest[offset + 2]) * weight
        // Blend inverse-transpose directions from the cage nodes to smooth across cell boundaries.
        const m = node * 9
        nx += (cofactors[m] * rx + cofactors[m + 3] * ry + cofactors[m + 6] * rz) * weight
        ny += (cofactors[m + 1] * rx + cofactors[m + 4] * ry + cofactors[m + 7] * rz) * weight
        nz += (cofactors[m + 2] * rx + cofactors[m + 5] * ry + cofactors[m + 8] * rz) * weight
      }
      array[i] = x
      array[i + 1] = y
      array[i + 2] = z
      const lengthSquared = nx * nx + ny * ny + nz * nz
      const scale = lengthSquared > 1e-10 ? 1 / Math.sqrt(lengthSquared) : 0
      normals[i] = scale ? nx * scale : rx
      normals[i + 1] = scale ? ny * scale : ry
      normals[i + 2] = scale ? nz * scale : rz
    }
    position.needsUpdate = true
    normal.needsUpdate = true
  }
}
