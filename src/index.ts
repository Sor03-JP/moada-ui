import { createDeviceMotionSource } from './device-motion.ts'
import { createMoadaWithMotionSource, type Moada } from './moada.ts'

export type { DisplayMode, Moada, MoadaSnapshot, MoadaStatus } from './moada.ts'
export type { PhysicalState } from './physical-state-estimation.ts'

export function createMoada(): Moada {
  return createMoadaWithMotionSource(createDeviceMotionSource)
}
