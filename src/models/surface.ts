import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three'

export type ScalarField = (x: number, y: number, z: number) => number
type Bounds = [minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number]

// All cubes share the same interior diagonal so neighboring faces agree on their split.
const tetrahedra = [
  [0, 5, 1, 6], [0, 1, 2, 6], [0, 2, 3, 6],
  [0, 3, 7, 6], [0, 7, 4, 6], [0, 4, 5, 6],
]

export function fieldNormal(field: ScalarField, x: number, y: number, z: number) {
  const epsilon = 0.001
  return new Vector3(
    field(x + epsilon, y, z) - field(x - epsilon, y, z),
    field(x, y + epsilon, z) - field(x, y - epsilon, z),
    field(x, y, z + epsilon) - field(x, y, z - epsilon),
  ).normalize()
}

export function polygonize(field: ScalarField, bounds: Bounds, step: number) {
  const [minX, maxX, minY, maxY, minZ, maxZ] = bounds
  const nx = Math.ceil((maxX - minX) / step) + 1
  const ny = Math.ceil((maxY - minY) / step) + 1
  const nz = Math.ceil((maxZ - minZ) / step) + 1
  const layer = nx * ny
  const count = layer * nz
  const coordinates = new Float32Array(count * 3)
  const distances = new Float32Array(count)
  const vertices: number[] = []
  const normals: number[] = []
  const indices: number[] = []
  const edges = new Map<number, number>()
  const minimumSample = step * 0.0075

  for (let iz = 0; iz < nz; iz++) {
    const z = minZ + iz * step
    for (let iy = 0; iy < ny; iy++) {
      const y = minY + iy * step
      for (let ix = 0; ix < nx; ix++) {
        const x = minX + ix * step
        const index = iz * layer + iy * nx + ix
        coordinates[index * 3] = x
        coordinates[index * 3 + 1] = y
        coordinates[index * 3 + 2] = z
        const sample = field(x, y, z)
        // Keep edge crossings slightly away from grid corners to avoid sliver triangles.
        distances[index] = (sample < 0 ? -1 : 1) * Math.max(minimumSample, Math.abs(sample))
      }
    }
  }

  function intersection(a: number, b: number) {
    const key = Math.min(a, b) * count + Math.max(a, b)
    const cached = edges.get(key)
    if (cached !== undefined) return cached

    const ai = a * 3
    const bi = b * 3
    const t = distances[a] / (distances[a] - distances[b])
    const x = coordinates[ai] + (coordinates[bi] - coordinates[ai]) * t
    const y = coordinates[ai + 1] + (coordinates[bi + 1] - coordinates[ai + 1]) * t
    const z = coordinates[ai + 2] + (coordinates[bi + 2] - coordinates[ai + 2]) * t
    const normal = fieldNormal(field, x, y, z)
    const index = vertices.length / 3
    vertices.push(x, y, z)
    normals.push(normal.x, normal.y, normal.z)
    edges.set(key, index)
    return index
  }

  function triangle(a: number, b: number, c: number, inner: number, outer: number) {
    const ai = a * 3
    const bi = b * 3
    const ci = c * 3
    const ii = inner * 3
    const oi = outer * 3
    const ux = vertices[bi] - vertices[ai]
    const uy = vertices[bi + 1] - vertices[ai + 1]
    const uz = vertices[bi + 2] - vertices[ai + 2]
    const vx = vertices[ci] - vertices[ai]
    const vy = vertices[ci + 1] - vertices[ai + 1]
    const vz = vertices[ci + 2] - vertices[ai + 2]
    const outward = (uy * vz - uz * vy) * (coordinates[oi] - coordinates[ii])
      + (uz * vx - ux * vz) * (coordinates[oi + 1] - coordinates[ii + 1])
      + (ux * vy - uy * vx) * (coordinates[oi + 2] - coordinates[ii + 2])
    if (outward > 0) indices.push(a, b, c)
    else indices.push(a, c, b)
  }

  const corners = new Int32Array(8)
  const inside = new Int32Array(4)
  const outside = new Int32Array(4)
  for (let z = 0; z < nz - 1; z++) {
    for (let y = 0; y < ny - 1; y++) {
      for (let x = 0; x < nx - 1; x++) {
        const base = z * layer + y * nx + x
        corners[0] = base
        corners[1] = base + 1
        corners[2] = base + nx + 1
        corners[3] = base + nx
        corners[4] = base + layer
        corners[5] = base + layer + 1
        corners[6] = base + layer + nx + 1
        corners[7] = base + layer + nx

        let countInside = 0
        for (const corner of corners) countInside += Number(distances[corner] < 0)
        if (countInside === 0 || countInside === 8) continue

        for (const tetrahedron of tetrahedra) {
          let ni = 0
          let no = 0
          for (const i of tetrahedron) {
            const corner = corners[i]
            if (distances[corner] < 0) inside[ni++] = corner
            else outside[no++] = corner
          }

          if (ni === 1) {
            triangle(
              intersection(inside[0], outside[0]),
              intersection(inside[0], outside[1]),
              intersection(inside[0], outside[2]),
              inside[0], outside[0],
            )
          } else if (ni === 3) {
            triangle(
              intersection(inside[0], outside[0]),
              intersection(inside[1], outside[0]),
              intersection(inside[2], outside[0]),
              inside[0], outside[0],
            )
          } else if (ni === 2) {
            const a = intersection(inside[0], outside[0])
            const b = intersection(inside[0], outside[1])
            const c = intersection(inside[1], outside[0])
            const d = intersection(inside[1], outside[1])
            triangle(a, b, c, inside[0], outside[0])
            triangle(b, d, c, inside[0], outside[0])
          }
        }
      }
    }
  }

  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3))
  geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3))
  geometry.setIndex(indices)
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return geometry
}
