import type { createDeviceMotionSource, DeviceMotionNotification, DeviceMotionStartResult, MotionSample } from './device-motion.ts'
import { createPhysicalStateEstimator, type MotionEstimate, type PhysicalState } from './physical-state-estimation.ts'
import { defaultThresholds, type MoadaOptions } from './moada-options.ts'
import { createMotionDiagnostics, type MoadaDiagnostics } from './motion-diagnostics.ts'

const SAMPLE_TIMEOUT_MS = 600
const DISPLAY_HOLD_MS = 1_000

export type DisplayMode = 'normal' | 'walking' | 'running'
export type MoadaStatus = 'requesting' | DeviceMotionStartResult

export interface MoadaSnapshot {
  readonly status: MoadaStatus
  readonly physicalState: PhysicalState
  readonly displayMode: DisplayMode
}

export interface Moada {
  start(): Promise<DeviceMotionStartResult>
  stop(): void
  getSnapshot(): MoadaSnapshot
  getDiagnostics(): MoadaDiagnostics
  subscribe(listener: () => void): () => void
  setOptions(options: MoadaOptions): void
  resetOptions(): void
}

interface MotionClock {
  now(): number
  setTimeout(callback: () => void, delayMs: number): ReturnType<typeof setTimeout>
  clearTimeout(id: ReturnType<typeof setTimeout>): void
}

const browserClock: MotionClock = {
  now: () => performance.now(),
  setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
  clearTimeout: (id) => globalThis.clearTimeout(id),
}

export function createMoadaWithMotionSource(createSource: typeof createDeviceMotionSource, clock = browserClock): Moada {
  const subscriptions = new Set<{ listener: () => void }>()
  const initialSnapshot: MoadaSnapshot = Object.freeze({ status: 'idle', physicalState: 'unknown', displayMode: 'normal' })
  let snapshot = initialSnapshot
  let thresholds = defaultThresholds
  let diagnostics = createMotionDiagnostics()
  let estimator: ReturnType<typeof createPhysicalStateEstimator> | undefined
  let sampleDeadlineMs: number | undefined
  let displayDeadlineMs: number | undefined
  let timer: { atMs: number; id: ReturnType<typeof setTimeout> } | undefined
  const source = createSource(handleMotion)

  function update(status: MoadaStatus, physicalState: PhysicalState = 'unknown', displayMode: DisplayMode = 'normal') {
    if (status === snapshot.status && physicalState === snapshot.physicalState && displayMode === snapshot.displayMode) return
    snapshot = Object.freeze({ status, physicalState, displayMode })
    notifySubscribers(snapshot)
  }

  function notifySubscribers(published: MoadaSnapshot) {
    for (const subscription of [...subscriptions]) {
      if (snapshot !== published) break
      if (!subscriptions.has(subscription)) continue
      try {
        subscription.listener()
      } catch (error) {
        if (typeof globalThis.reportError === 'function') globalThis.reportError(error)
        else console.error(error)
      }
    }
  }

  function cancelDeadline() {
    if (!timer) return
    clock.clearTimeout(timer.id)
    timer = undefined
  }

  function scheduleDeadline() {
    const atMs = Math.min(sampleDeadlineMs ?? Infinity, displayDeadlineMs ?? Infinity)
    if (atMs === Infinity || (timer && atMs < timer.atMs)) cancelDeadline()
    if (atMs === Infinity || timer) return

    const pending = {
      atMs,
      id: clock.setTimeout(() => {
        if (timer !== pending) return
        timer = undefined
        advanceMotion(clock.now())
      }, Math.max(0, Math.ceil(atMs - clock.now()))),
    }
    timer = pending
  }

  function resetMotion() {
    estimator = undefined
    sampleDeadlineMs = undefined
    displayDeadlineMs = undefined
    cancelDeadline()
  }

  function advanceMotion(atMs: number, sample?: MotionSample) {
    let { physicalState, displayMode } = snapshot
    let lostAtMs: number | undefined
    let estimate: MotionEstimate | undefined

    if (sampleDeadlineMs !== undefined && atMs >= sampleDeadlineMs) {
      lostAtMs = sampleDeadlineMs
      diagnostics.reportIssue(lostAtMs, 'motion-interrupted')
      sampleDeadlineMs = undefined
      estimator = undefined
      physicalState = 'unknown'
    }

    if (sample) {
      const current = estimator ?? createPhysicalStateEstimator(atMs)
      if (current.append(sample) === 'accepted') {
        diagnostics.finishIssue('recovered')
        sampleDeadlineMs = atMs + SAMPLE_TIMEOUT_MS
        if (estimator) {
          const evaluation = current.evaluate(atMs, thresholds)
          if (evaluation.status === 'evaluated') {
            estimate = evaluation
            physicalState = estimate.stabilizedState
            if (physicalState === 'unknown') lostAtMs ??= atMs
          }
        }
        estimator = current
      }
    }

    if (snapshot.status === 'requesting' && !estimator) return
    if (physicalState !== 'unknown') {
      displayDeadlineMs = undefined
      displayMode = physicalState === 'stationary' ? 'normal' : physicalState
    } else if (displayMode !== 'normal' && lostAtMs !== undefined) {
      displayDeadlineMs ??= lostAtMs + DISPLAY_HOLD_MS
    }
    const holdEnded = displayDeadlineMs !== undefined && atMs >= displayDeadlineMs
    if (holdEnded) {
      displayDeadlineMs = undefined
      displayMode = 'normal'
    }

    if (estimate || holdEnded) {
      diagnostics.record({
        type: estimate ? 'evaluation' : 'hold-ended',
        atMs,
        rms: estimate?.classificationRms ?? null,
        classifiedState: estimate?.classifiedState ?? 'unknown',
        stabilizedState: physicalState,
        displayMode,
      })
    }

    scheduleDeadline()
    update('active', physicalState, displayMode)
  }

  function handleMotion(notification: DeviceMotionNotification) {
    if (notification.type === 'start-failure') {
      if (snapshot.status === 'requesting') {
        diagnostics.reportIssue(notification.atMs, notification.reason, notification.errorName)
        update(notification.status)
      }
      return
    }

    if (notification.type === 'invalid-sample' && snapshot.status === 'active') {
      diagnostics.reportIssue(notification.atMs, 'invalid-acceleration')
      return
    }

    if (notification.type === 'hidden' && snapshot.status === 'active') {
      resetMotion()
      update('active')
      return
    }

    if ((notification.type === 'active' && snapshot.status === 'requesting')
      || (notification.type === 'sample' && snapshot.status === 'active')) {
      advanceMotion(notification.sample.receivedAtMs, notification.sample)
    }
  }

  function setOptions(options: MoadaOptions) {
    if (typeof options !== 'object' || options === null || Array.isArray(options)) {
      throw new TypeError('options must be an object')
    }
    const {
      walkingThreshold = thresholds.walkingThreshold,
      runningThreshold = thresholds.runningThreshold,
    } = options

    if (!Number.isFinite(walkingThreshold) || walkingThreshold <= 0) {
      throw new RangeError('walkingThreshold must be finite and positive')
    }
    if (!Number.isFinite(runningThreshold) || runningThreshold <= 0) {
      throw new RangeError('runningThreshold must be finite and positive')
    }
    if (walkingThreshold >= runningThreshold) {
      throw new RangeError('walkingThreshold must be less than runningThreshold')
    }
    if (walkingThreshold === thresholds.walkingThreshold && runningThreshold === thresholds.runningThreshold) return

    thresholds = { walkingThreshold, runningThreshold }
    estimator?.clearCandidate()
    diagnostics.clearHistory()
  }

  return {
    start() {
      if (snapshot.status === 'requesting' || snapshot.status === 'active') return source.start()
      const previous = snapshot
      const previousDiagnostics = diagnostics
      const requesting: MoadaSnapshot = Object.freeze({ ...initialSnapshot, status: 'requesting' })
      diagnostics = createMotionDiagnostics(clock.now())
      snapshot = requesting
      let result: Promise<DeviceMotionStartResult>
      try {
        result = source.start()
      } catch (error) {
        if (snapshot === requesting) {
          snapshot = previous
          diagnostics = previousDiagnostics
        }
        throw error
      }
      notifySubscribers(requesting)
      return result
    },
    stop() {
      const previous = snapshot
      const stopped = previous.status === 'idle' ? previous : Object.freeze({ ...initialSnapshot })
      snapshot = stopped
      diagnostics.finishIssue('stopped')
      resetMotion()
      try {
        source.stop()
      } finally {
        if (stopped !== previous) notifySubscribers(stopped)
      }
    },
    getSnapshot() { return snapshot },
    getDiagnostics() { return diagnostics.read(thresholds) },
    setOptions,
    resetOptions() { setOptions(defaultThresholds) },
    subscribe(listener) {
      const subscription = { listener }
      subscriptions.add(subscription)
      return () => { subscriptions.delete(subscription) }
    },
  }
}
