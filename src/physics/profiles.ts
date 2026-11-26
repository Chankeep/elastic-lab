import type { BodyKind } from '../types'

export interface PhysicsProfile {
  resolution: number
  mass: number
  stretchCompliance: number
  shearCompliance: number
  bendCompliance: number
  volumeCompliance: number
  surfaceTension: number
  damping: number
  restore: number
  centerRestore: number
  gripStrength: number
  gripSpread?: number
  maxStretch: number
}

export const PHYSICS_PROFILES: Record<BodyKind, PhysicsProfile> = {
  duck: {
    resolution: 10,
    mass: 1,
    stretchCompliance: 0.00040,
    shearCompliance: 0.00086,
    bendCompliance: 0.0024,
    volumeCompliance: 0.000005,
    surfaceTension: 0.45,
    damping: 4.6,
    restore: 81,
    centerRestore: 20,
    gripStrength: 0.92,
    maxStretch: 1.82,
  },
  jelly: {
    resolution: 9,
    mass: 0.89,
    stretchCompliance: 0.00095,
    shearCompliance: 0.0016,
    bendCompliance: 0.0054,
    volumeCompliance: 0.000018,
    surfaceTension: 0.3,
    damping: 2.9,
    restore: 27,
    centerRestore: 12,
    gripStrength: 0.94,
    maxStretch: 1.95,
  },
  metal: {
    resolution: 9,
    mass: 1.26,
    stretchCompliance: 0.00056,
    shearCompliance: 0.00165,
    bendCompliance: 0.0010,
    volumeCompliance: 0.000004,
    surfaceTension: 3.2,
    damping: 6.7,
    restore: 37,
    centerRestore: 19,
    gripStrength: 0.92,
    gripSpread: 2.1,
    maxStretch: 1.72,
  },
  silicone: {
    resolution: 10,
    mass: 1.08,
    stretchCompliance: 0.0014,
    shearCompliance: 0.0021,
    bendCompliance: 0.0038,
    volumeCompliance: 0.000002,
    surfaceTension: 1.10,
    damping: 10.1,
    restore: 22,
    centerRestore: 12,
    gripStrength: 0.93,
    gripSpread: 2.75,
    maxStretch: 1.75,
  },
}
