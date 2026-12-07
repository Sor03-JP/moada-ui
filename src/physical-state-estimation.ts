import type { MotionSample } from './device-motion.ts'
import { defaultThresholds } from './moada-options.ts'

const WINDOW_MS = 1_000
const STATIONARY_WINDOW_MS = 400
const EVALUATION_INTERVAL_MS = 200
const MAX_SAMPLE_GAP_MS = 100
const MAX_EVALUATION_GAP_MS = 600
export const STABLE_DURATION_MS = 400
const MAX_BUFFERED_SAMPLES = 1_024

export type PhysicalState = 'unknown' | 'stationary' | 'walking' | 'running'

export interface MotionEstimate {
  readonly status: 'evaluated'
  readonly evaluatedAtMs: number
  readonly rms: number | null
  readonly stationaryRms: number | null | undefined
  readonly classificationRms: number | null
  readonly classifiedState: PhysicalState
  readonly stabilizedState: PhysicalState
}

export type Evaluation = MotionEstimate | { readonly status: 'warming-up' | 'skipped' | 'invalid-time' }

type AppendResult = 'accepted' | 'invalid' | 'ignored'

interface PhysicalStateEstimator {
  append(sample: MotionSample): AppendResult
  evaluate(atMs: number, thresholds?: typeof defaultThresholds): Evaluation
  clearCandidate(): void
}

export function createPhysicalStateEstimator(startedAtMs: number): PhysicalStateEstimator {
  if (!Number.isFinite(startedAtMs) || startedAtMs < 0) {
    throw new RangeError('startedAtMs must be finite and non-negative')
  }

  const samples: MotionSample[] = []
  let lastSampleAtMs: number | undefined
  let lastEvaluationAtMs: number | undefined
  let prunedThroughMs = -Infinity
  let evictedThroughMs = -Infinity
  let candidate: { state: PhysicalState; sinceMs: number } | undefined
  let stabilizedState: PhysicalState = 'unknown'

  function prune(cutoffMs: number) {
    let expired = 0
    while (expired < samples.length && samples[expired].receivedAtMs <= cutoffMs) expired++
    if (expired) {
      prunedThroughMs = samples[expired - 1].receivedAtMs
      samples.splice(0, expired)
    }
  }

  function append({ receivedAtMs, x, y, z }: MotionSample): AppendResult {
    if (!Number.isFinite(receivedAtMs) || receivedAtMs < 0
      || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return 'invalid'
    if (receivedAtMs < startedAtMs || (lastSampleAtMs !== undefined && receivedAtMs <= lastSampleAtMs)
      || (lastEvaluationAtMs !== undefined && receivedAtMs <= lastEvaluationAtMs - WINDOW_MS)) return 'ignored'

    lastSampleAtMs = receivedAtMs
    prune(receivedAtMs - WINDOW_MS - MAX_SAMPLE_GAP_MS)
    if (samples.length === MAX_BUFFERED_SAMPLES) {
      evictedThroughMs = samples[0].receivedAtMs
      samples.shift()
    }
    samples.push({ receivedAtMs, x, y, z })
    return 'accepted'
  }

  function rmsInWindow(endAtMs: number, windowMs: number, minimumSamples: number): number | null {
    const startAtMs = endAtMs - windowMs
    let previousAtMs = startAtMs
    let count = 0
    let scale = 0
    let sumSquares = 0

    for (const { receivedAtMs, x, y, z } of samples) {
      if (receivedAtMs <= startAtMs) continue
      if (receivedAtMs > endAtMs) break
      if (receivedAtMs - previousAtMs > MAX_SAMPLE_GAP_MS) return null
      previousAtMs = receivedAtMs
      count++
      const maxAxis = Math.max(Math.abs(x), Math.abs(y), Math.abs(z))
      if (maxAxis > scale) {
        sumSquares *= (scale / maxAxis) ** 2
        scale = maxAxis
      }
      if (scale > 0) sumSquares += (x / scale) ** 2 + (y / scale) ** 2 + (z / scale) ** 2
    }

    if (count < minimumSamples || endAtMs - previousAtMs > MAX_SAMPLE_GAP_MS) return null
    return Math.min(Number.MAX_VALUE, scale * Math.sqrt(sumSquares / count))
  }

  function evaluate(atMs: number, { walkingThreshold, runningThreshold } = defaultThresholds): Evaluation {
    const windowStartMs = atMs - WINDOW_MS
    const previousEvaluationAtMs = lastEvaluationAtMs
    if (!Number.isFinite(atMs) || atMs < (previousEvaluationAtMs ?? startedAtMs)
      || windowStartMs < prunedThroughMs) {
      return { status: 'invalid-time' }
    }
    if (windowStartMs < startedAtMs) return { status: 'warming-up' }
    const evaluationGapMs = atMs - (previousEvaluationAtMs ?? atMs)
    if (previousEvaluationAtMs !== undefined && evaluationGapMs < EVALUATION_INTERVAL_MS) return { status: 'skipped' }
    lastEvaluationAtMs = atMs
    prune(windowStartMs)

    const rms = windowStartMs < evictedThroughMs ? null : rmsInWindow(atMs, WINDOW_MS, 40)
    const stationaryRms = rms !== null && rms >= walkingThreshold ? rmsInWindow(atMs, STATIONARY_WINDOW_MS, 16) : undefined
    const classificationRms = stationaryRms != null && stationaryRms < walkingThreshold ? stationaryRms : rms

    let classifiedState: PhysicalState = 'unknown'
    if (classificationRms !== null) {
      if (classificationRms < walkingThreshold) classifiedState = 'stationary'
      else if (classificationRms < runningThreshold) classifiedState = 'walking'
      else classifiedState = 'running'
    }

    const evaluationExpired = evaluationGapMs > MAX_EVALUATION_GAP_MS
    if (classifiedState === 'unknown' || evaluationExpired) stabilizedState = 'unknown'
    if (classifiedState === 'unknown') {
      candidate = undefined
    } else if (evaluationExpired || candidate?.state !== classifiedState) {
      candidate = { state: classifiedState, sinceMs: atMs }
    } else if (previousEvaluationAtMs !== undefined && previousEvaluationAtMs > candidate.sinceMs
      && atMs - candidate.sinceMs >= STABLE_DURATION_MS) {
      stabilizedState = candidate.state
    }

    return { status: 'evaluated', evaluatedAtMs: atMs, rms, stationaryRms, classificationRms, classifiedState, stabilizedState }
  }

  return {
    append,
    evaluate,
    clearCandidate() { candidate = undefined },
  }
}
