import * as THREE from 'three'

type RGB = readonly [number, number, number]

interface StudioCard {
  direction: THREE.Vector3
  right: THREE.Vector3
  up: THREE.Vector3
  width: number
  height: number
  intensity: number
  feather: number
  color: RGB
}

function studioCard(
  center: RGB,
  width: number,
  height: number,
  intensity: number,
  feather: number,
  color: RGB,
  tilt = 0,
): StudioCard {
  const direction = new THREE.Vector3(...center).normalize()
  const right = new THREE.Vector3(0, 1, 0).cross(direction).normalize()
  right.applyAxisAngle(direction, tilt)
  const up = direction.clone().cross(right)
  return { direction, right, up, width, height, intensity, feather, color }
}

function dot(x: number, y: number, z: number, axis: THREE.Vector3) {
  return x * axis.x + y * axis.y + z * axis.z
}

function falloff(edge: number, feather: number) {
  const fade = THREE.MathUtils.clamp((1 - edge) / feather, 0, 1)
  return fade * fade * (3 - 2 * fade)
}

export function createStudioEnvironment(renderer: THREE.WebGLRenderer) {
  const cards = [
    studioCard([-0.52, 0.73, 0.75], 0.57, 0.41, 5.3, 0.39, [1, 0.95, 0.83], -0.2),
    studioCard([0.81, 0.16, 0.63], 0.16, 0.66, 3.4, 0.33, [0.71, 0.86, 1], -0.22),
    studioCard([-0.95, -0.05, 0.12], 0.13, 0.81, 1.8, 0.43, [0.88, 0.66, 0.53], 0.16),
    studioCard([0.22, 0.73, -0.71], 0.86, 0.19, 5.1, 0.36, [0.49, 0.68, 1], 0.23),
    studioCard([-0.7, 0.28, -0.92], 0.32, 0.62, 3.8, 0.38, [0.93, 0.95, 1], 0.12),
    studioCard([0.06, -0.57, 0.89], 0.91, 0.26, 1.12, 0.49, [0.83, 0.89, 1], 0.02),
    studioCard([0.4, 0.98, 0.12], 0.47, 0.64, 1.25, 0.57, [0.89, 0.94, 1], -0.18),
  ]

  const width = 512
  const height = 256
  const pixels = new Uint16Array(width * height * 4)
  const toHalf = THREE.DataUtils.toHalfFloat

  for (let row = 0; row < height; row++) {
    const latitude = ((row + 0.5) / height - 0.5) * Math.PI
    const y = Math.sin(latitude)
    const radius = Math.cos(latitude)

    for (let column = 0; column < width; column++) {
      const longitude = ((column + 0.5) / width - 0.5) * Math.PI * 2
      const x = Math.cos(longitude) * radius
      const z = Math.sin(longitude) * radius
      const room = 0.027 + 0.068 * (0.5 + y * 0.5) ** 2
        + Math.max(0, z) * 0.021 + Math.max(0, -y) * 0.022
      let red = room * 0.84
      let green = room * 0.92
      let blue = room * 1.12

      for (const card of cards) {
        const incidence = dot(x, y, z, card.direction)
        if (incidence <= 0) continue

        const horizontal = Math.abs(dot(x, y, z, card.right) / (incidence * card.width))
        const vertical = Math.abs(dot(x, y, z, card.up) / (incidence * card.height))
        if (horizontal >= 1 || vertical >= 1) continue

        const spread = falloff(horizontal, card.feather) * falloff(vertical, card.feather)
        const gradient = 0.89 + 0.11 * (1 - vertical * 0.7 - horizontal * 0.3)
        const glow = card.intensity * spread * gradient
        red += glow * card.color[0]
        green += glow * card.color[1]
        blue += glow * card.color[2]
      }

      const offset = (row * width + column) * 4
      pixels[offset] = toHalf(red)
      pixels[offset + 1] = toHalf(green)
      pixels[offset + 2] = toHalf(blue)
      pixels[offset + 3] = toHalf(1)
    }
  }

  const panorama = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat, THREE.HalfFloatType)
  panorama.mapping = THREE.EquirectangularReflectionMapping
  panorama.colorSpace = THREE.LinearSRGBColorSpace
  panorama.minFilter = THREE.LinearFilter
  panorama.magFilter = THREE.LinearFilter
  panorama.needsUpdate = true

  const generator = new THREE.PMREMGenerator(renderer)
  try {
    return generator.fromEquirectangular(panorama)
  } finally {
    panorama.dispose()
    generator.dispose()
  }
}

export function createStudioLights() {
  const key = new THREE.DirectionalLight(0xffefd6, 2.05)
  key.position.set(-3.2, 4.3, 4.8)

  const fill = new THREE.DirectionalLight(0xb1d4ff, 0.63)
  fill.position.set(4.4, 1.2, 3.5)

  const edge = new THREE.DirectionalLight(0xafc8ff, 1.65)
  edge.position.set(1.0, 3.0, -4.1)

  const bounce = new THREE.DirectionalLight(0xffb5a1, 0.28)
  bounce.position.set(-1.7, -3.0, 1.3)

  const lights = new THREE.Group()
  lights.add(key, fill, edge, bounce)
  return lights
}
