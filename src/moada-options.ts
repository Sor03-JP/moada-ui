export interface MoadaOptions {
  walkingThreshold?: number
  runningThreshold?: number
}

export const defaultThresholds: Readonly<Required<MoadaOptions>> = Object.freeze({
  walkingThreshold: 0.8,
  runningThreshold: 3.4,
})
