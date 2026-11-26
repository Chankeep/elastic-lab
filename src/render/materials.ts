import * as THREE from 'three'
import type { BodyKind, QualityTier } from '../types'
import { createStudioEnvironment, createStudioLights } from './studio'

const transmissionScale: Record<QualityTier, number> = {
  low: 0.45,
  medium: 0.65,
  high: 0.88,
}

const grainSize = 64

function makeGrainTexture() {
  const samples = new Uint8Array(grainSize ** 3)
  let seed = 0x36fdda01
  for (let i = 0; i < samples.length; i++) {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    samples[i] = seed & 0xff
  }

  const texture = new THREE.Data3DTexture(samples, grainSize, grainSize, grainSize)
  texture.format = THREE.RedFormat
  texture.minFilter = THREE.LinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.wrapS = THREE.RepeatWrapping
  texture.wrapT = THREE.RepeatWrapping
  texture.wrapR = THREE.RepeatWrapping
  texture.needsUpdate = true
  return texture
}

function withSurfaceEffects(
  material: THREE.MeshPhysicalMaterial,
  key: string,
  { lighting, grain }: { lighting?: string; grain?: { texture: THREE.Data3DTexture; amount: number } },
) {
  material.onBeforeCompile = (shader) => {
    if (grain) {
      shader.uniforms.elasticGrain = { value: grain.texture }
      shader.vertexShader = /* glsl */`
        attribute vec3 elasticRest;
        varying vec3 elasticSurfacePosition;
        ${shader.vertexShader.replace('#include <begin_vertex>', /* glsl */`
          #include <begin_vertex>
          elasticSurfacePosition = elasticRest;
        `)}
      `
      shader.fragmentShader = /* glsl */`
        uniform highp sampler3D elasticGrain;
        varying vec3 elasticSurfacePosition;
        ${shader.fragmentShader.replace('#include <roughnessmap_fragment>', /* glsl */`
          #include <roughnessmap_fragment>
          vec3 grainPosition = elasticSurfacePosition * vec3(1.19, 1.31, 1.27);
          float grainWidth = length(fwidth(grainPosition)) * ${grainSize.toFixed(1)};
          float grainFade = 1.0 - smoothstep(0.65, 1.65, grainWidth);
          float grainSample = texture(elasticGrain, grainPosition).r * 2.0 - 1.0;
          float grainSignal = grainSample * grainFade * ${grain.amount.toFixed(3)};
          diffuseColor.rgb *= 1.0 + grainSignal * 0.48;
          roughnessFactor = clamp(roughnessFactor + grainSignal, 0.04, 1.0);
        `)}
      `
    }
    if (lighting) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `${lighting}\n#include <opaque_fragment>`,
      )
    }
  }
  material.customProgramCacheKey = () => key
  return material
}

function makeBackdrop() {
  const material = new THREE.ShaderMaterial({
    depthWrite: false,
    toneMapped: false,
    premultipliedAlpha: true,
    vertexShader: `
      varying vec2 stagePosition;
      void main() {
        stagePosition = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec2 stagePosition;
      void main() {
        vec2 point = stagePosition;
        vec2 ellipse = point / vec2(4.45, 3.5);
        float coverage = 1.0 - smoothstep(0.30, 1.0, length(ellipse));
        if (coverage < 0.004) discard;

        vec2 spillPoint = (point - vec2(-0.55, -0.30)) / vec2(1.75, 1.34);
        float spill = exp(-dot(spillPoint, spillPoint));
        float slant = (point.y - point.x * 0.20 + 0.82) * 2.6;
        float strip = exp(-slant * slant - point.x * point.x * 0.42);
        vec3 color = vec3(0.0013, 0.0016, 0.0025);
        color += spill * vec3(0.0055, 0.0098, 0.0165);
        color += strip * vec3(0.0021, 0.0053, 0.0082);
        gl_FragColor = vec4(color, coverage * 0.81);
        #include <colorspace_fragment>
        #include <premultiplied_alpha_fragment>
      }
    `,
  })

  const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(10, 8), material)
  backdrop.position.set(0, 0, -2.55)
  backdrop.name = 'Studio background for optical refraction'
  backdrop.renderOrder = -100
  return backdrop
}

export function createMaterialSystem(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
  const previousEnvironment = scene.environment
  const previousTransmissionScale = renderer.transmissionResolutionScale
  const environment = createStudioEnvironment(renderer)
  const lights = createStudioLights()
  const backdrop = makeBackdrop()
  const grainTexture = makeGrainTexture()
  scene.environment = environment.texture
  scene.add(backdrop, lights)

  const duck = withSurfaceEffects(new THREE.MeshPhysicalMaterial({
    name: 'Molded yellow rubber',
    color: 0xffe6c2,
    vertexColors: true,
    roughness: 0.39,
    ior: 1.46,
    specularIntensity: 0.72,
    clearcoat: 0.26,
    clearcoatRoughness: 0.32,
    envMapIntensity: 0.86,
  }), 'elastic-lab-rubber', { grain: { texture: grainTexture, amount: 0.061 } })

  const jelly = withSurfaceEffects(new THREE.MeshPhysicalMaterial({
    name: 'Blue gel',
    color: 0x74bcff,
    side: THREE.DoubleSide,
    roughness: 0.135,
    ior: 1.36,
    specularIntensity: 0.95,
    transmission: 0.895,
    thickness: 1.34,
    attenuationDistance: 2.35,
    attenuationColor: 0x419bf9,
    clearcoat: 0.40,
    clearcoatRoughness: 0.13,
    envMapIntensity: 1.06,
  }), 'elastic-lab-jelly', { lighting: /* glsl */`
    vec3 elasticView = normalize(vViewPosition);
    float elasticFacing = clamp(dot(normal, elasticView), 0.0, 1.0);
    float elasticRim = pow(1.0 - elasticFacing, 2.55);
    vec3 gelLight = normalize((viewMatrix * vec4(-0.5, 0.8, -0.45, 0.0)).xyz);
    float gelLightFacing = clamp(dot(normal, gelLight) * 0.5 + 0.5, 0.0, 1.0);
    float gelScatter = pow(gelLightFacing, 1.9) * (0.37 + elasticRim * 0.63);
    outgoingLight += elasticRim * vec3(0.009, 0.072, 0.145);
    outgoingLight += gelScatter * vec3(0.012, 0.082, 0.18);
  ` })

  const metal = new THREE.MeshPhysicalMaterial({
    name: 'Liquid silver',
    color: 0xdce3ee,
    roughness: 0.145,
    metalness: 1,
    clearcoat: 0.28,
    clearcoatRoughness: 0.10,
    iridescence: 0.22,
    iridescenceIOR: 1.29,
    iridescenceThicknessRange: [205, 330],
    envMapIntensity: 1.19,
  })

  const silicone = withSurfaceEffects(new THREE.MeshPhysicalMaterial({
    name: 'Velvet pink silicone',
    color: 0xe98ba7,
    roughness: 0.55,
    ior: 1.42,
    specularIntensity: 0.58,
    sheen: 0.21,
    sheenColor: 0xe4bdd1,
    sheenRoughness: 0.73,
    envMapIntensity: 0.80,
  }), 'elastic-lab-silicone', { grain: { texture: grainTexture, amount: 0.112 }, lighting: /* glsl */`
    vec3 elasticView = normalize(vViewPosition);
    vec3 incident = normalize((viewMatrix * vec4(-0.36, 0.78, -0.52, 0.0)).xyz);
    float edgeWeight = pow(1.0 - clamp(dot(normal, elasticView), 0.0, 1.0), 2.05);
    float backScatter = pow(clamp(dot(elasticView, -normalize(incident + normal * 0.42)), 0.0, 1.0), 2.2);
    float wrapLight = smoothstep(-0.38, 0.95, dot(normal, incident));
    outgoingLight += (0.24 * backScatter * edgeWeight + 0.075 * wrapLight) * vec3(1.0, 0.19, 0.32);
  ` })

  const duckEye = new THREE.MeshPhysicalMaterial({
    name: 'Glossy brown-black duck eye',
    color: 0x201415,
    roughness: 0.21,
    clearcoat: 0.78,
    clearcoatRoughness: 0.12,
    envMapIntensity: 0.67,
  })

  const jellyEye = new THREE.MeshPhysicalMaterial({
    name: 'Pearl jelly eye',
    color: 0xe2fbff,
    roughness: 0.32,
    clearcoat: 0.18,
    envMapIntensity: 0.62,
    // Render facial details after transmission so the gel cannot refract its own face.
    transparent: true,
  })

  const pupil = new THREE.MeshPhysicalMaterial({
    name: 'Blue-black jelly pupil',
    color: 0x081629,
    roughness: 0.23,
    clearcoat: 0.53,
    clearcoatRoughness: 0.17,
    envMapIntensity: 0.53,
    transparent: true,
  })

  const glint = new THREE.MeshBasicMaterial({
    name: 'Eye catchlight',
    color: 0xf1fcff,
    toneMapped: false,
    transparent: true,
  })

  const bodies: Record<BodyKind, THREE.Material> = { duck, jelly, metal, silicone }

  return {
    prepareSurface(kind: BodyKind, geometry: THREE.BufferGeometry) {
      if (kind === 'duck' || kind === 'silicone') {
        // Sample the finish in the undeformed pose so it moves with the material.
        geometry.setAttribute('elasticRest', geometry.getAttribute('position').clone())
      }
    },
    materialFor(kind: BodyKind) {
      return bodies[kind]
    },
    detailMaterialFor(kind: BodyKind, role: string) {
      if (role === 'glint') return glint
      if (kind === 'duck') return duckEye
      return role === 'pupil' ? pupil : jellyEye
    },
    setQuality(tier: QualityTier) {
      renderer.transmissionResolutionScale = transmissionScale[tier]
      const gelSides = tier === 'low' ? THREE.FrontSide : THREE.DoubleSide
      if (jelly.side !== gelSides) {
        jelly.side = gelSides
        jelly.needsUpdate = true
      }
    },
    dispose() {
      if (scene.environment === environment.texture) scene.environment = previousEnvironment
      renderer.transmissionResolutionScale = previousTransmissionScale
      scene.remove(backdrop, lights)
      backdrop.geometry.dispose()
      backdrop.material.dispose()
      environment.dispose()
      grainTexture.dispose()
      for (const material of [...Object.values(bodies), duckEye, jellyEye, pupil, glint]) {
        material.dispose()
      }
    },
  }
}
