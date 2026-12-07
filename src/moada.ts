import type { createDeviceMotionSource, DeviceMotionNotification, DeviceMotionStartResult } from './device-motion.ts'
import { createPhysicalStateEstimator, type PhysicalState } from './physical-state-estimation.ts'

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
  subscribe(listener: () => void): () => void
}

export function createMoadaWithMotionSource(createSource: typeof createDeviceMotionSource): Moada {
  const subscriptions = new Set<{ listener: () => void }>()
  const initialSnapshot: MoadaSnapshot = Object.freeze({ status: 'idle', physicalState: 'unknown', displayMode: 'normal' })
  let snapshot = initialSnapshot
  let estimator: ReturnType<typeof createPhysicalStateEstimator> | undefined
  const source = createSource(handleMotion)

  function update(status: MoadaStatus, physicalState: PhysicalState = 'unknown') {
    if (status === snapshot.status && physicalState === snapshot.physicalState) return
    const displayMode = physicalState === 'walking' || physicalState === 'running' ? physicalState : 'normal'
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

  function handleMotion(notification: DeviceMotionNotification) {
    if (notification.type === 'start-failure') {
      if (snapshot.status === 'requesting') update(notification.status)
      return
    }

    if (notification.type === 'active') {
      if (snapshot.status !== 'requesting') return
      estimator = createPhysicalStateEstimator(notification.sample.receivedAtMs)
    } else if (notification.type !== 'sample' || snapshot.status !== 'active') return

    const sample = notification.sample
    if (estimator?.append(sample) !== 'accepted') return
    if (notification.type === 'active') {
      update('active')
      return
    }
    const estimate = estimator.evaluate(sample.receivedAtMs)
    if (estimate.status === 'evaluated') update('active', estimate.stabilizedState)
  }

  return {
    start() {
      if (snapshot.status === 'requesting' || snapshot.status === 'active') return source.start()
      const previous = snapshot
      const requesting: MoadaSnapshot = Object.freeze({ ...initialSnapshot, status: 'requesting' })
      snapshot = requesting
      let result: Promise<DeviceMotionStartResult>
      try {
        result = source.start()
      } catch (error) {
        if (snapshot === requesting) snapshot = previous
        throw error
      }
      notifySubscribers(requesting)
      return result
    },
    stop() {
      const previous = snapshot
      const stopped = previous.status === 'idle' ? previous : Object.freeze({ ...initialSnapshot })
      snapshot = stopped
      estimator = undefined
      try {
        source.stop()
      } finally {
        if (stopped !== previous) notifySubscribers(stopped)
      }
    },
    getSnapshot() { return snapshot },
    subscribe(listener) {
      const subscription = { listener }
      subscriptions.add(subscription)
      return () => { subscriptions.delete(subscription) }
    },
  }
}
