import { Box3, Vector3, type BufferAttribute, type BufferGeometry } from 'three'

export type DistanceField = (x: number, y: number, z: number) => number

const CORNERS = [
  [0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0],
  [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1],
]

const CELL_TETRAHEDRA = [
  [0, 1, 3, 7], [0, 3, 2, 7], [0, 2, 6, 7],
  [0, 6, 4, 7], [0, 4, 5, 7], [0, 5, 1, 7],
]

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export class Cage {
  readonly spacing: number
  readonly positions: Float32Array
  readonly invMass: Float32Array
  readonly edges: Uint32Array
  readonly axialEdges: Uint8Array
  readonly bends: Uint32Array
  readonly surfaceBends: Uint8Array
  readonly tetrahedra: Uint32Array
  readonly incidentStarts: Uint32Array
  readonly incidentCorners: Uint32Array
  readonly derivativeNodes: Int32Array
  readonly derivativeScales: Float32Array

  private readonly origin: Vector3
  private readonly xCells: number
  private readonly yCells: number
  private readonly zCells: number
  private readonly cells: Uint8Array
  private readonly nodes: Int32Array

  constructor(geometry: BufferGeometry, resolution: number, mass: number, field?: DistanceField) {
    const position = geometry.getAttribute('position') as BufferAttribute
    const bounds = new Box3().setFromBufferAttribute(position)
    const size = bounds.getSize(new Vector3())
    const spacing = Math.max(0.01, Math.max(size.x, size.y, size.z) / resolution)
    const xCells = Math.ceil(size.x / spacing) + 2
    const yCells = Math.ceil(size.y / spacing) + 2
    const zCells = Math.ceil(size.z / spacing) + 2
    this.spacing = spacing
    this.xCells = xCells
    this.yCells = yCells
    this.zCells = zCells
    this.origin = bounds.getCenter(new Vector3()).sub(
      new Vector3(xCells, yCells, zCells).multiplyScalar(spacing * 0.5),
    )
    this.cells = new Uint8Array(xCells * yCells * zCells)
    this.nodes = new Int32Array((xCells + 1) * (yCells + 1) * (zCells + 1)).fill(-1)

    if (field) this.fillFromField(field)
    else this.fillFromSurface(geometry, position)

    for (let i = 0; i < position.count; i++) {
      const x = this.cellCoordinate(position.getX(i), this.origin.x, xCells)
      const y = this.cellCoordinate(position.getY(i), this.origin.y, yCells)
      const z = this.cellCoordinate(position.getZ(i), this.origin.z, zCells)
      this.cells[this.cellIndex(x, y, z)] = 1
    }

    const particlePositions: number[] = []
    const nodeUse: number[] = []
    const tetrahedra: number[] = []
    for (let z = 0; z < zCells; z++) {
      for (let y = 0; y < yCells; y++) {
        for (let x = 0; x < xCells; x++) {
          if (this.cells[this.cellIndex(x, y, z)] !== 1) continue
          const cellNodes = CORNERS.map(([dx, dy, dz]) => {
            const gridNode = this.nodeIndex(x + dx, y + dy, z + dz)
            let node = this.nodes[gridNode]
            if (node < 0) {
              node = particlePositions.length / 3
              this.nodes[gridNode] = node
              particlePositions.push(
                this.origin.x + (x + dx) * spacing,
                this.origin.y + (y + dy) * spacing,
                this.origin.z + (z + dz) * spacing,
              )
              nodeUse[node] = 0
            }
            nodeUse[node]++
            return node
          })
          for (const [a, b, c, d] of CELL_TETRAHEDRA) {
            tetrahedra.push(cellNodes[a], cellNodes[b], cellNodes[c], cellNodes[d])
          }
        }
      }
    }

    const edgeList: number[] = []
    const axialEdges: number[] = []
    const uniqueEdges = new Set<number>()
    const nodeCount = nodeUse.length
    for (let tetra = 0; tetra < tetrahedra.length; tetra += 4) {
      for (let offsetA = 0; offsetA < 3; offsetA++) {
        for (let offsetB = offsetA + 1; offsetB < 4; offsetB++) {
          const nodeA = tetrahedra[tetra + offsetA]
          const nodeB = tetrahedra[tetra + offsetB]
          const key = Math.min(nodeA, nodeB) * nodeCount + Math.max(nodeA, nodeB)
          if (uniqueEdges.has(key)) continue
          uniqueEdges.add(key)
          const a = nodeA * 3
          const b = nodeB * 3
          const dx = particlePositions[a] - particlePositions[b]
          const dy = particlePositions[a + 1] - particlePositions[b + 1]
          const dz = particlePositions[a + 2] - particlePositions[b + 2]
          edgeList.push(nodeA, nodeB)
          axialEdges.push(dx * dx + dy * dy + dz * dz < spacing * spacing * 1.5 ? 1 : 0)
        }
      }
    }

    const bends: number[] = []
    const surfaceBends: number[] = []
    const nodeStrides = [1, xCells + 1, (xCells + 1) * (yCells + 1)]
    const gridExtents = [xCells, yCells, zCells]
    this.derivativeNodes = new Int32Array(nodeCount * 6)
    this.derivativeScales = new Float32Array(nodeCount * 3)
    for (let z = 0; z <= zCells; z++) {
      for (let y = 0; y <= yCells; y++) {
        for (let x = 0; x <= xCells; x++) {
          const gridNode = this.nodeIndex(x, y, z)
          const mid = this.nodes[gridNode]
          if (mid < 0) continue
          const coordinate = [x, y, z]
          for (let axis = 0; axis < 3; axis++) {
            const left = coordinate[axis] > 0 ? this.nodes[gridNode - nodeStrides[axis]] : -1
            const right = coordinate[axis] < gridExtents[axis] ? this.nodes[gridNode + nodeStrides[axis]] : -1
            const derivative = mid * 3 + axis
            this.derivativeNodes[derivative * 2] = (left < 0 ? mid : left) * 3
            this.derivativeNodes[derivative * 2 + 1] = (right < 0 ? mid : right) * 3
            this.derivativeScales[derivative] = 1 / (spacing * (left >= 0 && right >= 0 ? 2 : 1))
            if (left < 0 || right < 0) continue
            bends.push(left, mid, right)
            surfaceBends.push(nodeUse[mid] < 8 ? 1 : 0)
          }
        }
      }
    }

    this.positions = new Float32Array(particlePositions)
    this.invMass = Float32Array.from(nodeUse, use => 1 / (mass * (0.65 + 0.35 * use / 8)))
    this.edges = new Uint32Array(edgeList)
    this.axialEdges = new Uint8Array(axialEdges)
    this.bends = new Uint32Array(bends)
    this.surfaceBends = new Uint8Array(surfaceBends)
    this.tetrahedra = new Uint32Array(tetrahedra)
    this.incidentStarts = new Uint32Array(nodeCount + 1)
    for (const node of tetrahedra) this.incidentStarts[node + 1]++
    for (let node = 1; node <= nodeCount; node++) {
      this.incidentStarts[node] += this.incidentStarts[node - 1]
    }
    const nextCorner = this.incidentStarts.slice()
    this.incidentCorners = new Uint32Array(tetrahedra.length)
    for (let corner = 0; corner < tetrahedra.length; corner++) {
      const node = tetrahedra[corner]
      this.incidentCorners[nextCorner[node]++] = corner
    }
  }

  bind(x: number, y: number, z: number, indices: Uint32Array, weights: Float32Array, offset: number): void {
    const gridX = (x - this.origin.x) / this.spacing
    const gridY = (y - this.origin.y) / this.spacing
    const gridZ = (z - this.origin.z) / this.spacing
    let cellX = clamp(Math.floor(gridX), 0, this.xCells - 1)
    let cellY = clamp(Math.floor(gridY), 0, this.yCells - 1)
    let cellZ = clamp(Math.floor(gridZ), 0, this.zCells - 1)

    if (this.cells[this.cellIndex(cellX, cellY, cellZ)] !== 1) {
      let nearest = Infinity
      for (let z = 0; z < this.zCells; z++) {
        for (let y = 0; y < this.yCells; y++) {
          for (let x = 0; x < this.xCells; x++) {
            if (this.cells[this.cellIndex(x, y, z)] !== 1) continue
            const dx = gridX - clamp(gridX, x, x + 1)
            const dy = gridY - clamp(gridY, y, y + 1)
            const dz = gridZ - clamp(gridZ, z, z + 1)
            const distance = dx * dx + dy * dy + dz * dz
            if (distance >= nearest) continue
            nearest = distance
            cellX = x
            cellY = y
            cellZ = z
          }
        }
      }
    }

    const fractionX = clamp(gridX - cellX, 0, 1)
    const fractionY = clamp(gridY - cellY, 0, 1)
    const fractionZ = clamp(gridZ - cellZ, 0, 1)
    for (let corner = 0; corner < 8; corner++) {
      const [dx, dy, dz] = CORNERS[corner]
      indices[offset + corner] = this.nodes[this.nodeIndex(cellX + dx, cellY + dy, cellZ + dz)]
      weights[offset + corner] = (dx ? fractionX : 1 - fractionX)
        * (dy ? fractionY : 1 - fractionY)
        * (dz ? fractionZ : 1 - fractionZ)
    }
  }

  private fillFromField(field: DistanceField): void {
    const { xCells, yCells, zCells, origin, spacing } = this
    for (let z = 0; z < zCells; z++) {
      for (let y = 0; y < yCells; y++) {
        for (let x = 0; x < xCells; x++) {
          const distance = field(
            origin.x + (x + 0.5) * spacing,
            origin.y + (y + 0.5) * spacing,
            origin.z + (z + 0.5) * spacing,
          )
          if (distance <= spacing * 0.58) this.cells[this.cellIndex(x, y, z)] = 1
        }
      }
    }
  }

  private fillFromSurface(geometry: BufferGeometry, position: BufferAttribute): void {
    const { cells, xCells, yCells, zCells, origin } = this
    const index = geometry.getIndex()
    const count = index?.count ?? position.count
    for (let i = 0; i + 2 < count; i += 3) {
      const a = index ? index.getX(i) : i
      const b = index ? index.getX(i + 1) : i + 1
      const c = index ? index.getX(i + 2) : i + 2
      const minX = this.cellCoordinate(Math.min(position.getX(a), position.getX(b), position.getX(c)), origin.x, xCells)
      const minY = this.cellCoordinate(Math.min(position.getY(a), position.getY(b), position.getY(c)), origin.y, yCells)
      const minZ = this.cellCoordinate(Math.min(position.getZ(a), position.getZ(b), position.getZ(c)), origin.z, zCells)
      const maxX = this.cellCoordinate(Math.max(position.getX(a), position.getX(b), position.getX(c)), origin.x, xCells)
      const maxY = this.cellCoordinate(Math.max(position.getY(a), position.getY(b), position.getY(c)), origin.y, yCells)
      const maxZ = this.cellCoordinate(Math.max(position.getZ(a), position.getZ(b), position.getZ(c)), origin.z, zCells)
      for (let z = minZ; z <= maxZ; z++) {
        for (let y = minY; y <= maxY; y++) {
          for (let x = minX; x <= maxX; x++) cells[this.cellIndex(x, y, z)] = 1
        }
      }
    }

    // Closed surface cells seal the volume during an outside flood fill.
    const queue: number[] = []
    const visit = (x: number, y: number, z: number) => {
      if (x < 0 || y < 0 || z < 0 || x >= xCells || y >= yCells || z >= zCells) return
      const index = this.cellIndex(x, y, z)
      if (cells[index] !== 0) return
      cells[index] = 2
      queue.push(index)
    }
    for (let z = 0; z < zCells; z++) {
      for (let y = 0; y < yCells; y++) {
        for (let x = 0; x < xCells; x++) {
          if (x === 0 || y === 0 || z === 0 || x === xCells - 1 || y === yCells - 1 || z === zCells - 1) visit(x, y, z)
        }
      }
    }
    for (let head = 0; head < queue.length; head++) {
      const index = queue[head]
      const x = index % xCells
      const y = Math.floor(index / xCells) % yCells
      const z = Math.floor(index / (xCells * yCells))
      visit(x - 1, y, z)
      visit(x + 1, y, z)
      visit(x, y - 1, z)
      visit(x, y + 1, z)
      visit(x, y, z - 1)
      visit(x, y, z + 1)
    }
    for (let i = 0; i < cells.length; i++) if (cells[i] === 0) cells[i] = 1
  }

  private cellCoordinate(value: number, origin: number, extent: number): number {
    return clamp(Math.floor((value - origin) / this.spacing), 0, extent - 1)
  }

  private cellIndex(x: number, y: number, z: number): number {
    return (z * this.yCells + y) * this.xCells + x
  }

  private nodeIndex(x: number, y: number, z: number): number {
    return (z * (this.yCells + 1) + y) * (this.xCells + 1) + x
  }
}
