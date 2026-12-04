const FIRST_SAMPLE_TIMEOUT_MS = 3_000

export interface MotionSample {
  readonly receivedAtMs: number
  readonly x: number
  readonly y: number
  readonly z: number
}

export type DeviceMotionStartResult = 'active' | 'denied' | 'unavailable' | 'idle'

type StartFailureStatus = 'denied' | 'unavailable'
type StartFailureReason =
  | 'browser-unavailable'
  | 'insecure-context'
  | 'device-motion-unsupported'
  | 'permission-denied'
  | 'unexpected-permission-result'
  | 'permission-error'
  | 'acquisition-error'
  | 'no-events'
  | 'invalid-acceleration'

export type DeviceMotionNotification =
  | { type: 'active' | 'sample'; sample: MotionSample }
  | { type: 'invalid-sample' | 'hidden' | 'visible'; atMs: number }
  | { type: 'start-failure'; status: StartFailureStatus; reason: StartFailureReason; atMs: number; errorName?: string }

interface StartAttempt {
  readonly result: Promise<DeviceMotionStartResult>
  resolveStart?: (result: DeviceMotionStartResult) => void
  cleanup?: () => void
}

type MotionBrowser = Pick<Window, 'isSecureContext' | 'addEventListener' | 'removeEventListener' | 'setTimeout' | 'clearTimeout'> & {
  readonly DeviceMotionEvent?: unknown
  readonly document: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>
}

interface MotionEnvironment {
  getBrowser: () => MotionBrowser | undefined
  now: () => number
}

const browserEnvironment: MotionEnvironment = {
  getBrowser: () => typeof window === 'undefined' ? undefined : window,
  now: () => performance.now(),
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function createDeviceMotionSource(
  notify: (notification: DeviceMotionNotification) => void,
  { getBrowser, now }: MotionEnvironment = browserEnvironment,
) {
  let current: StartAttempt | undefined

  function close(attempt: StartAttempt) {
    current = undefined
    attempt.cleanup?.()
  }

  function fail(attempt: StartAttempt, reason: StartFailureReason, error?: unknown) {
    if (current !== attempt) return
    const atMs = now()
    const status = reason === 'permission-denied' ? 'denied' : 'unavailable'
    const errorName = typeof error === 'object' && error !== null && 'name' in error && typeof error.name === 'string'
      ? error.name
      : undefined
    attempt.cleanup?.()
    delete attempt.cleanup
    queueMicrotask(() => {
      if (current !== attempt) return
      close(attempt)
      attempt.resolveStart?.(status)
      notify({ type: 'start-failure', status, reason, atMs, errorName })
    })
  }

  async function listen(attempt: StartAttempt) {
    let exceptionReason: StartFailureReason = 'acquisition-error'
    try {
      const environmentBrowser = getBrowser()
      if (!environmentBrowser) return fail(attempt, 'browser-unavailable')
      const browser = environmentBrowser
      if (!browser.isSecureContext) return fail(attempt, 'insecure-context')
      const motion = browser.DeviceMotionEvent
      if (motion === null || (typeof motion !== 'object' && typeof motion !== 'function')) {
        return fail(attempt, 'device-motion-unsupported')
      }

      exceptionReason = 'permission-error'
      const requestPermission = 'requestPermission' in motion ? motion.requestPermission : undefined
      if (typeof requestPermission === 'function') {
        const permission: unknown = await requestPermission.call(motion)
        if (current !== attempt) return
        if (permission !== 'granted') {
          return fail(attempt, permission === 'denied' ? 'permission-denied' : 'unexpected-permission-result')
        }
      }

      exceptionReason = 'acquisition-error'
      const document = browser.document
      let receivedEvent = false
      let remainingWaitMs = FIRST_SAMPLE_TIMEOUT_MS
      let wait: { id: number; deadlineMs: number } | undefined

      function clearWait() {
        if (!wait) return
        browser.clearTimeout(wait.id)
        wait = undefined
      }

      function updateWait() {
        if (document.visibilityState !== 'visible') {
          if (wait) remainingWaitMs = Math.max(0, wait.deadlineMs - now())
          clearWait()
          return
        }
        if (wait) return

        const deadlineMs = now() + remainingWaitMs
        const id = browser.setTimeout(() => {
          if (document.visibilityState !== 'visible') return updateWait()
          fail(attempt, receivedEvent ? 'invalid-acceleration' : 'no-events')
        }, Math.ceil(remainingWaitMs))
        wait = { id, deadlineMs }
      }

      function handleVisibilityChange() {
        if (current !== attempt) return
        if (attempt.resolveStart) return updateWait()
        notify({ type: document.visibilityState === 'visible' ? 'visible' : 'hidden', atMs: now() })
      }

      function handleMotion(event: DeviceMotionEvent) {
        if (current !== attempt || document.visibilityState !== 'visible') return
        const receivedAtMs = now()
        receivedEvent = true
        const acceleration = event.acceleration
        if (!acceleration || !isFiniteNumber(acceleration.x) || !isFiniteNumber(acceleration.y) || !isFiniteNumber(acceleration.z)) {
          if (!attempt.resolveStart) notify({ type: 'invalid-sample', atMs: receivedAtMs })
          return
        }

        const { x, y, z } = acceleration
        const sample = { receivedAtMs, x, y, z }
        const resolveStart = attempt.resolveStart
        if (resolveStart) {
          delete attempt.resolveStart
          clearWait()
          resolveStart('active')
        }
        notify({ type: resolveStart ? 'active' : 'sample', sample })
      }

      attempt.cleanup = () => {
        clearWait()
        document.removeEventListener('visibilitychange', handleVisibilityChange)
        browser.removeEventListener('devicemotion', handleMotion)
      }
      document.addEventListener('visibilitychange', handleVisibilityChange)
      browser.addEventListener('devicemotion', handleMotion)
      updateWait()
    } catch (error) {
      fail(attempt, exceptionReason, error)
    }
  }

  function start(): Promise<DeviceMotionStartResult> {
    if (current) return current.result

    let resolveStart!: NonNullable<StartAttempt['resolveStart']>
    const result = new Promise<DeviceMotionStartResult>((resolve) => { resolveStart = resolve })
    current = { result, resolveStart }
    void listen(current)
    return result
  }

  function stop() {
    const attempt = current
    if (!attempt) return
    close(attempt)
    attempt.resolveStart?.('idle')
  }

  return { start, stop }
}
