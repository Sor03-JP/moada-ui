import { createDeviceMotionSource } from './device-motion.ts'
import { createMoadaWithMotionSource, type Moada } from './moada.ts'
import type { MoadaOptions } from './moada-options.ts'

export type { DisplayMode, Moada, MoadaSnapshot, MoadaStatus } from './moada.ts'
export type { PhysicalState } from './physical-state-estimation.ts'
export type { MoadaOptions } from './moada-options.ts'
export type { MoadaDiagnostics, MoadaDiagnosticEntry, MoadaDiagnosticIssue } from './motion-diagnostics.ts'

export function createMoada(options?: MoadaOptions): Moada {
  const moada = createMoadaWithMotionSource(createDeviceMotionSource)
  if (options !== undefined) moada.setOptions(options)
  return moada
}
